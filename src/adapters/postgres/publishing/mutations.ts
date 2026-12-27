import { imagePermissionError } from './tokens.js';
import { lookupImages, bindSnapshots } from './images.js';
import { and, eq, sql } from 'drizzle-orm';
import {
  publications,
  revisions,
} from '../../../modules/publishing/publishing.schema.js';
import { missing } from '../../../modules/identity/application/access.js';
import {
  fail,
  storedSnapshot,
  parseCommand,
  type Payload,
  type PublishingCommand,
} from '../../../modules/publishing/publishing.contracts.js';
import {
  timing,
  approvalFor,
  withExpiryWarning,
  authorize,
  allowSend,
  type Snapshot,
} from '../../../modules/publishing/domain/plan.js';
import {
  applyLiveCost,
  inspect,
} from '../../../modules/publishing/domain/gateway.js';
import {
  destination,
  event,
  hash,
  need,
  matches,
  type Session,
  type Scope,
} from './session.js';
import {
  history,
  locked,
  record,
  scope,
  transition,
  wake,
  invalidateChanges,
  type Delivery,
} from './delivery.js';
import { reserve, settle } from './usage.js';
import { providerCost } from '../../../modules/publishing/domain/x-cost.js';
import { checkHistory, requestApproval, type Intent } from './send.js';
import { checkVersion, policy } from './accounts.js';
import { publishedView } from './posts.js';

const cancellable = ['scheduled', 'queued', 'retry_scheduled'];
function stateError(p: Delivery, code: string): never {
  fail(p.status === 'publishing' ? 'publication_in_progress' : code, 409, {
    status: p.status,
  });
}
async function target(s: Session, b: Scope, id: string) {
  const p = await locked(s.tx, id, b.environment, 'editorial');
  if (!p || p.brandId !== b.brandId || p.workspaceId !== b.workspaceId)
    missing();
  destination(s, b, p.accountId);
  need(s, b, 'publications:read', p.accountId);
  return p;
}
type ChangeCommand = PublishingCommand<
  'cancel_publication' | 'retry_publication' | 'update_scheduled_publication'
>;
type SingleCommand = ChangeCommand | PublishingCommand<'resolve_publication'>;
function actionFor(c: ChangeCommand) {
  switch (c.op) {
    case 'update_scheduled_publication':
      return 'reschedule';
    case 'retry_publication':
      return 'retry';
    default:
      return 'cancel';
  }
}
function risk(
  s: Session,
  b: Scope,
  p: Delivery,
  body: PublishingCommand<'retry_publication'>['body'],
) {
  if (s.channel !== 'rest') fail('administrative_rest_required', 403);
  need(s, b, 'keys:manage');
  need(s, b, 'publish', p.accountId);
  if (body.acknowledgeDuplicateRisk !== true || !body.reason)
    fail('duplicate_risk_not_acknowledged', 409, { duplicateRisk: true });
}
async function build(
  s: Session,
  b: Scope,
  c: ChangeCommand,
  p: Delivery,
): Promise<Intent> {
  const action = actionFor(c);
  const a = destination(s, b, p.accountId);
  need(s, b, action, a.id);
  if (action === 'retry') need(s, b, 'publish', a.id);
  if (!a.active && action !== 'cancel') fail('account_not_active', 409);
  const agent = s.data.actor.agentId;
  const uncertain = c.op === 'retry_publication' && p.status === 'unknown';
  if (uncertain) {
    risk(s, b, p, c.body);
    const hold = await s.tx.execute(
      sql`select id from restore_sessions where environment=${b.environment} and released_at is null`,
    );
    if (hold.rowCount) fail('restore_in_progress', 409);
  } else if (!agent) fail('agent_required', 403);
  const rule = agent
    ? await policy(s, b, agent)
    : { policy: { default: 'direct' as const }, version: 0 };
  const authority = authorize(
    {
      ...rule,
      grants: (permission, id) =>
        permission === 'retry'
          ? [...matches(s, b, 'publish', id), ...matches(s, b, 'retry', id)]
          : matches(s, b, permission, id),
    },
    action,
    a.id,
  );
  const old = storedSnapshot.parse(p.snapshot);
  if (
    old.erased === true ||
    old.contentArchived === true ||
    p.errorCode === 'evidence_erased'
  )
    fail('publication_not_retryable', 409);
  const snapshot: Snapshot = {
    ...old,
    ...authority,
    action,
    accountVersion: a.version,
  };
  await prepare(s, c, p, snapshot);
  snapshot.warnings = withExpiryWarning(
    snapshot.warnings,
    a,
    snapshot.scheduledAt,
  );
  // Cancelar no envía la variante. Sin agente, decide la persona que administra el espacio.
  const variantOf =
    agent && action !== 'cancel' ? snapshot.imageSource : undefined;
  Object.assign(snapshot, approvalFor(authority.autonomy, variantOf));
  await checkImagePermission(s, b, snapshot);
  allowSend([snapshot]);
  const intent: Intent = {
    postId: p.postId,
    postVersion: p.postVersion,
    operation: c.op,
    plan: { targets: [{ accountId: a.id }] },
    targets: [snapshot],
    mutation: { id: p.id, version: p.version, body: c.body },
  };
  if (action === 'retry') {
    await checkHistory(s, intent);
    if (snapshot.image) {
      const images = await lookupImages(s, b, snapshot.content.media);
      const stored = images.get(snapshot.image.mediaId);
      // La revisión pudo fijar la imagen o su copia reducida.
      if (
        ![stored?.sha256, stored?.reduced?.sha256].includes(
          snapshot.image.sha256,
        )
      )
        fail('media_not_found');
    }
  }
  return intent;
}
async function checkImagePermission(s: Session, b: Scope, t: Snapshot) {
  if (t.action === 'cancel' || !t.image || b.environment !== 'live') return;
  const code = await imagePermissionError(s.tx, b, t.accountId);
  if (code) fail(code);
}
async function prepare(s: Session, c: ChangeCommand, p: Delivery, t: Snapshot) {
  if (c.op === 'cancel_publication') {
    if (!cancellable.includes(p.status))
      stateError(p, 'publication_not_cancellable');
    return;
  }
  if (c.op === 'retry_publication') {
    if (!['failed', 'unknown', 'missed'].includes(p.status))
      stateError(p, 'publication_not_retryable');
    if (
      p.status !== 'unknown' &&
      (c.body.reason || c.body.acknowledgeDuplicateRisk)
    )
      fail('invalid_request');
    Object.assign(t, {
      scheduledAt: null,
      scheduledAtOriginal: null,
      timeZone: null,
    });
    return;
  }
  return reschedule(s, c, p, t);
}
async function reschedule(
  s: Session,
  c: PublishingCommand<'update_scheduled_publication'>,
  p: Delivery,
  t: Snapshot,
) {
  if (
    !['scheduled', 'queued'].includes(p.status) ||
    p.generation !== 1 ||
    (await history(s.tx, p)).length
  )
    stateError(p, 'publication_not_editable');
  checkVersion(c, p.version);
  const scheduledAt = c.body.scheduledAt;
  const timeZone = c.body.timeZone ?? t.timeZone ?? undefined;
  Object.assign(t, timing({ scheduledAt, timeZone }, { targets: [] }, s.now));
  if (c.body.content) {
    if (p.status !== 'scheduled') fail('publication_not_editable', 409);
    await replaceContent(s, p, t, c.body.content);
  }
  checkPrice(c.body, t);
}
async function replaceContent(
  s: Session,
  p: Delivery,
  t: Snapshot,
  content: Partial<Snapshot['content']>,
) {
  t.content = { ...t.content, ...content };
  t.contentSource = {
    text: content.text !== undefined ? 'request' : t.contentSource.text,
    media: content.media !== undefined ? 'request' : t.contentSource.media,
  };
  const ref = t.content.media[0];
  const image = ref
    ? (await lookupImages(s, p, [ref])).get(ref.mediaId)
    : undefined;
  Object.assign(t, inspect(t.network, t.content.text, image));
  if (p.environment === 'live') applyLiveCost(t);
}
export async function verifyMutation(s: Session, b: Scope, intent: Intent) {
  const m = intent.mutation!;
  const p = await target(s, b, m.id);
  const c = parseCommand({
    op: intent.operation,
    body: m.body,
    expectedVersion: m.version,
    params: { publicationId: m.id },
  });
  if (
    c.op !== 'cancel_publication' &&
    c.op !== 'retry_publication' &&
    c.op !== 'update_scheduled_publication'
  )
    fail('invalid_intent', 409);
  const checked = await build(s, b, c, p);
  if (!checked.targets[0]!.requiresApproval || hash(intent) !== hash(checked))
    fail('policy_changed', 409);
}
function costChanged(before: Snapshot, after: Snapshot) {
  return (
    before.costClass !== after.costClass ||
    before.priceVersion !== after.priceVersion ||
    providerCost(before) !== providerCost(after)
  );
}
async function revise(s: Session, p: Delivery, t: Snapshot) {
  const scheduledAt = new Date(t.scheduledAt!);
  const updated = await transition(s.tx, p, s.now, {
    status: 'scheduled',
    scheduledAt,
    nextAttemptAt: null,
    errorCode: null,
    snapshot: t,
    hash: hash(t),
    contentVersion: p.contentVersion + 1,
  });
  await bindSnapshots(s, p, { publicationId: p.id }, [t]);
  await s.tx.insert(revisions).values({
    ...scope(p),
    version: updated.contentVersion,
    snapshot: t,
    hash: updated.hash,
  });
  if (p.network === 'x' && costChanged(storedSnapshot.parse(p.snapshot), t)) {
    await settle(s.tx, p, 'cancelled', false);
    await reserve(s.tx, updated, s.now);
  }
  await wake(s.tx, updated, scheduledAt);
  return updated;
}
async function retry(s: Session, p: Delivery) {
  const updated = await transition(s.tx, p, s.now, {
    status: 'queued',
    generation: p.generation + 1,
    duplicateRiskAcknowledged: p.status === 'unknown',
    errorCode: null,
    nextAttemptAt: null,
    scheduledAt: null,
    executionPhase: null,
    late: false,
    lateBySeconds: 0,
  });
  await reserve(s.tx, updated, s.now);
  await wake(s.tx, updated, s.now);
  return updated;
}
async function cancel(s: Session, p: Delivery) {
  const row = await transition(s.tx, p, s.now, {
    status: 'cancelled',
    cancelReason: 'user_requested',
    nextAttemptAt: null,
  });
  await settle(
    s.tx,
    p,
    'cancelled',
    (await history(s.tx, p)).some((a) => !!a.dispatchStartedAt),
  );
  return row;
}
export async function applyMutation(
  s: Session,
  b: Scope,
  intent: Intent,
  approvalId?: string,
) {
  const m = intent.mutation!;
  const p = await target(s, b, m.id);
  if (p.version !== m.version) fail('publication_changed', 409);
  const row =
    intent.operation === 'cancel_publication'
      ? await cancel(s, p)
      : intent.operation === 'retry_publication'
        ? await retry(s, p)
        : await revise(s, p, intent.targets[0]!);
  await invalidateChanges(s.tx, p.id, approvalId);
  await record(
    s.tx,
    row,
    row.status,
    { operation: intent.operation, approvalId, reason: m.body.reason },
    undefined,
    s,
  );
  await event(s, b, intent.operation, p.id);
  return publishedView(row);
}
async function resolve(
  s: Session,
  b: Scope,
  c: PublishingCommand<'resolve_publication'>,
  p: Delivery,
) {
  if (s.channel !== 'rest') fail('administrative_rest_required', 403);
  need(s, b, 'keys:manage');
  need(s, b, 'publish', p.accountId);
  if (p.status !== 'unknown') stateError(p, 'publication_not_unknown');
  const { published, externalId, externalUrl } = resolutionEvidence(c.body);
  const status = published ? 'published' : 'failed';
  const row = await transition(s.tx, p, s.now, {
    status,
    externalId,
    externalUrl,
    errorCode: published ? null : 'resolved_not_published',
  });
  await settle(s.tx, row, status, true);
  await record(
    s.tx,
    row,
    'resolved',
    { ...c.body, by: 'manual' },
    (await history(s.tx, p)).at(-1),
    s,
  );
  await event(s, b, 'publication.resolved', p.id);
  return publishedView(row);
}
async function single(
  s: Session,
  b: Scope,
  c: SingleCommand,
  p: Delivery,
): Promise<Payload> {
  if (c.op === 'resolve_publication') return resolve(s, b, c, p);
  const intent = await build(s, b, c, p);
  if (!intent.targets[0]!.requiresApproval) return applyMutation(s, b, intent);
  if (!c.idempotencyKey) fail('idempotency_key_required', 400);
  return {
    ...(await requestApproval(s, b, intent)),
    publicationId: p.id,
    previousRemainsActive: c.op !== 'retry_publication',
  };
}
export async function mutate(
  s: Session,
  b: Scope,
  c: SingleCommand | PublishingCommand<'cancel_post'>,
) {
  if (c.op !== 'cancel_post')
    return single(s, b, c, await target(s, b, c.params.publicationId!));
  const postId = c.params.postId!;
  const rows = await s.tx
    .select()
    .from(publications)
    .where(
      and(
        eq(publications.postId, postId),
        eq(publications.brandId, b.brandId),
        eq(publications.environment, s.data.actor.environment),
      ),
    )
    .orderBy(publications.id)
    .for('update');
  if (!rows.length) missing();
  const results = [];
  for (const p of rows) {
    need(s, b, 'publications:read', p.accountId);
    need(s, b, 'accounts:read', p.accountId);
    need(s, b, 'cancel', p.accountId);
    const result = cancellable.includes(p.status)
      ? await single(s, b, { ...c, op: 'cancel_publication' }, p)
      : { status: 'not_cancellable', currentStatus: p.status };
    results.push({ publicationId: p.id, ...result });
  }
  return { postId, results };
}

function resolutionEvidence({
  outcome,
  externalId,
  externalUrl,
  evidence,
}: PublishingCommand<'resolve_publication'>['body']) {
  const published = outcome === 'published';
  if (!evidence && !(published && (externalId || externalUrl)))
    fail('evidence_required');
  if (!published && (externalId || externalUrl)) fail('invalid_request');
  return { published, externalId, externalUrl };
}

function checkPrice(
  body: PublishingCommand<'update_scheduled_publication'>['body'],
  t: Snapshot,
) {
  if (
    body.expectedXTotalMicros !== undefined &&
    body.expectedXTotalMicros !== (t.xChargeMicros ?? 0)
  )
    fail('price_changed', 409);
}
