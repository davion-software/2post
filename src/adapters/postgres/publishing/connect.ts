import { accountEvent, by } from './events.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import {
  connections,
  credentials,
  publications,
} from '../../../modules/publishing/publishing.schema.js';
import {
  socialAccounts,
  brands,
} from '../../../modules/workspaces/brands.schema.js';
import { workspaces } from '../../../modules/workspaces/workspaces.schema.js';
import {
  missing,
  AccessError,
} from '../../../modules/identity/application/access.js';
import {
  fail,
  PublishingError,
  type PublishingCommand,
} from '../../../modules/publishing/publishing.contracts.js';
import {
  Consent,
  type BrowserInput,
} from '../../../modules/publishing/connect.contracts.js';
import type {
  SocialClient,
  SocialClients,
  SocialSession,
} from '../../social-sdk/client.js';
import type { DatabaseService } from '../database.service.js';
import {
  clock,
  authority,
  revalidateRequester,
  type Tx,
} from '../access/directory.js';
import { claimLiveSlot } from '../billing.js';
import { lockWorkspace } from './approvals.js';
import {
  hash,
  change,
  session,
  scopeFor,
  need,
  lockAuthority,
  event,
  type Session,
  type Scope,
} from './session.js';
import { invalidateChanges, record, transition } from './delivery.js';
import { settle } from './usage.js';
import { recordXRead, requireXPlan } from './x-charges.js';
import { releaseSlot, binding } from './tokens.js';

type Row = typeof connections.$inferSelect;
const random = () => randomBytes(32).toString('base64url');
const expired = (row: Row, now: Date) =>
  row.expiresAt <= now && !['completed', 'failed'].includes(row.status);
export async function connectLink(
  s: Session,
  c: PublishingCommand<'create_connect_link'>,
  clients: SocialClients,
) {
  const b = scopeFor(s, c.body.brandId);
  const network = c.body.network;
  const client = clients.get(network);
  const requestedId = c.body.reconnectAccountId;
  need(s, b, 'accounts:manage', requestedId);
  if (
    requestedId &&
    !s.accounts.some(
      (a) =>
        a.id === requestedId &&
        a.brandId === b.brandId &&
        a.network === network,
    )
  )
    missing();
  if (c.body.accountType === 'organization')
    fail('account_type_unavailable', 409);
  const live = b.environment === 'live';
  if (live && !client) fail('network_unavailable', 409);
  if (live && network === 'x') await requireXPlan(s.tx, b.workspaceId, s.now);
  const token = random();
  const expiresAt = new Date(+s.now + 900000);
  const [r] = await s.tx
    .insert(connections)
    .values({
      ...b,
      network,
      apiKeyId: s.data.actor.apiKeyId,
      linkDigest: hash(token),
      expiresAt,
      requestedId,
    })
    .returning();
  await event(s, b, 'connect.created', r!.id);
  const origin = live ? client!.origin : s.origin;
  return {
    id: r!.id,
    expiresAt,
    connectUrl:
      origin +
      (origin.startsWith('https:') ? '/connect#' : '/connect/') +
      token,
  };
}

export async function connectionStatus(s: Session, id: string) {
  const [row] = await s.tx
    .select()
    .from(connections)
    .where(
      and(
        eq(connections.id, id),
        eq(connections.environment, s.data.actor.environment),
      ),
    );
  if (!row) missing();
  const b = scopeFor(s, row.brandId);
  need(s, b, 'accounts:read', row.accountId ?? row.requestedId ?? undefined);
  const status = expired(row, s.now)
    ? 'expired'
    : ['completed', 'failed'].includes(row.status)
      ? row.status
      : 'pending';
  return {
    id,
    status,
    expiresAt: row.expiresAt,
    accountId: row.accountId ?? undefined,
    error: row.error ?? undefined,
  };
}
export async function disconnect(s: Session, id: string) {
  const a = s.accounts.find((v) => v.id === id) ?? missing();
  const b = scopeFor(s, a.brandId);
  need(s, b, 'accounts:manage', id);
  const rows = await s.tx
    .select()
    .from(publications)
    .where(
      and(
        eq(publications.accountId, id),
        eq(publications.environment, b.environment),
        inArray(publications.status, [
          'scheduled',
          'queued',
          'retry_scheduled',
        ]),
      ),
    )
    .orderBy(publications.id)
    .for('update');
  for (const p of rows) {
    const saved = await transition(s.tx, p, s.now, {
      status: 'cancelled',
      cancelReason: 'account_disconnected',
      nextAttemptAt: null,
    });
    await invalidateChanges(s.tx, p.id);
    await settle(s.tx, p, 'cancelled', p.status === 'retry_scheduled');
    await record(
      s.tx,
      saved,
      'cancelled',
      { reason: 'account_disconnected' },
      undefined,
      s,
    );
  }
  const [current] = await s.tx
    .select()
    .from(socialAccounts)
    .where(eq(socialAccounts.id, id))
    .for('update');
  if (!current!.disconnectedAt) {
    if (current!.active && b.environment === 'live')
      await releaseSlot(s.tx, b.workspaceId);
    await s.tx.delete(credentials).where(eq(credentials.accountId, id));
    await s.tx
      .update(socialAccounts)
      .set({
        ...change(s.now),
        active: false,
        isDefault: false,
        disconnectedAt: s.now,
      })
      .where(eq(socialAccounts.id, id));
    await accountEvent(s.tx, id, 'disconnected', by(s));
    await event(s, b, 'account.disconnected', id);
  }
  return {
    id,
    status: 'disconnected',
    revocation: 'local_only',
    cancelled: rows.length,
  };
}
async function verify(tx: Tx, row: Row, origin: string) {
  await lockWorkspace(tx, row.workspaceId);
  await lockAuthority(tx, row.apiKeyId, row.workspaceId);
  const actor = await revalidateRequester(tx, row);
  const s = await session(
    tx,
    await authority(tx, actor),
    await clock(tx),
    'rest',
    origin,
    '',
  );
  const b = scopeFor(s, row.brandId);
  need(s, b, 'accounts:manage', row.requestedId ?? undefined);
  if (expired(row, s.now)) fail('connect_expired', 410);
  return { s, b };
}

type Identity = { externalId: string; name: string; oauth?: SocialSession };
async function activate(
  s: Session,
  b: Scope,
  row: Row,
  identity: Identity,
  client: SocialClient | undefined,
) {
  const { externalId, name, oauth } = identity;
  const paid = b.environment === 'live' && row.network === 'x';
  if (paid) await requireXPlan(s.tx, b.workspaceId, s.now);
  const old = await previousAccount(s, b, row, externalId);
  const id = old?.id ?? randomUUID();
  const isDefault =
    old?.isDefault ||
    !s.accounts.some(
      (a) => a.brandId === b.brandId && a.network === row.network && a.active,
    );
  if (old)
    await s.tx
      .update(socialAccounts)
      .set({
        ...change(s.now),
        active: true,
        disconnectedAt: null,
        externalId,
        name,
        isDefault,
      })
      .where(eq(socialAccounts.id, id));
  else
    await s.tx.insert(socialAccounts).values({
      ...b,
      id,
      network: row.network,
      name,
      externalId,
      isDefault,
      behavior: oauth ? 'oauth' : 'success',
    });
  await saveSession(s, b, id, oauth, client);
  if (paid) await recordXRead(s.tx, s.now);
  await s.tx
    .update(connections)
    .set({
      ...change(s.now),
      accountId: id,
      status: 'completed',
      sealedAttempt: null,
    })
    .where(eq(connections.id, row.id));
  await accountEvent(s.tx, id, 'connected', { type: 'connect_session' });
  await event(s, b, 'account.connected', id);
}
function checkOrigin(row: Row, origin: string, clients: SocialClients) {
  if (row.environment === 'live' && origin !== clients.get(row.network)?.origin)
    missing();
}
function cookieName(token: string) {
  return 'connect_' + hash(token).slice(0, 20);
}
function browserSecret(cookie: string, token: string) {
  const prefix = cookieName(token) + '=';
  return (
    cookie
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith(prefix))
      ?.slice(prefix.length) ?? ''
  );
}
export class ConnectionFlow extends Consent {
  constructor(
    private database: DatabaseService,
    private clients: SocialClients,
    private secret: string,
    private reportError: (error: unknown) => void,
  ) {
    super();
  }
  private client(row: Row) {
    return this.clients.get(row.network) ?? fail('network_unavailable', 409);
  }
  private csrf(token: string, cookie: string) {
    return hash([this.secret, token, cookie]);
  }
  async landing(token: string, origin: string) {
    return this.database.db.transaction(async (tx) => {
      const [entry] = await tx
        .select({
          row: connections,
          workspace: workspaces.name,
          brand: brands.name,
        })
        .from(connections)
        .innerJoin(workspaces, eq(workspaces.id, connections.workspaceId))
        .innerJoin(brands, eq(brands.id, connections.brandId))
        .where(eq(connections.linkDigest, hash(token)));
      if (
        !entry ||
        entry.row.status !== 'pending' ||
        expired(entry.row, await clock(tx))
      )
        missing();
      checkOrigin(entry.row, origin, this.clients);
      const key = random();
      return {
        workspace: entry.workspace,
        brand: entry.brand,
        environment: entry.row.environment,
        network: entry.row.network,
        csrf: this.csrf(token, key),
        cookie:
          cookieName(token) +
          '=' +
          key +
          '; Max-Age=900; Path=/connect; HttpOnly; SameSite=Lax' +
          (origin.startsWith('https:') ? '; Secure' : ''),
      };
    });
  }
  async begin(
    { origin, cookie, token }: BrowserInput,
    csrf: string,
    profile?: string,
  ) {
    const key = browserSecret(cookie, token);
    if (!key || this.csrf(token, key) !== csrf) missing();
    const state = hash(token).slice(0, 20) + '_' + random();
    const row = await this.database.db.transaction(async (tx) => {
      const [r] = await tx
        .select()
        .from(connections)
        .where(eq(connections.linkDigest, hash(token)))
        .for('update');
      if (!r || r.status !== 'pending') missing();
      checkOrigin(r, origin, this.clients);
      const { s } = await verify(tx, r, origin);
      await tx
        .update(connections)
        .set({
          ...change(s.now),
          status: 'starting',
          browserDigest: hash(key),
          stateDigest: hash(state),
        })
        .where(eq(connections.id, r.id));
      return r;
    });
    try {
      const { redirect, attempt } = await this.authorize(
        row,
        state,
        profile,
        origin,
      );
      await this.database.db.transaction(async (tx) => {
        await tx
          .update(connections)
          .set({
            ...change(await clock(tx)),
            status: 'authorizing',
            sealedAttempt: attempt,
          })
          .where(
            and(eq(connections.id, row.id), eq(connections.status, 'starting')),
          );
      });
      return redirect;
    } catch (error) {
      this.reportError(error);
      await this.fail(row.id, 'authorization_failed');
      return fail('authorization_failed', 409);
    }
  }
  private async authorize(
    row: Row,
    state: string,
    profile: string | undefined,
    origin: string,
  ) {
    if (row.environment === 'test') {
      const choice = profile === 'second' ? 'second' : 'first';
      return {
        redirect: origin + '/connect/callback?state=' + state + '&code=demo',
        attempt: choice,
      };
    }
    const verifier = random();
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const client = this.client(row);
    const data = await client.start(state, challenge);
    return {
      redirect: data.authorizationUrl,
      attempt: client.seal(
        { verifier, providerState: data.providerState },
        'connect:' + row.id,
      ),
    };
  }
  private async fail(id: string, error: string) {
    await this.database.db.transaction(async (tx) => {
      await tx
        .update(connections)
        .set({
          ...change(await clock(tx)),
          status: 'failed',
          error,
          sealedAttempt: null,
        })
        .where(
          and(
            eq(connections.id, id),
            inArray(connections.status, ['starting', 'exchanging']),
          ),
        );
    });
  }
  private claim(url: URL, cookie: string, state: string) {
    const key = cookie
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith('connect_' + state.slice(0, 20) + '='))
      ?.split('=')[1];
    if (!key) missing();
    return this.database.db.transaction(async (tx) => {
      const [r] = await tx
        .select()
        .from(connections)
        .where(
          and(
            eq(connections.stateDigest, hash(state)),
            eq(connections.browserDigest, hash(key)),
          ),
        )
        .for('update');
      if (!r || r.expiresAt <= (await clock(tx))) missing();
      checkOrigin(r, url.origin, this.clients);
      if (r.status === 'completed') return r;
      if (r.status !== 'authorizing') missing();
      await verify(tx, r, url.origin);
      await tx
        .update(connections)
        .set({
          ...change(await clock(tx)),
          status: 'exchanging',
          sealedAttempt: null,
        })
        .where(eq(connections.id, r.id));
      return r;
    });
  }
  async callback(url: URL, cookie: string) {
    const states = url.searchParams.getAll('state');
    if (states.length !== 1) missing();
    const row = await this.claim(url, cookie, states[0]!);
    if (row.status === 'completed') return { status: 'completed' };
    try {
      const identity = await this.exchange(row, url);
      await this.database.db.transaction(async (tx) => {
        const { s, b } = await verify(tx, row, url.origin);
        await activate(s, b, row, identity, this.clients.get(row.network));
      });
      return { status: 'completed' };
    } catch (err) {
      const error = connectionError(err);
      if (error === 'oauth_failed') this.reportError(err);
      await this.fail(row.id, error);
      return { status: 'failed', error };
    }
  }
  private async exchange(row: Row, url: URL): Promise<Identity> {
    const code = authorizationCode(url);
    if (row.environment === 'test') {
      if (code !== 'demo') missing();
      return {
        externalId: 'demo-' + row.network + '-' + row.sealedAttempt,
        name: 'Demo ' + row.network + ' ' + row.sealedAttempt,
      };
    }
    const client = this.client(row);
    const data = client.open(row.sealedAttempt!, 'connect:' + row.id) as {
      verifier: string;
      providerState?: string;
    };
    const oauth = await client.exchange(url.href, {
      id: row.id,
      backend: 'default',
      tenantId: row.workspaceId,
      principalId: row.apiKeyId,
      platforms: [client.network],
      capabilities: [],
      redirectUri: client.redirectUri,
      state: url.searchParams.get('state')!,
      codeVerifier: data.verifier,
      ...(data.providerState ? { providerState: data.providerState } : {}),
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
    });
    return { oauth, ...client.identity(oauth) };
  }
}
function connectionError(error: unknown) {
  if (error instanceof PublishingError) return error.code;
  if (error instanceof AccessError) return 'permission_denied';
  if (error instanceof Error && error.message === 'account_limit')
    return 'account_limit';
  return 'oauth_failed';
}

async function previousAccount(
  s: Session,
  b: Scope,
  row: Row,
  externalId: string,
) {
  const [old] = await s.tx
    .select()
    .from(socialAccounts)
    .where(
      and(
        eq(socialAccounts.workspaceId, b.workspaceId),
        eq(socialAccounts.environment, b.environment),
        eq(socialAccounts.network, row.network),
        eq(socialAccounts.externalId, externalId),
      ),
    )
    .for('update');
  if (!old && row.requestedId && b.environment === 'test') {
    const account = await testTransferAccount(
      s,
      b,
      row.requestedId,
      row.network,
    );
    if (account) return account;
  }
  if (row.requestedId && old?.id !== row.requestedId)
    fail('account_mismatch', 409);
  if (old && old.brandId !== row.brandId) fail('account_unavailable', 409);
  if (b.environment === 'live' && !old?.active)
    await claimLiveSlot(s.tx, b.workspaceId);
  return old;
}

async function saveSession(
  s: Session,
  b: Scope,
  id: string,
  oauth: SocialSession | undefined,
  client: SocialClient | undefined,
) {
  if (b.environment === 'live') {
    if (!client || !oauth) fail('oauth_failed', 409);
    const sealed = client.seal(oauth, binding(b, id));
    await s.tx.delete(credentials).where(eq(credentials.accountId, id));
    await s.tx.insert(credentials).values({
      ...b,
      accountId: id,
      sealed,
      canUpload: client.canUpload(oauth),
      accessEndsAt: client.accessEndsAt(oauth, s.now),
    });
  }
}

const denials = new Set([
  'access_denied',
  'user_cancelled_login',
  'user_cancelled_authorize',
]);
function authorizationCode(url: URL) {
  const errors = url.searchParams.getAll('error');
  const codes = url.searchParams.getAll('code');
  if (errors.length === 1 && denials.has(errors[0]!) && !codes.length)
    fail('consent_denied', 409);
  if (errors.length || codes.length !== 1 || !codes[0])
    fail('oauth_failed', 409);
  return codes[0];
}

async function testTransferAccount(
  s: Session,
  b: Scope,
  id: string,
  network: Row['network'],
) {
  const [account] = await s.tx
    .select()
    .from(socialAccounts)
    .where(
      and(
        eq(socialAccounts.id, id),
        eq(socialAccounts.brandId, b.brandId),
        eq(socialAccounts.network, network),
        eq(socialAccounts.active, false),
      ),
    )
    .for('update');
  if (account && account.externalId === null) return account;
  return undefined;
}
