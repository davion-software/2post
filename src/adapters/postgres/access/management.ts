import { and, eq, isNull, or, sql, gt, desc, type SQL } from 'drizzle-orm';
import { apiLimit } from '../publishing/limits.js';
import { hash } from '../publishing/session.js';
import { receipts } from '../../../modules/publishing/publishing.schema.js';
import { idempotencyKeyFormat } from '../../../modules/publishing/publishing.contracts.js';
import { pager } from '../../../modules/identity/application/pagination.js';
import type { DatabaseService } from '../database.service.js';
import {
  brands,
  socialAccounts,
} from '../../../modules/workspaces/brands.schema.js';
import { workspaces } from '../../../modules/workspaces/workspaces.schema.js';
import {
  agents,
  apiKeys,
  audit,
  grants,
} from '../../../modules/identity/access.schema.js';
import {
  AccessStore,
  AccessError,
  requireAdmin,
  missing,
  denied,
  invalid,
  validateGrant,
  validateParent,
  type Command,
  type Principal,
  type GrantInput,
  type KeyMaterial,
} from '../../../modules/identity/application/access.js';
import { authenticate, clock, directory, type Tx } from './directory.js';

type KeyInput = Pick<
  typeof apiKeys.$inferInsert,
  | 'name'
  | 'agentId'
  | 'expiresAt'
  | 'workspaceId'
  | 'environment'
  | 'createdByUserId'
  | 'issuedByApiKeyId'
>;
const keySummary = {
  id: apiKeys.id,
  name: apiKeys.name,
  agentId: apiKeys.agentId,
  environment: apiKeys.environment,
  workspaceId: apiKeys.workspaceId,
  lookupPrefix: apiKeys.lookupPrefix,
  lastFour: apiKeys.lastFour,
  expiresAt: apiKeys.expiresAt,
  revokedAt: apiKeys.revokedAt,
};
export async function issue(tx: Tx, materials: KeyMaterial, values: KeyInput) {
  const { fields, secret } = materials.issue(values.environment);
  const [key] = await tx
    .insert(apiKeys)
    .values({ ...values, ...fields })
    .returning(keySummary);
  return { ...key!, secret };
}
async function revokeKey(tx: Tx, actor: Principal, id: string, now: Date) {
  const scope = and(
    eq(apiKeys.workspaceId, actor.home),
    eq(apiKeys.environment, actor.environment),
    isNull(apiKeys.revokedAt),
  );
  const [key] = await tx
    .select()
    .from(apiKeys)
    .where(and(scope, eq(apiKeys.id, id)));
  if (!key) missing();
  if (!key.agentId && (!key.expiresAt || key.expiresAt > now)) {
    const admins = await tx
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(
        and(
          scope,
          isNull(apiKeys.agentId),
          or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, now)),
        ),
      );
    if (admins.length < 2) throw new AccessError(409, 'last_admin_key');
  }
  await tx
    .update(apiKeys)
    .set({ revokedAt: now, updatedAt: now, version: sql`version+1` })
    .where(and(scope, eq(apiKeys.id, id)));
  return { id, workspaceId: actor.home };
}
async function findAgent(tx: Tx, actor: Principal, id: string, local: boolean) {
  const [agent] = await tx
    .select()
    .from(agents)
    .where(
      and(
        eq(agents.id, id),
        eq(agents.environment, actor.environment),
        eq(agents.status, 'active'),
        local ? eq(agents.homeWorkspaceId, actor.home) : undefined,
      ),
    );
  return agent ?? missing();
}
async function createGrant(
  tx: Tx,
  actor: Principal,
  input: GrantInput,
  now: Date,
) {
  validateGrant(input, now);
  let workspaceId = actor.home;
  const environment = actor.environment;
  if (input.parentGrantId) {
    const [parent] = await tx
      .select()
      .from(grants)
      .where(
        and(
          eq(grants.id, input.parentGrantId),
          eq(grants.agencyWorkspaceId, actor.home),
          eq(grants.environment, environment),
          isNull(grants.revokedAt),
          isNull(grants.parentGrantId),
        ),
      )
      .for('update');
    if (!parent) missing();
    validateParent(input, parent, now);
    workspaceId = parent.workspaceId;
  }
  if (input.agentId)
    await findAgent(tx, actor, input.agentId, !!input.parentGrantId);
  if (input.agencyWorkspaceId) {
    const [agency] = await tx
      .select()
      .from(workspaces)
      .where(
        and(
          eq(workspaces.id, input.agencyWorkspaceId),
          eq(workspaces.status, 'active'),
        ),
      );
    if (!agency || agency.id === actor.home) missing();
  }
  await checkResources(tx, workspaceId, environment, input);
  const [grant] = await tx
    .insert(grants)
    .values({
      workspaceId,
      environment,
      createdByCredentialId: actor.apiKeyId,
      agentId: input.agentId,
      agencyWorkspaceId: input.agencyWorkspaceId,
      parentGrantId: input.parentGrantId,
      brandId: input.brandId,
      accountId: input.accountId,
      action: input.action,
      autonomy: input.autonomy,
      expiresAt: input.expiresAt,
    })
    .returning();
  return grant!;
}

async function checkResources(
  tx: Tx,
  workspaceId: string,
  environment: Principal['environment'],
  input: GrantInput,
) {
  if (input.brandId) {
    const [brand] = await tx
      .select()
      .from(brands)
      .where(
        and(
          eq(brands.id, input.brandId),
          eq(brands.workspaceId, workspaceId),
          eq(brands.environment, environment),
          eq(brands.status, 'active'),
        ),
      );
    if (!brand) missing();
    if (input.accountId) {
      const [account] = await tx
        .select()
        .from(socialAccounts)
        .where(
          and(
            eq(socialAccounts.id, input.accountId),
            eq(socialAccounts.brandId, brand.id),
            eq(socialAccounts.environment, environment),
            eq(socialAccounts.workspaceId, workspaceId),
          ),
        );
      if (!account) missing();
    }
  }
}
function managedGrants(actor: Principal) {
  return and(
    eq(grants.environment, actor.environment),
    or(
      eq(grants.workspaceId, actor.home),
      sql`${grants.parentGrantId} in (select id from access_grants where agency_workspace_id=${actor.home} and environment=${actor.environment})`,
    ),
  );
}
function isListing(
  cmd: Command,
): cmd is Extract<Command, { op: 'listAgents' | 'listKeys' | 'listGrants' }> {
  return (
    cmd.op === 'listAgents' || cmd.op === 'listKeys' || cmd.op === 'listGrants'
  );
}
function isEdit(
  cmd: Command,
): cmd is Extract<
  Command,
  { op: 'createAgent' | 'disableAgent' | 'createBrand' | 'renameBrand' }
> {
  return (
    cmd.op === 'createAgent' ||
    cmd.op === 'disableAgent' ||
    cmd.op === 'createBrand' ||
    cmd.op === 'renameBrand'
  );
}
function limitExpiry(actor: Principal, expiresAt: Date | undefined) {
  if (actor.expiresAt && (!expiresAt || expiresAt > actor.expiresAt))
    denied('keys:manage');
}
async function management(
  tx: Tx,
  actor: Principal,
  cmd: Command,
  materials: KeyMaterial,
  now: Date,
) {
  if (isListing(cmd)) return listings(tx, actor, cmd);
  if (isEdit(cmd)) return editResource(tx, actor, cmd, now);
  switch (cmd.op) {
    case 'issueKey':
    case 'revokeKey':
      return editKey(tx, actor, cmd, materials, now);
    case 'grant':
      limitExpiry(actor, cmd.input.expiresAt);
      return createGrant(tx, actor, cmd.input, now);
    case 'revokeGrant': {
      const [g] = await tx
        .update(grants)
        .set({ updatedAt: now, version: sql`version+1`, revokedAt: now })
        .where(
          and(
            managedGrants(actor),
            eq(grants.id, cmd.id),
            isNull(grants.revokedAt),
          ),
        )
        .returning();
      return g ?? missing();
    }
  }
}
async function listings(
  tx: Tx,
  actor: Principal,
  cmd: Extract<Command, { op: 'listKeys' | 'listAgents' | 'listGrants' }>,
) {
  const { home, environment, apiKeyId } = actor;
  const { after, size, close } = pager([cmd.op, apiKeyId, home], cmd.page);
  const options = async (
    table: typeof agents | typeof apiKeys | typeof grants,
    visible?: SQL,
  ) => {
    const order = [desc(table.createdAt), desc(table.id)];
    if (!after) return { where: visible, order };
    const [anchor] = await tx
      .select({ id: table.id })
      .from(table)
      .where(and(visible, eq(table.id, after)));
    if (!anchor) throw new AccessError(400, 'invalid_cursor');
    const position = sql`(select created_at,id from ${table} where id=${after})`;
    return {
      where: and(visible, sql`(${table.createdAt},${table.id})<${position}`),
      order,
    };
  };
  switch (cmd.op) {
    case 'listAgents': {
      const { where, order } = await options(
        agents,
        and(
          eq(agents.homeWorkspaceId, home),
          eq(agents.environment, environment),
        ),
      );
      return close(
        await tx
          .select()
          .from(agents)
          .where(where)
          .orderBy(...order)
          .limit(size),
      );
    }
    case 'listKeys': {
      const { where, order } = await options(
        apiKeys,
        and(
          eq(apiKeys.workspaceId, home),
          eq(apiKeys.environment, environment),
        ),
      );
      return close(
        await tx
          .select(keySummary)
          .from(apiKeys)
          .where(where)
          .orderBy(...order)
          .limit(size),
      );
    }
    case 'listGrants': {
      const { where, order } = await options(
        grants,
        or(
          managedGrants(actor),
          and(
            eq(grants.agencyWorkspaceId, home),
            eq(grants.environment, environment),
          ),
        ),
      );
      return close(
        await tx
          .select()
          .from(grants)
          .where(where)
          .orderBy(...order)
          .limit(size),
      );
    }
  }
}
async function editResource(
  tx: Tx,
  actor: Principal,
  cmd: Extract<
    Command,
    { op: 'createAgent' | 'disableAgent' | 'createBrand' | 'renameBrand' }
  >,
  now: Date,
) {
  const workspaceId = actor.home,
    environment = actor.environment;
  const update = { updatedAt: now, version: sql`version+1` };
  switch (cmd.op) {
    case 'createAgent':
      return (
        await tx
          .insert(agents)
          .values({ homeWorkspaceId: workspaceId, environment, name: cmd.name })
          .returning()
      )[0]!;
    case 'disableAgent': {
      const [agent] = await tx
        .update(agents)
        .set({ ...update, status: 'disabled' })
        .where(
          and(
            eq(agents.id, cmd.id),
            eq(agents.homeWorkspaceId, workspaceId),
            eq(agents.environment, environment),
            eq(agents.status, 'active'),
          ),
        )
        .returning();
      return agent ?? missing();
    }
    case 'createBrand':
      return (
        await tx
          .insert(brands)
          .values({ workspaceId, environment, name: cmd.name })
          .returning()
      )[0]!;
    case 'renameBrand': {
      const where = and(
        eq(brands.id, cmd.id),
        eq(brands.workspaceId, workspaceId),
        eq(brands.environment, environment),
        eq(brands.status, 'active'),
      );
      const [brand] = await tx
        .update(brands)
        .set({ ...update, name: cmd.name })
        .where(and(where, eq(brands.version, cmd.version)))
        .returning();
      if (brand) return brand;
      if (!(await tx.select().from(brands).where(where)).length) missing();
      throw new AccessError(412, 'precondition_failed');
    }
  }
}
async function editKey(
  tx: Tx,
  actor: Principal,
  cmd: Extract<Command, { op: 'issueKey' | 'revokeKey' }>,
  materials: KeyMaterial,
  now: Date,
) {
  const { home: workspaceId, environment } = actor;
  switch (cmd.op) {
    case 'issueKey':
      if (cmd.expiresAt && cmd.expiresAt <= now) invalid();
      limitExpiry(actor, cmd.expiresAt);
      if (cmd.agentId) await findAgent(tx, actor, cmd.agentId, true);
      return issue(tx, materials, {
        workspaceId,
        environment,
        agentId: cmd.agentId,
        name: cmd.name,
        expiresAt: cmd.expiresAt,
        createdByUserId: actor.owner,
        issuedByApiKeyId: actor.apiKeyId,
      });
    case 'revokeKey':
      return revokeKey(tx, actor, cmd.id, now);
  }
}
// Comparte el espacio de claves con las operaciones editoriales. El bloqueo del espacio en
// authenticate ordena dos peticiones simultáneas: la segunda encuentra el recibo de la primera.
async function findReceipt(
  tx: Tx,
  actor: Principal,
  cmd: Command,
  now: Date,
  intent?: string,
) {
  // Emitir una clave devuelve un secreto, que nunca se guarda para repetirlo.
  if (!intent || !['createBrand', 'createAgent', 'grant'].includes(cmd.op))
    return;
  if (!idempotencyKeyFormat.test(intent))
    throw new AccessError(422, 'idempotency_key_invalid');
  const scope = { workspaceId: actor.home, environment: actor.environment };
  const digest = hash(intent);
  const fingerprint = hash([actor.apiKeyId, scope, cmd, 'v1']);
  const where = and(
    eq(receipts.workspaceId, scope.workspaceId),
    eq(receipts.environment, scope.environment),
    eq(receipts.digest, digest),
  );
  const [previous] = await tx.select().from(receipts).where(where);
  if (previous && previous.expiresAt > now) {
    if (previous.fingerprint !== fingerprint)
      throw new AccessError(422, 'idempotency_key_reused');
    return { response: previous.response, save: async () => {} };
  }
  if (previous) await tx.delete(receipts).where(where);
  return {
    response: undefined,
    save: async (response: object) => {
      await tx.insert(receipts).values({
        ...scope,
        digest,
        fingerprint,
        operation: cmd.op,
        response: JSON.parse(JSON.stringify(response)),
        httpStatus: 201,
        permissions: [],
        expiresAt: new Date(+now + 7 * 86400000),
      });
    },
  };
}
export class PostgresAccess extends AccessStore {
  constructor(
    private readonly database: DatabaseService,
    private readonly materials: KeyMaterial,
  ) {
    super();
  }
  private async countRequest(tx: Tx, key: string) {
    const actor = await authenticate(tx, this.materials, key);
    await apiLimit(tx, actor, actor.home, false);
    return actor;
  }
  load(key: string) {
    return this.database.db.transaction(async (tx) =>
      directory(tx, await this.countRequest(tx, key)),
    );
  }
  async manage(
    key: string,
    selector: string | undefined,
    cmd: Command,
    intent?: string,
  ) {
    await this.database.db.transaction((tx) => this.countRequest(tx, key));
    return this.database.db.transaction(async (tx) => {
      const actor = await authenticate(tx, this.materials, key, true);
      requireAdmin(actor, selector, cmd);
      const now = await clock(tx);
      const receipt = await findReceipt(tx, actor, cmd, now, intent);
      if (receipt?.response) return receipt.response;
      const result = await management(tx, actor, cmd, this.materials, now);
      if ('id' in result)
        await tx.insert(audit).values({
          workspaceId:
            'workspaceId' in result ? result.workspaceId : actor.home,
          environment: actor.environment,
          channel: 'rest',
          apiKeyId: actor.apiKeyId,
          action: cmd.op,
          resourceId: result.id,
        });
      if (receipt) await receipt.save(result);
      return result;
    });
  }
}
