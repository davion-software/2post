import { accountEvent } from './events.js';
import { privateImage } from './images.js';
import { ImageSlots } from '../../image-slots.js';
import type { SocialClient, SocialClients } from '../../social-sdk/client.js';
import {
  TokenStore,
  revoke,
  CredentialError,
  type Ticket,
  type Revision,
} from './tokens.js';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  credentials,
  attempts,
  publications,
  executionEvents,
} from '../../../modules/publishing/publishing.schema.js';
import { socialAccounts } from '../../../modules/workspaces/brands.schema.js';
import {
  retryDelay,
  type Gateway,
  type CreateInput,
  type Result,
} from '../../../modules/publishing/domain/gateway.js';
import {
  PublishingError,
  fail,
  storedSnapshot,
} from '../../../modules/publishing/publishing.contracts.js';
import { providerCost } from '../../../modules/publishing/domain/x-cost.js';
import type { DatabaseService } from '../database.service.js';
import { clock, type Tx } from '../access/directory.js';
import { confirmLate, recordDispatch, settle } from './usage.js';
import { change } from './session.js';
import {
  attribution,
  locked,
  pendingErasure,
  history,
  invalidateChanges,
  transition,
  wake,
  scope,
  record,
  type Attempt,
  type Delivery,
} from './delivery.js';
import { transitions } from '../../../observability/metrics.js';
import { take } from './limits.js';

export type Job = {
  id: string;
  workspaceId: string;
  version: number;
  environment: 'test' | 'live';
  image?: boolean;
};
type Options = {
  grace: number;
  late: number;
  perMinute: number;
  reportError?: (error: unknown) => void;
};
type Claim = { attempt: Attempt; p: Delivery; input: CreateInput };
const ready = ['queued', 'scheduled', 'retry_scheduled'];
const retryable = new Set([
  'credential_read_failed',
  'refresh_in_progress',
  'refresh_postponed',
]);
const age = (p: Delivery, now: Date) =>
  p.scheduledAt && p.generation === 1
    ? Math.max(0, (+now - +p.scheduledAt) / 1000)
    : 0;
async function closeUnsent(
  tx: Tx,
  p: Delivery,
  now: Date,
  status: string,
  code: string,
  dispatched: boolean,
) {
  const row = await transition(tx, p, now, {
    status,
    ...(status === 'missed'
      ? {
          errorAttribution:
            p.errorCode === 'provider_rate_limited' ? 'provider' : 'platform',
        }
      : {}),
    errorCode: code,
    nextAttemptAt: null,
    executionPhase: null,
  });
  await invalidateChanges(tx, p.id);
  await settle(tx, p, status, dispatched);
  await record(tx, row, status, {
    code,
    attribution: row.errorAttribution,
    ...(status === 'missed' ? { delaySeconds: Math.floor(age(p, now)) } : {}),
  });
}
function inactiveReason(p: Delivery, disconnected?: Date | null) {
  return p.environment === 'live' && !disconnected
    ? 'account_reconnect_required'
    : 'account_not_active';
}
async function activeBrand(tx: Tx, brandId: string) {
  return !!(
    await tx.execute(
      sql`select id from brands where id=${brandId} and status='active' for share`,
    )
  ).rowCount;
}
async function claimAccount(
  tx: Tx,
  p: Delivery,
  now: Date,
  sent: number,
  limit: number,
) {
  const [account] = await tx
    .select()
    .from(socialAccounts)
    .where(eq(socialAccounts.id, p.accountId))
    .for('no key update');
  if (!account?.active) {
    await closeUnsent(
      tx,
      p,
      now,
      'failed',
      inactiveReason(p, account?.disconnectedAt),
      sent > 0,
    );
    return;
  }
  const [busy] = await tx
    .select({ id: attempts.id })
    .from(attempts)
    .where(
      and(eq(attempts.accountId, p.accountId), isNull(attempts.finishedAt)),
    );
  if (busy) return;
  const checked = storedSnapshot.safeParse(p.snapshot);
  if (
    !checked.success ||
    checked.data.accountId !== p.accountId ||
    checked.data.network !== p.network
  ) {
    await closeUnsent(tx, p, now, 'failed', 'invalid_snapshot', sent > 0);
    return;
  }
  if (await pendingErasure(tx, p.postId, [checked.data])) {
    await closeUnsent(tx, p, now, 'failed', 'erasure_pending', sent > 0);
    return;
  }
  const { image, content } = checked.data;
  let attachment: CreateInput['image'];
  if (image) {
    const payload = await privateImage(tx, p, image);
    if (!payload) {
      await closeUnsent(tx, p, now, 'failed', 'media_not_found', sent > 0);
      return;
    }
    attachment = {
      payload,
      sha256: image.sha256,
      mimeType: image.mimeType,
      altText: content.media[0]?.altText,
    };
  }
  const reset = await take(tx, p.environment + ':provider:' + p.network, limit);
  if (reset) {
    const delayed = await transition(tx, p, now, {
      nextAttemptAt: reset,
      errorCode: 'provider_rate_limited',
    });
    await wake(tx, delayed, reset);
    return;
  }
  const row = await transition(tx, p, now, {
    status: 'publishing',
    executionPhase: 'preparing',
    nextAttemptAt: null,
    errorCode: null,
  });
  const [attempt] = await tx
    .insert(attempts)
    .values({
      ...scope(p),
      accountId: p.accountId,
      generation: p.generation,
      contentVersion: p.contentVersion,
      scheduledFor: p.scheduledAt,
      claimedAt: now,
      leaseUntil: new Date(+now + 120000),
    })
    .returning();
  await invalidateChanges(tx, p.id);
  await record(tx, row, 'claimed', {}, attempt);
  const input: CreateInput = {
    image: attachment,
    id: attempt!.id,
    attempt: sent + 1,
    accountId: p.accountId,
    network: p.network,
    generation: p.generation,
    behavior: account.behavior as CreateInput['behavior'],
    text: content.text,
  };
  return { p: row, attempt: attempt!, input };
}
async function finishAttempt(
  tx: Tx,
  a: Attempt,
  now: Date,
  outcome: string,
  code?: string,
  externalId?: string,
) {
  await tx
    .update(attempts)
    .set({
      ...change(now),
      outcome,
      finishedAt: now,
      errorCode: code,
      externalId,
    })
    .where(and(eq(attempts.id, a.id), isNull(attempts.finishedAt)));
}
async function retryCount(tx: Tx, p: Delivery) {
  return (await history(tx, p)).filter((a) => a.outcome !== 'abandoned').length;
}
async function complete(
  tx: Tx,
  p: Delivery,
  a: Attempt,
  now: Date,
  result: Exclude<Result, { kind: 'processing' }>,
  count: number,
) {
  const { status, nextAttemptAt, externalId, errorCode, providerError } =
    classify(result, now, count);
  await finishAttempt(tx, a, now, result.kind, providerError, externalId);
  const row = await transition(tx, p, now, {
    status,
    errorAttribution: attribution(providerError),
    nextAttemptAt,
    errorCode:
      p.environment === 'live' &&
      (providerError === 'reconnect_required' ||
        providerError === 'refresh_uncertain')
        ? 'account_reconnect_required'
        : errorCode,
    executionPhase: null,
    externalId,
    externalUrl: result.kind === 'published' ? result.externalUrl : undefined,
  });
  if (nextAttemptAt) await wake(tx, row, nextAttemptAt);
  else await settle(tx, p, status, !!a.dispatchStartedAt);
  if (p.environment === 'test' && providerError === 'reconnect_required') {
    await tx
      .update(socialAccounts)
      .set({ ...change(now), active: false })
      .where(eq(socialAccounts.id, p.accountId));
    await accountEvent(tx, p.accountId, 'reconnect_required', {
      type: 'system',
    });
  }
  await record(
    tx,
    row,
    status,
    { errorCode: row.errorCode, externalId, attribution: row.errorAttribution },
    a,
  );
}
async function abandon(
  tx: Tx,
  p: Delivery,
  a: Attempt,
  now: Date,
  all: Attempt[],
) {
  await finishAttempt(tx, a, now, 'abandoned');
  const last = all.findLastIndex((r) => r.outcome && r.outcome !== 'abandoned');
  if (all.length - last - 1 > 3)
    return closeUnsent(
      tx,
      p,
      now,
      'failed',
      'internal_error',
      all.some((r) => r.dispatchStartedAt),
    );
  const row = await transition(tx, p, now, {
    status: 'queued',
    executionPhase: null,
  });
  await wake(tx, row, now);
  await record(tx, row, 'abandoned', {}, a);
}
async function processing(
  tx: Tx,
  p: Delivery,
  a: Attempt,
  now: Date,
  reference: string,
) {
  const nextAttemptAt = new Date(+now + 5000);
  await tx
    .update(attempts)
    .set({
      ...change(now),
      reference,
      pollUntil: a.pollUntil ?? new Date(+now + 300000),
      leaseUntil: nextAttemptAt,
    })
    .where(eq(attempts.id, a.id));
  const row = await transition(tx, p, now, {
    executionPhase: 'provider_processing',
    nextAttemptAt,
  });
  await record(tx, row, 'processing', {}, a);
}
export class Execution {
  constructor(
    private db: DatabaseService,
    private gateway: Gateway,
    private options: Options,
    private clients?: SocialClients,
  ) {}
  async expire(job: Job) {
    await this.db.db.transaction(async (tx) => {
      const p = await locked(tx, job.id, job.environment);
      if (
        !p ||
        p.workspaceId !== job.workspaceId ||
        p.version !== job.version ||
        !ready.includes(p.status) ||
        !(await activeBrand(tx, p.brandId))
      )
        return;
      const now = await clock(tx);
      if (
        age(p, now) > this.options.grace &&
        !(await history(tx, p)).some((a) => a.dispatchStartedAt)
      )
        await closeUnsent(tx, p, now, 'missed', 'schedule_missed', false);
    });
  }
  claim(job: Job): Promise<Claim | undefined> {
    return this.db.db.transaction(async (tx) => {
      const p = await locked(tx, job.id, job.environment);
      const now = await clock(tx);
      if (p?.environment === 'live' && !this.clients?.get(p.network)) return;
      if (!p || !eligible(job, p, now) || !(await activeBrand(tx, p.brandId)))
        return;
      const sent = (await history(tx, p)).filter(
        (a) => a.dispatchStartedAt,
      ).length;
      if (!sent && age(p, now) > this.options.grace) {
        await closeUnsent(tx, p, now, 'missed', 'schedule_missed', false);
        return;
      }
      const queued = await enqueueDue(tx, p, now);
      return claimAccount(tx, queued, now, sent, this.options.perMinute);
    });
  }
  dispatch(c: Claim, revision?: Revision) {
    return this.db.db
      .transaction(async (tx) => {
        const p = await locked(tx, c.p.id, c.p.environment);
        if (p?.version !== c.p.version || p.status !== 'publishing')
          return false;

        const first = c.input.attempt === 1;
        try {
          if (p.environment === 'live') {
            await requireActiveGrant(tx, p, revision);
          }
          await recordDispatch(tx, p, c.attempt.id, first);
        } catch (error) {
          if (!(error instanceof PublishingError)) throw error;
          const now = await clock(tx);
          await finishAttempt(tx, c.attempt, now, 'failed', error.code);
          await closeUnsent(tx, p, now, 'failed', error.code, !first);
          return false;
        }
        const now = await clock(tx);
        const won = await markDispatch(tx, p, c.attempt, now);
        const late = age(p, now);
        const row = await transition(tx, p, now, {
          executionPhase: 'dispatch',
          ...(first
            ? {
                late: late > this.options.late,
                lateBySeconds: Math.floor(late),
              }
            : {}),
        });
        await record(tx, row, 'dispatch', {}, won);
        return true;
      })
      .catch((err: unknown) => {
        if (err instanceof ExpiredClaim) return false;
        throw err;
      });
  }
  async save(a: Attempt, result: Result, revision?: Revision) {
    await this.db.db.transaction(async (tx) => {
      const p = await locked(tx, a.publicationId, a.environment);
      if (!p) return;
      const [actual] = await tx
        .select()
        .from(attempts)
        .where(and(eq(attempts.id, a.id), eq(attempts.token, a.token)));
      if (!actual?.dispatchStartedAt) return;
      const now = await clock(tx);
      if (actual.finishedAt || p.generation !== a.generation) {
        if (actual.outcome === 'unknown' && result.kind === 'published')
          await lateEvidence(
            tx,
            p,
            actual,
            now,
            result.externalId,
            result.externalUrl,
          );
        return;
      }
      if (result.kind === 'processing')
        return processing(tx, p, actual, now, result.reference);
      const count = await retryCount(tx, p);
      const stale =
        p.environment === 'live' &&
        revision &&
        result.kind === 'failed' &&
        result.code === 'reconnect_required' &&
        !(await revoke(tx, p.accountId, revision));
      await complete(
        tx,
        p,
        actual,
        now,
        stale
          ? { kind: 'failed', safeToRetry: false, code: 'credential_changed' }
          : result,
        count,
      );
    });
  }
  // Cada foto ocupa varias veces su peso mientras se envía. Sin este tope, ocho a la vez agotan el worker.
  private readonly sendingImages = new ImageSlots(2, Infinity);
  async run(job: Job, closing?: AbortSignal) {
    if (!job.image) return this.deliver(job);
    // Espera antes de reclamar para no gastar el plazo del intento. Al cerrar, queda en cola para otro worker.
    return this.sendingImages.run(async () =>
      closing?.aborted ? undefined : this.deliver(job),
    );
  }
  private async deliver(job: Job) {
    const c = await this.claim(job);
    if (!c) return;
    if (c.p.environment === 'live') {
      await this.runLive(c, this.clients!.get(c.p.network)!);
    } else {
      if (!(await this.dispatch(c))) return;
      await this.call(c.attempt, (signal) =>
        this.gateway.create(c.input, signal),
      );
    }
    const [current] = await this.db.db
      .select()
      .from(publications)
      .where(eq(publications.id, job.id));
    if (!current) return;
    const { status, network, postId, accountId } = current;
    transitions.add(1, { status, network, environment: current.environment });
    return {
      status,
      network,
      postId,
      socialAccountId: accountId,
      attemptId: c.attempt.id,
    };
  }
  private async runLive(c: Claim, client: SocialClient) {
    let ticket: Ticket;
    try {
      ticket = await new TokenStore(this.db, this.clients!).get(
        c.p,
        c.p.accountId,
      );
    } catch (error) {
      const code =
        error instanceof CredentialError ? error.code : 'internal_error';
      this.options.reportError?.(error);
      await this.preparationFailed(c, code);
      return;
    }
    if (c.input.image && !client.canUpload(ticket.session)) {
      await this.preparationFailed(c, 'media_reconnect_required');
      return;
    }
    const revision = { id: ticket.id, version: ticket.version };
    if (!(await this.dispatch(c, revision))) return;
    await this.call(
      c.attempt,
      (signal) =>
        client.publish(ticket.session, c.input.text, signal, c.input.image),
      revision,
    );
  }
  private async preparationFailed(c: Claim, code: string) {
    await this.db.db.transaction(async (tx) => {
      const p = await locked(tx, c.p.id, c.p.environment);
      if (p?.version !== c.p.version || p.executionPhase !== 'preparing')
        return;
      const now = await clock(tx);
      if (c.attempt.leaseUntil <= now) return;
      await complete(
        tx,
        p,
        c.attempt,
        now,
        {
          kind: 'failed',
          code,
          safeToRetry: retryable.has(code),
        },
        await retryCount(tx, p),
      );
    });
  }
  private async call(
    a: Attempt,
    send: (signal: AbortSignal) => Promise<Result>,
    revision?: Revision,
  ) {
    const deadline = new AbortController();
    const pending = Promise.resolve()
      .then(() => send(deadline.signal))
      .catch((): Result =>
        a.reference
          ? { kind: 'processing', reference: a.reference }
          : { kind: 'unknown' },
      );
    // AbortSignal.timeout retendría la foto los 30 segundos aunque el envío ya hubiera terminado.
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        deadline.abort(new DOMException('Plazo agotado', 'TimeoutError'));
        resolve(null);
      }, 30000);
    });
    const result = await Promise.race([pending, timeout]);
    clearTimeout(timer);
    await this.save(
      a,
      result ??
        (a.reference
          ? { kind: 'processing', reference: a.reference }
          : { kind: 'unknown' }),
      revision,
    );
    if (!result)
      void pending
        .then(async (late) => {
          if (late.kind === 'published') await this.save(a, late);
        })
        .catch((error: unknown) => this.options.reportError?.(error));
  }
  async recover(id: string, environment: Job['environment'] = 'test') {
    const poll = await this.db.db.transaction(async (tx) => {
      const p = await locked(tx, id, environment);
      if (p?.status !== 'publishing') return;
      const all = await history(tx, p);
      const a = all.find((r) => !r.finishedAt);
      const now = await clock(tx);
      if (!a || a.leaseUntil > now) return;
      if (!a.dispatchStartedAt) {
        await abandon(tx, p, a, now, all);
        return;
      }
      if (canPoll(environment, a, now)) {
        await tx
          .update(attempts)
          .set({ ...change(now), leaseUntil: new Date(+now + 35000) })
          .where(eq(attempts.id, a.id));
        return a;
      }
      await complete(tx, p, a, now, { kind: 'unknown' }, all.length);
    });
    if (poll)
      await this.call(poll, (signal) =>
        this.gateway.poll(poll.reference!, signal),
      );
  }
}
function canPoll(environment: Job['environment'], a: Attempt, now: Date) {
  return (
    environment === 'test' && a.reference && a.pollUntil && a.pollUntil > now
  );
}
class ExpiredClaim extends Error {}
async function lateEvidence(
  tx: Tx,
  p: Delivery,
  a: Attempt,
  now: Date,
  externalId: string,
  externalUrl?: string,
) {
  const [known] = await tx
    .select({ id: executionEvents.id })
    .from(executionEvents)
    .where(
      and(
        eq(executionEvents.attemptId, a.id),
        eq(executionEvents.eventType, 'publication.late_evidence'),
      ),
    );
  if (known) return;
  // Se concilia el consumo incluso si el titular ya renunció a la evidencia.
  const erased = (p.snapshot as { erased?: boolean }).erased;
  await record(tx, p, 'late_evidence', erased ? {} : { externalId }, a);
  if (p.generation === a.generation && p.status === 'unknown') {
    const row = await transition(tx, p, now, {
      status: 'published',
      externalId,
      externalUrl,
      errorCode: null,
    });
    await record(tx, row, 'resolved', { by: 'provider', externalId }, a);
  }
  await confirmLate(tx, p, a.generation);
}

function classify(
  result: Exclude<Result, { kind: 'processing' }>,
  now: Date,
  count: number,
) {
  if (result.kind !== 'failed')
    return {
      status: result.kind,
      nextAttemptAt: null,
      errorCode: null,
      providerError: undefined,
      externalId: result.kind === 'published' ? result.externalId : undefined,
    };
  const delay = result.safeToRetry
    ? retryDelay(count, result.retryAfter)
    : null;
  return {
    status: delay === null ? 'failed' : 'retry_scheduled',
    nextAttemptAt: delay === null ? null : new Date(+now + delay),
    externalId: undefined,
    errorCode:
      result.safeToRetry && delay === null ? 'retries_exhausted' : result.code,
    providerError: result.code,
  };
}

function eligible(job: Job, p: Delivery, now: Date) {
  if (
    job.environment !== p.environment ||
    job.workspaceId !== p.workspaceId ||
    job.version !== p.version
  )
    return false;
  if (!ready.includes(p.status)) return false;
  if (p.nextAttemptAt && p.nextAttemptAt > now) return false;
  return p.generation > 1 || !p.scheduledAt || p.scheduledAt <= now;
}

async function requireActiveGrant(tx: Tx, p: Delivery, revision?: Revision) {
  const [grant] = revision
    ? await tx
        .select({ id: credentials.id })
        .from(credentials)
        .innerJoin(socialAccounts, eq(socialAccounts.id, credentials.accountId))
        .where(
          and(
            eq(credentials.id, revision.id),
            eq(credentials.version, revision.version),
            isNull(credentials.lease),
            eq(credentials.accountId, p.accountId),
            eq(socialAccounts.active, true),
          ),
        )
        .for('share')
    : [];
  if (!grant) fail('credential_changed', 409);
}

async function markDispatch(tx: Tx, p: Delivery, attempt: Attempt, now: Date) {
  const snapshot = storedSnapshot.parse(p.snapshot);
  const [won] = await tx
    .update(attempts)
    .set({
      ...change(now),
      dispatchStartedAt: now,
      costMicros:
        p.environment === 'live' && p.network === 'x'
          ? providerCost(snapshot)
          : (snapshot.simulatedXChargeMicros ?? 0),
      costClass: snapshot.costClass,
      priceVersion:
        p.environment === 'test' ? 'sim-1' : (snapshot.priceVersion ?? null),
    })
    .where(
      and(
        eq(attempts.id, attempt.id),
        eq(attempts.token, attempt.token),
        isNull(attempts.dispatchStartedAt),
        isNull(attempts.finishedAt),
        sql`lease_until>clock_timestamp()`,
      ),
    )
    .returning();
  if (!won) throw new ExpiredClaim();

  return won;
}

async function enqueueDue(tx: Tx, p: Delivery, now: Date) {
  if (p.status === 'queued') return p;
  const queued = await transition(tx, p, now, {
    status: 'queued',
    nextAttemptAt: null,
  });
  await record(tx, queued, 'queued');
  return queued;
}
