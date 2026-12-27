import { createHash } from 'node:crypto';
import { transferRequest } from './transfer.js';
import { feed } from './events.js';
import { webhookTransport } from '../../webhook-transport.js';
import { webhooks } from './webhooks.js';
import {
  copyImage,
  copyScopes,
  getImage,
  imageInfo,
  imageScope,
  privateImage,
  variantSource,
  type ImageOrigin,
  finishImage,
  listImages,
  reserveImage,
  updateImage,
} from './images.js';
import { ImageSlots } from '../../image-slots.js';
import {
  decodeImage,
  prepareImage,
  prepareVariant,
  type PreparedImage,
} from '../../prepare-image.js';
import { imageSource } from '../../image-source.js';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  type Authority,
  can,
  KeyMaterial,
  missing,
  denied,
} from '../../../modules/identity/application/access.js';
import {
  approvals,
  publications,
  posts,
} from '../../../modules/publishing/publishing.schema.js';
import { catalog } from '../../../modules/publishing/domain/gateway.js';
import {
  Publishing,
  endpoints,
  results,
  submissionResult,
  idempotencyKeyFormat,
  fail,
  type Endpoint,
  type PublishingCommand,
  type PublishingInput,
  type RequestContext,
  type PublishingRequest,
  parseCommand,
} from '../../../modules/publishing/publishing.contracts.js';
import type { DatabaseService } from '../database.service.js';
import {
  clock,
  authenticate,
  authority,
  type Tx,
} from '../access/directory.js';
import {
  need,
  hash,
  lockAuthority,
  lookupReceipt,
  once,
  session,
  scopeFor,
  type Session,
  type Scope,
} from './session.js';
import { account, autonomyPolicy } from './accounts.js';
import {
  deliveries,
  listPosts,
  edit,
  visibleBrands,
  setPostRetention,
} from './posts.js';
import { review, listReviews, lockWorkspace, invalidate } from './approvals.js';
import { connectLink, connectionStatus, disconnect } from './connect.js';
import type { SocialClients } from '../../social-sdk/client.js';
import { mutate } from './mutations.js';
import { apiLimit } from './limits.js';
import { submit } from './send.js';

function checkCommand(c: PublishingRequest) {
  if (Object.values(c.params).some((v) => !z.uuid().safeParse(v).success))
    missing();
  validateHeaders(c, endpoints[c.op]);
  return parseCommand(c);
}
async function resolve(s: Session, c: PublishingCommand) {
  const p = c.params;
  if (p.postId || p.approvalId || p.publicationId) return recordScope(s, p);
  if (p.accountId)
    return scopeFor(
      s,
      s.accounts.find((a) => a.id === p.accountId)?.brandId ?? missing(),
    );
  return scopeFor(
    s,
    p.brandId ?? (('brandId' in c.body && c.body.brandId) || missing()),
  );
}
function scoped(s: Session, b: Scope, c: PublishingCommand) {
  switch (c.op) {
    case 'cancel_publication':
    case 'cancel_post':
    case 'update_scheduled_publication':
    case 'retry_publication':
    case 'resolve_publication':
      return mutate(s, b, c);
    case 'set_default':
    case 'get_account':
    case 'create_test_account':
      return account(s, b, c);
    case 'get_autonomy':
      return autonomyPolicy(s, b, c);
    case 'get_post':
    case 'create_post':
      return edit(s, b, c);
    case 'get_approval':
    case 'review_approval':
    case 'withdraw_approval':
      return review(s, b, c);
    case 'validate_post':
    case 'publish_post':
    case 'schedule_post':
    case 'publish':
    case 'validate_direct':
      return submit(s, b, c);
    default:
      return missing();
  }
}
async function dispatch(s: Session, b: Scope, c: PublishingCommand) {
  // La retención rechaza cambios con aprobaciones pendientes. Las ediciones las invalidan.
  if (c.op === 'set_post_retention') return setPostRetention(s, b, c);
  if (
    c.op !== 'set_autonomy' &&
    c.op !== 'update_post' &&
    c.op !== 'delete_post'
  )
    return scoped(s, b, c);
  const result =
    c.op === 'set_autonomy'
      ? await autonomyPolicy(s, b, c)
      : await edit(s, b, c);
  await invalidate(s, b, c);
  return result;
}
async function executeRoute(
  s: Session,
  c: PublishingCommand,
  status: number,
  clients: SocialClients,
) {
  switch (c.op) {
    case 'propose_transfer':
    case 'get_transfer':
    case 'accept_transfer':
    case 'abort_transfer':
    case 'brand_history':
      return transferRequest(s, c);
    case 'list_events':
    case 'get_event':
      return feed(s, c);
    case 'create_webhook':
    case 'list_webhooks':
    case 'get_webhook':
    case 'update_webhook':
    case 'delete_webhook':
    case 'rotate_webhook':
    case 'list_deliveries':
    case 'replay_event':
      return webhooks(s, c);
    case 'get_media':
      return getImage(s, c.params.mediaId!);
    case 'list_media':
      return listImages(s, c);
    case 'update_media':
      return updateImage(s, c);
  }
  if ('brandId' in c.body && c.body.brandId) scopeFor(s, c.body.brandId);
  switch (c.op) {
    case 'create_connect_link':
      return connectLink(s, c, clients);
    case 'get_connect_session':
      return connectionStatus(s, c.params.sessionId!);
    case 'disconnect_account':
      return disconnect(s, c.params.accountId!);
    case 'list_posts':
      return listPosts(s, c);
    case 'list_publications':
    case 'get_publication':
      return deliveries(s, c);
    case 'list_approvals':
      return listReviews(s, c);
    default: {
      const b = await resolve(s, c);
      return once(s, b, c, status, () => dispatch(s, b, c));
    }
  }
}
async function lockIntent(
  tx: Tx,
  workspaceId: string,
  environment: Scope['environment'],
  key?: string,
  otherId = workspaceId,
) {
  if (key) {
    const r = await tx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtextextended(${hash([workspaceId, environment, key])},3)) as locked`,
    );
    if (!r.rows[0]?.locked) fail('idempotency_request_in_progress', 409);
  }
  // En orden de ID, como las transferencias, para que dos operaciones cruzadas no se bloqueen.
  for (const id of [...new Set([workspaceId, otherId])].sort())
    await lockWorkspace(tx, id);
}
export class PostgresPublishing extends Publishing {
  private readonly keys: KeyMaterial;
  // Cada carga retiene varias copias del archivo. La cola es corta porque Fastify corta a los 30 s
  // una petición cuyo cuerpo sigue sin leer.
  private readonly uploads = new ImageSlots(3, 8);
  // Cupo aparte: un origen lento no debe retener las cargas directas.
  private readonly imports = new ImageSlots(2, 4);
  constructor(
    private readonly database: DatabaseService,
    private readonly secret: string,
    private clients: SocialClients,
  ) {
    super();
    this.keys = new KeyMaterial(secret);
  }
  private async access(tx: Tx, ctx: RequestContext) {
    return authority(
      tx,
      await authenticate(tx, this.keys, ctx.key),
      ctx.workspaceId,
    );
  }
  private async openSession(tx: Tx, view: Authority, ctx: RequestContext) {
    const s = await session(
      tx,
      view,
      await clock(tx),
      ctx.channel,
      ctx.origin,
      this.secret,
    );
    s.client = ctx.client;
    return s;
  }
  private async upload(
    ctx: RequestContext,
    cmd: PublishingRequest,
    initial: Authority,
  ) {
    const c = checkCommand(cmd);
    if (c.op !== 'upload_image') missing();
    const { brandId, mimeType, altText } = c.body;
    const { input, sha256 } = decodeImage(c.body, ctx.channel === 'mcp');
    const intent = { ...c, body: { brandId, mimeType, altText, sha256 } };
    return this.saveImage(ctx, initial, c, intent, () =>
      prepareImage(input, c.body),
    );
  }
  private async importImage(
    ctx: RequestContext,
    cmd: PublishingRequest,
    initial: Authority,
  ) {
    const c = checkCommand(cmd);
    if (c.op !== 'import_image') missing();
    const { brandId, altText, sourceUrl } = c.body;
    if (!URL.canParse(sourceUrl)) fail('media_url_not_allowed');
    const url = new URL(sourceUrl);
    url.hash = '';
    const sourceSha256 = createHash('sha256').update(url.href).digest('hex');
    const intent = { ...c, body: { brandId, altText, sourceSha256 } };
    return this.saveImage(
      ctx,
      initial,
      c,
      intent,
      async () => {
        const input = await imageSource.download(url.href);
        return this.uploads.run(() => prepareImage(input, { altText }));
      },
      { sourceHost: url.hostname, sourceSha256 },
    );
  }
  private async variant(
    ctx: RequestContext,
    cmd: PublishingRequest,
    initial: Authority,
  ) {
    const c = checkCommand(cmd);
    if (c.op !== 'prepare_image_variant') missing();
    const sourceMediaId = c.params.mediaId!;
    let input: { payload: Buffer; altText?: string } | undefined;
    return this.saveImage(
      ctx,
      initial,
      c,
      c,
      () => prepareVariant(input!.payload, c.body, input!.altText),
      { sourceMediaId, transform: c.body },
      async (s, b) => {
        const row = await variantSource(s, b, sourceMediaId);
        if (input) return;
        const payload =
          (await privateImage(s.tx, b, imageInfo(row))) ?? missing();
        input = { payload, altText: row.altText ?? undefined };
      },
    );
  }
  // Comprueba el permiso y el recibo antes de preparar la imagen, y otra vez al guardarla.
  private async saveImage(
    ctx: RequestContext,
    initial: Authority,
    c: PublishingCommand<
      'upload_image' | 'import_image' | 'prepare_image_variant'
    >,
    intent: PublishingRequest,
    prepare: () => Promise<PreparedImage>,
    source?: ImageOrigin,
    // Se ejecuta en las dos transacciones: antes de preparar la imagen y al guardarla.
    check?: (s: Session, b: Scope) => Promise<void>,
  ) {
    const endpoint = endpoints[c.op];
    const { status } = endpoint;
    const withAccess = <T>(fn: (s: Session, b: Scope) => Promise<T>) =>
      this.database.db.transaction(async (tx) => {
        const view = await authorizeRequest(tx, initial, c, endpoint, () =>
          this.access(tx, ctx),
        );
        const s = await this.openSession(tx, view, ctx);
        const b =
          c.op === 'prepare_image_variant'
            ? await imageScope(s, c.params.mediaId!)
            : scopeFor(s, c.body.brandId);
        need(s, b, 'posts:write');
        return fn(s, b);
      });
    const replay = await withAccess(async (s, b) => {
      const receipt = await lookupReceipt(s, b, intent);
      if (!receipt?.response) await check?.(s, b);
      return receipt?.response;
    });
    if (replay) return { status, data: results[c.op].parse(replay) };
    const prepared = await prepare();
    return withAccess(async (s, b) => {
      const data = await once(s, b, intent, status, async () => {
        await check?.(s, b);
        const row = await reserveImage(s, b, prepared, source);
        return finishImage(s, b, row.id, prepared);
      });
      return {
        status,
        data: results[c.op].parse(JSON.parse(JSON.stringify(data))),
      };
    });
  }
  // Única escritura que toca dos espacios. El selector de la petición, si existe, es el de destino.
  private async copyMedia(ctx: RequestContext, cmd: PublishingRequest) {
    const c = checkCommand(cmd);
    if (c.op !== 'copy_media') missing();
    const status = endpoints.copy_media.status;
    return this.database.db.transaction(async (tx) => {
      const open = async () => {
        const view = await this.access(tx, { ...ctx, workspaceId: undefined });
        const s = await this.openSession(tx, view, ctx);
        return { s, ...(await copyScopes(s, c)) };
      };
      const { s: first, from, to } = await open();
      if (ctx.workspaceId && ctx.workspaceId !== to.workspaceId) missing();
      await lockIntent(
        tx,
        to.workspaceId,
        to.environment,
        c.idempotencyKey,
        from.workspaceId,
      );
      for (const id of new Set([from.workspaceId, to.workspaceId]))
        await lockAuthority(tx, first.data.actor.apiKeyId, id);
      // Con las marcas, la clave y los permisos fijos, se decide otra vez.
      const { s } = await open();
      const data = await once(s, to, c, status, () =>
        copyImage(s, from, to, c),
      );
      return {
        status,
        data: results.copy_media.parse(JSON.parse(JSON.stringify(data))),
      };
    });
  }
  private async checkWebhookDestination(
    ctx: RequestContext,
    command: PublishingRequest,
    initial: Authority,
  ) {
    const c = checkCommand(command);
    if (c.op !== 'create_webhook') missing();
    await this.database.db.transaction(async (tx) => {
      const endpoint = endpoints.create_webhook;
      const view = await authorizeRequest(tx, initial, c, endpoint, () =>
        this.access(tx, ctx),
      );
      const s = await this.openSession(tx, view, ctx);
      const b = scopeFor(s, c.body.brandId);
      need(s, b, endpoint.scope);
      // Resolver solo altas nuevas. Tras el DNS, once vuelve a comprobar
      // la clave bajo bloqueo en la transacción que crea el receptor.
      await lookupReceipt(s, b, c);
    });
    await webhookTransport.destination(c.body.url);
  }
  async execute(ctx: RequestContext, command: PublishingInput) {
    const initial = await this.database.db.transaction(async (tx) => {
      const view = await this.access(tx, ctx);
      await rate(tx, view, ctx, command);
      return view;
    });
    if (command.op === 'create_webhook')
      await this.checkWebhookDestination(ctx, command, initial);
    if (command.op === 'import_image')
      return this.imports.run(() => this.importImage(ctx, command, initial));
    if (command.op === 'upload_image')
      return this.uploads.run(async () =>
        this.upload(
          ctx,
          'read' in command ? await command.read() : command,
          initial,
        ),
      );
    if (command.op === 'prepare_image_variant')
      return this.uploads.run(() => this.variant(ctx, command, initial));
    if (command.op === 'copy_media') return this.copyMedia(ctx, command);
    const execute = async (tx: Tx) => {
      const endpoint: Endpoint = endpoints[command.op];
      if (!this.clients.networks.length && command.op !== 'list_networks')
        checkPilot(initial, command);
      const c = checkCommand(command);
      const view = await authorizeRequest(tx, initial, c, endpoint, () =>
        this.access(tx, ctx),
      );
      if (command.op === 'list_networks')
        return networks(view, this.clients.networks);
      if (c.op !== 'withdraw_approval' && !can(view, endpoint.scope))
        denied(endpoint.scope);
      const s = await this.openSession(tx, view, ctx);

      const status = endpoint.status ?? 200;
      const data = await executeRoute(s, c, status, this.clients);
      const validated = (
        status === 202 ? submissionResult : results[c.op]
      ).safeParse(JSON.parse(JSON.stringify(data)));
      if (!validated.success) fail('service_unavailable', 503);
      return {
        status: 'previousRemainsActive' in data ? 202 : status,
        data: validated.data,
      };
    };
    if (command.op !== 'list_approvals')
      return this.database.db.transaction(execute);
    const list = () =>
      this.database.db.transaction(execute, {
        isolationLevel: 'repeatable read',
      });
    try {
      return await list();
    } catch (error) {
      if (!serializationConflict(error)) throw error;
      return list();
    }
  }
}

function serializationConflict(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    ('code' in error && error.code === '40001') ||
    serializationConflict(error.cause)
  );
}

function validateHeaders(c: PublishingRequest, endpoint: Endpoint) {
  if (endpoint.idempotent && !c.idempotencyKey)
    fail('idempotency_key_required', 400);
  if (
    c.idempotencyKey !== undefined &&
    !idempotencyKeyFormat.test(c.idempotencyKey)
  )
    fail('idempotency_key_invalid');
  if (
    'brandId' in endpoint.schema.shape &&
    !endpoint.schema.shape.brandId?.isOptional() &&
    !c.body.brandId
  )
    fail('brand_required');
}

async function recordScope(s: Session, p: Record<string, string>) {
  const t = p.postId ? posts : p.publicationId ? publications : approvals;
  const [row] = await s.tx
    .select({ brandId: t.brandId })
    .from(t)
    .where(
      and(
        eq(t.id, (p.postId ?? p.approvalId ?? p.publicationId)!),
        eq(t.environment, s.data.actor.environment),
        inArray(t.brandId, visibleBrands(s)),
      ),
    );
  if (!row) missing();
  return scopeFor(s, row.brandId);
}

function canReplay(c: PublishingCommand, e: Endpoint) {
  return e.method === 'POST' || c.op === 'update_scheduled_publication';
}
async function authorizeRequest(
  tx: Tx,
  view: Authority,
  c: PublishingCommand,
  endpoint: Endpoint,
  load: () => Promise<Authority>,
) {
  const writing = endpoint.method !== 'GET' && !c.op.startsWith('validate');
  if (!writing) {
    c.idempotencyKey = undefined;
    return load();
  }
  if (!canReplay(c, endpoint)) c.idempotencyKey = undefined;
  if (view.workspaces.length > 1) fail('workspace_required');
  const id = view.workspaces[0]?.id ?? missing();
  await lockIntent(tx, id, view.actor.environment, c.idempotencyKey);
  await lockAuthority(tx, view.actor.apiKeyId, id);
  const current = await load();
  if (current.workspaces.length !== 1 || current.workspaces[0]!.id !== id)
    missing();
  return current;
}

async function rate(
  tx: Tx,
  view: Authority,
  ctx: RequestContext,
  command: PublishingInput,
) {
  await apiLimit(
    tx,
    view.actor,
    view.workspaces.length === 1 ? view.workspaces[0]!.id : view.actor.home,
    ['publish', 'publish_post', 'schedule_post', 'retry_publication'].includes(
      command.op,
    ),
    ctx.channel === 'mcp',
  );
}

function networks(view: Authority, live: string[]) {
  if (!can(view, 'accounts:read')) denied('accounts:read');
  return {
    status: 200,
    data: catalog(view.actor.environment === 'test', live),
  };
}

function integration(c: PublishingRequest) {
  return (
    ['webhooks:manage', 'brands:manage'].includes(endpoints[c.op].scope) ||
    ['list_events', 'get_event', 'brand_history'].includes(c.op)
  );
}
function checkPilot(view: Authority, command: PublishingRequest) {
  if (integration(command)) return;
  if (
    view.actor.environment === 'live' &&
    ![
      'create_connect_link',
      'get_connect_session',
      'disconnect_account',
      'get_account',
      'get_media',
      'list_media',
      'update_media',
    ].includes(command.op)
  )
    missing();
}
