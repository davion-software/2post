import { privateImage } from './images.js';
import { randomBytes } from 'node:crypto';
import { and, eq, isNull, gt, sql } from 'drizzle-orm';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type RegistrationResponseJSON,
  type AuthenticationResponseJSON,
} from '@simplewebauthn/server';
import type { z } from 'zod';
import {
  approvals,
  reviewers,
  challenges,
} from '../../../modules/publishing/publishing.schema.js';
import { brands } from '../../../modules/workspaces/brands.schema.js';
import { workspaces } from '../../../modules/workspaces/workspaces.schema.js';
import { users } from '../../../modules/identity/identity.schema.js';
import { audit } from '../../../modules/identity/access.schema.js';
import {
  HumanReview,
  type Proof,
  type reviewerCommand,
} from '../../../modules/publishing/review.contracts.js';
import {
  fail,
  storedIntent,
} from '../../../modules/publishing/publishing.contracts.js';
import { hash, change } from './session.js';
import { clock, type Tx } from '../access/directory.js';
import { approvalScope, humanDecision, lockWorkspace } from './approvals.js';
import type { DatabaseService } from '../database.service.js';

const random = () => randomBytes(32).toString('base64url');
function reject(): never {
  return fail('review_verification_failed', 403);
}
type Reviewer = typeof reviewers.$inferSelect;
type Request = typeof approvals.$inferSelect;
export async function operateReviewer(
  database: DatabaseService,
  input: z.infer<typeof reviewerCommand>,
) {
  return database.db.transaction(async (tx) => {
    const now = await clock(tx);
    if (input.operation === 'revokeReviewer') {
      const [r] = await tx
        .update(reviewers)
        .set({ ...change(now), revokedAt: now, enrollment: null })
        .where(
          and(eq(reviewers.id, input.reviewerId), isNull(reviewers.revokedAt)),
        )
        .returning();
      if (!r) reject();
      await tx.insert(audit).values({
        channel: 'operator',
        workspaceId: r.workspaceId,
        environment: r.environment,
        action: input.operation,
        resourceId: r.id,
      });
      return { reviewerId: r.id, revoked: true };
    }
    const [brand] = await tx
      .select({
        workspaceId: brands.workspaceId,
        environment: brands.environment,
        owner: workspaces.ownerUserId,
      })
      .from(brands)
      .innerJoin(workspaces, eq(workspaces.id, brands.workspaceId))
      .where(
        and(
          eq(brands.id, input.brandId),

          eq(brands.status, 'active'),
          eq(workspaces.status, 'active'),
        ),
      );
    if (!brand) reject();
    const ticket = random();
    const expiresAt = new Date(+now + 600000);
    const [r] = await tx
      .insert(reviewers)
      .values({
        workspaceId: brand.workspaceId,
        environment: brand.environment,
        brandId: input.brandId,
        userId: input.userId ?? brand.owner,
        enrollment: hash(ticket),
        expiresAt,
      })
      .returning();
    await tx.insert(audit).values({
      channel: 'operator',
      workspaceId: brand.workspaceId,
      environment: brand.environment,
      action: input.operation,
      resourceId: r!.id,
    });
    return { reviewerId: r!.id, path: '/review/' + r!.id, ticket, expiresAt };
  });
}
async function consume(
  tx: Tx,
  input: Proof,
  binding: string,
  reviewerId?: string,
) {
  if (!input.challenge) reject();
  const [challenge] = await tx
    .delete(challenges)
    .where(
      and(
        eq(challenges.digest, hash(input.challenge)),
        eq(challenges.binding, binding),
        eq(challenges.purpose, input.purpose),
        gt(challenges.expiresAt, sql`clock_timestamp()`),
      ),
    )
    .returning();
  if (!challenge || challenge.reviewerId !== (reviewerId ?? null)) reject();
  return input.challenge;
}
async function enroll(tx: Tx, id: string, input: Proof, origin: string) {
  if (!input.ticket) reject();
  const [row] = await tx
    .select()
    .from(reviewers)
    .where(
      and(
        eq(reviewers.id, id),
        eq(reviewers.enrollment, hash(input.ticket)),
        isNull(reviewers.revokedAt),
        gt(reviewers.expiresAt, sql`clock_timestamp()`),
      ),
    )
    .for('update');
  if (!row) reject();
  const binding = hash([id, row.brandId, origin, row.enrollment]);
  if (!input.proof) {
    const options = await generateRegistrationOptions({
      rpName: '2post',
      rpID: new URL(origin).hostname,
      userName: 'Revisor ' + id,
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'required',
      },
    });
    await tx.insert(challenges).values({
      ...approvalScope(row),
      reviewerId: id,
      purpose: 'enroll',
      binding,
      digest: hash(options.challenge),
      expiresAt: row.expiresAt,
    });
    return { options };
  }
  const result = await verifyRegistrationResponse({
    response: input.proof as unknown as RegistrationResponseJSON,
    expectedChallenge: await consume(tx, input, binding, id),
    expectedOrigin: origin,
    expectedRPID: new URL(origin).hostname,
    requireUserVerification: true,
  }).catch(reject);
  if (!result.verified) reject();
  const { credential } = result.registrationInfo;
  await tx
    .update(reviewers)
    .set({
      ...change(await clock(tx)),
      credentialId: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      enrollment: null,
    })
    .where(eq(reviewers.id, id));
  return { registered: true };
}
async function reviewer(tx: Tx, row: Request, credentialId: string) {
  const [r] = await tx
    .select({ reviewer: reviewers })
    .from(reviewers)
    .innerJoin(users, eq(users.id, reviewers.userId))
    .where(
      and(
        eq(reviewers.credentialId, credentialId),
        eq(reviewers.brandId, row.brandId),
        eq(reviewers.environment, row.environment),
        eq(users.status, 'active'),
        isNull(reviewers.revokedAt),
      ),
    )
    .for('update', { of: reviewers });
  return r?.reviewer ?? reject();
}
async function prove(
  tx: Tx,
  input: Proof,
  origin: string,
  r: Reviewer,
  binding: string,
) {
  if (!input.proof || !r.credentialId || !r.publicKey) reject();
  const challenge = await consume(
    tx,
    input,
    binding,
    input.purpose === 'view' ? undefined : r.id,
  );
  const result = await verifyAuthenticationResponse({
    response: input.proof as unknown as AuthenticationResponseJSON,
    expectedChallenge: challenge,
    expectedOrigin: origin,
    expectedRPID: new URL(origin).hostname,
    requireUserVerification: true,
    credential: {
      id: r.credentialId,
      publicKey: new Uint8Array(Buffer.from(r.publicKey, 'base64url')),
      counter: r.counter,
    },
  }).catch(reject);
  if (!result.verified) reject();
  await tx
    .update(reviewers)
    .set({
      ...change(await clock(tx)),
      counter: result.authenticationInfo.newCounter,
    })
    .where(eq(reviewers.id, r.id));
}
async function review(tx: Tx, row: Request, input: Proof, origin: string) {
  const { purpose, reason, ticket } = input;

  const scope = approvalScope(row);
  const binding = hash([origin, row.id, row.hash, purpose, reason, ticket]);
  const identity = await verifiedView(tx, row, input);
  if (!input.proof)
    return verificationOptions(
      tx,
      row,
      purpose,
      binding,
      new URL(origin).hostname,
      identity?.reviewerId,
    );
  const r = await reviewer(tx, row, input.proof.id);
  if (identity && identity.reviewerId !== r.id) reject();
  await prove(tx, input, origin, r, binding);
  if (purpose === 'view') {
    const access = random();
    await tx.insert(challenges).values({
      ...scope,
      approvalId: row.id,
      reviewerId: r.id,
      purpose: 'viewed',
      binding: row.hash,
      digest: hash(access),
      expiresAt: new Date(+(await clock(tx)) + 600000),
    });
    const [brand] = await tx
      .select({ name: brands.name })
      .from(brands)
      .where(eq(brands.id, row.brandId));
    return {
      images: await reviewImages(tx, row),
      ticket: access,
      environment: row.environment,
      brand: brand!.name,
      brandId: row.brandId,
      postVersion: row.postVersion,
      expiresAt: row.expiresAt,
      operation: row.operation,
      publicationId: row.publicationId,
      targets: storedIntent.parse(row.intent).targets,
    };
  }
  if (!identity || purpose === 'enroll') reject();
  await tx.delete(challenges).where(eq(challenges.id, identity.id));
  return humanDecision(tx, row, r.id, purpose, reason ?? null);
}
export class WebAuthnReview extends HumanReview {
  constructor(private readonly database: DatabaseService) {
    super();
  }
  perform(id: string, input: Proof, origin: string) {
    return this.database.db.transaction(async (tx) => {
      if ((input.purpose === 'rejected') !== !!input.reason) reject();
      if (input.purpose === 'enroll') return enroll(tx, id, input, origin);
      const [ref] = await tx
        .select({ workspaceId: approvals.workspaceId })
        .from(approvals)
        .where(eq(approvals.id, id));
      if (!ref) reject();
      await lockWorkspace(tx, ref.workspaceId);
      const [row] = await tx
        .select()
        .from(approvals)
        .where(
          and(
            eq(approvals.id, id),
            sql`exists (select 1 from brands b where b.id=approval_requests.brand_id and b.status='active')`,
            eq(approvals.status, 'pending'),
          ),
        )
        .for('update');
      if (!row) reject();
      return review(tx, row, input, origin);
    });
  }
}

async function verifiedView(tx: Tx, row: Request, { purpose, ticket }: Proof) {
  const identity =
    purpose === 'view'
      ? undefined
      : (
          await tx
            .select()
            .from(challenges)
            .where(
              and(
                eq(challenges.approvalId, row.id),
                eq(challenges.purpose, 'viewed'),
                eq(challenges.binding, row.hash),
                eq(challenges.digest, hash(ticket ?? '')),
                gt(challenges.expiresAt, sql`clock_timestamp()`),
              ),
            )
        )[0];
  if (purpose !== 'view' && !identity?.reviewerId) reject();
  return identity;
}

async function verificationOptions(
  tx: Tx,
  row: Request,
  purpose: Proof['purpose'],
  binding: string,
  rpID: string,
  reviewerId?: string | null,
) {
  const scope = approvalScope(row);
  const expiresAt = new Date(+(await clock(tx)) + 120000);
  const options = await generateAuthenticationOptions({
    rpID,
    userVerification: 'required',
  });
  await tx.insert(challenges).values({
    ...scope,
    approvalId: row.id,
    reviewerId,
    purpose,
    binding,
    digest: hash(options.challenge),
    expiresAt,
  });
  return { options };
}

async function reviewImages(tx: Tx, row: Request) {
  const result: Record<string, string> = {};
  const shown = storedIntent
    .parse(row.intent)
    .targets.flatMap((t) => [t.image, t.imageSource]);
  for (const image of shown) {
    if (!image || result[image.sha256]) continue;
    const data =
      (await privateImage(tx, row, image)) ?? fail('media_not_found');
    result[image.sha256] =
      'data:' + image.mimeType + ';base64,' + data.toString('base64');
  }
  return result;
}
