import { lockSubscription } from '../capacity.js';
import { accessWarning, accountEvent } from './events.js';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { and, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import { credentials } from '../../../modules/publishing/publishing.schema.js';
import { socialAccounts } from '../../../modules/workspaces/brands.schema.js';
import { audit } from '../../../modules/identity/access.schema.js';
import type { DatabaseService } from '../database.service.js';
import { clock, type Tx } from '../access/directory.js';
import {
  RefreshPostponed,
  type SocialClient,
  type SocialClients,
  type SocialSession,
} from '../../social-sdk/client.js';
import { change, type Scope } from './session.js';

export const binding = (b: Scope, id: string) =>
  [b.environment, b.workspaceId, b.brandId, id].join(':');
function scoped(b: Scope, id: string) {
  return and(
    eq(credentials.accountId, id),
    eq(credentials.workspaceId, b.workspaceId),
    eq(credentials.brandId, b.brandId),
    eq(credentials.environment, b.environment),
  );
}
export async function imagePermissionError(tx: Tx, b: Scope, id: string) {
  const [row] = await tx
    .select({ allowed: credentials.canUpload })
    .from(credentials)
    .where(scoped(b, id))
    .for('share');
  if (row?.allowed === null) return 'media_permission_pending';
  if (!row?.allowed) return 'media_reconnect_required';
}
export async function releaseSlot(tx: Tx, id: string) {
  await lockSubscription(tx, id);
  await tx.execute(
    sql`update subscription_allocations set active_accounts=active_accounts-1,version=version+1,updated_at=clock_timestamp() where workspace_id=${id} and active_accounts>0`,
  );
}
export async function revoke(tx: Tx, accountId: string, revision: Revision) {
  const [account] = await tx
    .select()
    .from(socialAccounts)
    .where(eq(socialAccounts.id, accountId))
    .for('update');
  if (!account?.active || account.environment !== 'live') return false;
  const deleted = await tx
    .delete(credentials)
    .where(
      and(
        eq(credentials.accountId, accountId),
        eq(credentials.id, revision.id),
        eq(credentials.version, revision.version),
      ),
    )
    .returning({ id: credentials.id });
  if (!deleted.length) return false;
  await tx
    .update(socialAccounts)
    .set({ ...change(await clock(tx)), active: false, isDefault: false })
    .where(eq(socialAccounts.id, accountId));
  await accountEvent(tx, accountId, 'reconnect_required', { type: 'system' });
  await releaseSlot(tx, account.workspaceId);
  await tx.insert(audit).values({
    action: 'account.reconnect_required',
    workspaceId: account.workspaceId,
    environment: 'live',
    resourceId: accountId,
    channel: 'operator',
  });
  return true;
}
// Avisa una vez por consentimiento, siete días antes. Al programar fuera de plazo ya se advierte.
// No cambia la versión: identifica la rotación de tokens en curso.
export async function warnExpiring(tx: Tx, now: Date) {
  const { rows } = await tx.execute<{
    id: string;
    account: string;
    ends: Date;
  }>(sql`
 select c.id,c.social_account_id as account,c.access_ends_at as ends
 from social_credentials c join social_accounts a on a.id=c.social_account_id
 join brands b on b.id=c.brand_id and b.status='active'
 where a.active and c.expiry_warned_at is null and c.access_ends_at<=${now}::timestamptz+interval '7 days'
 order by c.access_ends_at limit 100 for update of c skip locked`);
  for (const row of rows) {
    await accessWarning(tx, row.account, new Date(row.ends));
    await tx
      .update(credentials)
      .set({ warnedAt: now, updatedAt: now })
      .where(eq(credentials.id, row.id));
  }
  return rows.length;
}
type Row = typeof credentials.$inferSelect;
export type Revision = Pick<Row, 'id' | 'version'>;
export type Ticket = Revision & { session: SocialSession };
type Step =
  | { kind: 'wait' }
  | { kind: 'ready'; value: Ticket }
  | { kind: 'expired'; revision: Revision }
  | { kind: 'lapsed'; revision: Revision }
  | {
      kind: 'refresh';
      row: Row;
      session: SocialSession;
      lease: string;
      client: SocialClient;
    };
export class CredentialError extends Error {
  constructor(
    readonly code:
      | 'credential_read_failed'
      | 'credential_unreadable'
      | 'account_reconnect_required'
      | 'credential_changed'
      | 'refresh_in_progress'
      | 'refresh_postponed'
      | 'refresh_uncertain',
    cause?: unknown,
  ) {
    super(code, { cause });
  }
}
export class TokenStore {
  constructor(
    private db: DatabaseService,
    private clients: SocialClients,
  ) {}
  async restorePermissions(reportError: (error: unknown) => void) {
    let cursor: string | undefined;
    for (;;) {
      const rows: { row: Row; network: string }[] = await this.db.db
        .select({ row: credentials, network: socialAccounts.network })
        .from(credentials)
        .innerJoin(socialAccounts, eq(socialAccounts.id, credentials.accountId))
        .where(
          and(
            isNull(credentials.canUpload),
            isNull(credentials.lease),
            cursor ? gt(credentials.id, cursor) : undefined,
          ),
        )
        .orderBy(credentials.id)
        .limit(100);
      if (!rows.length) return;
      for (const { row, network } of rows) {
        cursor = row.id;
        const client = this.clients.get(network);
        if (!client) continue;
        let session: SocialSession;
        try {
          session = client.session(row.sealed, binding(row, row.accountId));
        } catch (error) {
          reportError(error);
          continue;
        }
        await this.db.db
          .update(credentials)
          .set({
            canUpload: client.canUpload(session),
            version: sql`version+1`,
            updatedAt: sql`clock_timestamp()`,
          })
          .where(
            and(
              eq(credentials.id, row.id),
              eq(credentials.version, row.version),
              isNull(credentials.canUpload),
            ),
          );
      }
    }
  }
  // Un token de renovación sin usar también caduca. Una cuenta puede pasar meses sin publicar.
  async keepAlive(reportError: (error: unknown) => void, signal?: AbortSignal) {
    const rows = await this.db.db
      .select({ row: credentials, network: socialAccounts.network })
      .from(credentials)
      .innerJoin(socialAccounts, eq(socialAccounts.id, credentials.accountId))
      .where(
        and(
          eq(socialAccounts.active, true),
          // Con un final fijo, renovar no lo aplaza.
          isNull(credentials.accessEndsAt),
          isNull(credentials.lease),
          lt(credentials.updatedAt, sql`clock_timestamp()-interval '30 days'`),
        ),
      )
      .orderBy(credentials.updatedAt)
      .limit(20);
    for (const { row, network } of rows) {
      if (signal?.aborted) return;
      if (!this.clients.get(network)) continue;
      await this.get(row, row.accountId, row).catch(reportError);
    }
  }
  async get(
    b: Scope,
    id: string,
    refreshIfCurrent?: Revision,
  ): Promise<Ticket> {
    for (let i = 0; i < 310; i++) {
      const next = await this.claim(b, id, refreshIfCurrent).catch(
        (error: unknown) => {
          if (error instanceof CredentialError) throw error;
          throw new CredentialError('credential_read_failed', error);
        },
      );
      if (next.kind === 'wait') {
        await pause(200);
        continue;
      }
      if (next.kind === 'ready') return next.value;
      if (next.kind === 'lapsed') return this.lapse(id, next.revision);
      if (next.kind === 'expired') {
        return this.invalidateRotation(id, next.revision);
      }
      return this.rotate(next);
    }
    throw new CredentialError('refresh_in_progress');
  }
  private claim(
    b: Scope,
    id: string,
    refreshIfCurrent?: Revision,
  ): Promise<Step> {
    return this.db.db.transaction(async (tx) => {
      const [found] = await tx
        .select({ row: credentials, network: socialAccounts.network })
        .from(credentials)
        .innerJoin(socialAccounts, eq(socialAccounts.id, credentials.accountId))
        .where(scoped(b, id))
        .for('update', { of: credentials });
      const row = found?.row;
      const client = found && this.clients.get(found.network);
      if (!row || !client || b.environment !== 'live')
        throw new CredentialError('account_reconnect_required');
      const now = await clock(tx);
      if (row.leaseUntil)
        return row.leaseUntil > now
          ? { kind: 'wait' }
          : { kind: 'expired', revision: row };
      let session: SocialSession;
      try {
        session = client.session(row.sealed, binding(b, id));
      } catch (error) {
        throw new CredentialError('credential_unreadable', error);
      }
      if (!needsRefresh(row, session, now, refreshIfCurrent))
        return {
          kind: 'ready',
          value: { id: row.id, version: row.version, session },
        };
      if (!client.canRefresh(session)) return { kind: 'lapsed', revision: row };
      const lease = randomUUID();
      await tx
        .update(credentials)
        .set({ ...change(now), lease, leaseUntil: new Date(+now + 60000) })
        .where(eq(credentials.id, row.id));
      return { kind: 'refresh', row, lease, session, client };
    });
  }
  private async rotate({
    row,
    session,
    lease,
    client,
  }: Extract<Step, { kind: 'refresh' }>) {
    try {
      const fresh = await client.refresh(session);
      if (
        client.identity(fresh).externalId !==
        client.identity(session).externalId
      )
        throw new Error('Identity changed');
      const sealed = client.seal(fresh, binding(row, row.accountId));
      const saved = await this.db.db
        .update(credentials)
        .set({
          sealed,
          canUpload: client.canUpload(fresh),
          version: sql`version+1`,
          updatedAt: sql`clock_timestamp()`,
          lease: null,
          leaseUntil: null,
        })
        .where(
          and(
            eq(credentials.id, row.id),
            eq(credentials.version, row.version + 1),
            eq(credentials.lease, lease),
            sql`refresh_until>clock_timestamp()`,
          ),
        )
        .returning({ id: credentials.id, version: credentials.version });
      if (!saved[0])
        return this.invalidateRotation(row.accountId, {
          id: row.id,
          version: row.version + 1,
        });
      return { ...saved[0], session: fresh };
    } catch (error) {
      if (error instanceof CredentialError) throw error;
      if (error instanceof RefreshPostponed)
        return this.release(row, lease, error);
      return this.invalidateRotation(
        row.accountId,
        { id: row.id, version: row.version + 1 },
        error,
      );
    }
  }
  private async release(
    row: Row,
    lease: string,
    cause: RefreshPostponed,
  ): Promise<never> {
    await this.db.db
      .update(credentials)
      .set({
        version: sql`version+1`,
        updatedAt: sql`clock_timestamp()`,
        lease: null,
        leaseUntil: null,
      })
      .where(and(eq(credentials.id, row.id), eq(credentials.lease, lease)));
    throw new CredentialError('refresh_postponed', cause);
  }
  // El consentimiento terminó y la red no ofrece renovarlo.
  private async lapse(accountId: string, revision: Revision): Promise<never> {
    const removed = await this.db.db.transaction((tx) =>
      revoke(tx, accountId, revision),
    );
    throw new CredentialError(
      removed ? 'account_reconnect_required' : 'credential_changed',
    );
  }
  private async invalidateRotation(
    accountId: string,
    revision: Revision,
    cause?: unknown,
  ): Promise<never> {
    const removed = await this.db.db.transaction((tx) =>
      revoke(tx, accountId, revision),
    );
    throw new CredentialError(
      removed ? 'refresh_uncertain' : 'credential_changed',
      cause,
    );
  }
}

function needsRefresh(
  row: Revision,
  session: SocialSession,
  now: Date,
  refreshIfCurrent?: Revision,
) {
  // Una solicitud anticipada solo puede rotar la revisión que observó.
  const requested =
    refreshIfCurrent?.id === row.id && refreshIfCurrent.version === row.version;
  const due =
    session.expiresAt && Date.parse(session.expiresAt) <= +now + 60000;
  return requested || !!due;
}
