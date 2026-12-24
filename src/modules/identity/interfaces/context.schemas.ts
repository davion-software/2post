import { z } from 'zod';
import { actions, autonomy } from '../application/access.js';

const id = z.uuid();
const environment = z.enum(['test', 'live']);
const expires = z.iso.datetime().nullable();
const permission = z.strictObject({
  id,
  workspaceId: id,
  action: z.string(),
  brandId: id.nullable(),
  accountId: id.nullable(),
  autonomy: z.enum(autonomy),
  expiresAt: expires,
});
const count = z.number().int().nonnegative();
const capacity = z.strictObject({
  accounts: count,
  publications: count,
  storageBytes: count,
});
const billing = z.strictObject({
  subscriptionId: id,
  catalog: z.literal('1.0'),
  plan: z.enum(['Sandbox', 'Builder', 'Pro']),
  status: z.enum(['active', 'expired']),
  cycleStart: z.iso.datetime(),
  cycleEnd: z.iso.datetime(),
  nextRenewalAt: z.iso.datetime().nullable(),
  contracted: z
    .strictObject({
      ...capacity.shape,
      basePerCycle: capacity,
      unallocated: capacity,
      accountBlocks: count,
      publicationBlocks: count,
      storageBlocks: count,
    })
    .optional(),
  accounts: z.strictObject({
    limit: count,
    active: count,
    available: count,
    overLimit: count,
  }),
  publications: z.strictObject({
    limit: count,
    used: count,
    reserved: count,
    available: count,
  }),
  storage: z.strictObject({
    limitBytes: count,
    occupiedBytes: count,
    reservedBytes: count,
    availableBytes: count,
    overLimitBytes: count,
  }),
  x: z.strictObject({
    enabled: z.boolean(),
    bonusMicros: count,
    reservedBonusMicros: count,
    purchasedMicros: count,
    reservedPurchasedMicros: count,
    publications: z.strictObject({
      limit: count,
      used: count,
      reserved: count,
      available: count,
    }),
  }),
});
const workspace = z.strictObject({
  id,
  name: z.string(),
  permissions: z.array(permission),
  billing: billing.optional(),
});
export const contextSchema = z.strictObject({
  apiKeyId: id,
  agentId: id.nullable(),
  environment,
  expiresAt: expires,
  workspaces: z.array(workspace),
});
export const brandSchema = z.strictObject({
  id,
  workspaceId: id,
  environment,
  name: z.string(),
  version: z.number().int(),
});
const account = brandSchema.omit({ version: true }).extend({
  network: z.enum(['x', 'linkedin', 'bluesky']),
  accountType: z.enum(['personal', 'organization']),
  brandId: id,
  status: z.enum(['active', 'reconnect_required', 'disconnected']),
  externalId: z.string().optional(),
  isDefault: z.boolean(),
  // Fecha prevista en que habrá que reconectar la cuenta, si se conoce.
  accessExpiresAt: z.iso.datetime().optional(),
});
const list = <T extends z.ZodType>(item: T) =>
  z.strictObject({ data: z.array(item), nextCursor: z.string().nullable() });
export const workspacesSchema = list(workspace);
export const brandsSchema = list(brandSchema);
export const accountsSchema = list(account);
export const pageSchema = z.strictObject({
  limit: z.int().min(1).max(100).optional(),
  cursor: z.string().max(512).optional(),
});
export const accountFilters = pageSchema.extend({
  brandId: id.optional(),
  network: account.shape.network.optional(),
  status: account.shape.status.optional(),
  accountType: account.shape.accountType.optional(),
});
export const contextErrorSchema = z.strictObject({
  error: z.strictObject({
    type: z.enum([
      'invalid_request',
      'authentication',
      'permission',
      'not_found',
      'conflict',
      'rate_limited',
      'internal',
    ]),
    code: z.string(),
    requestId: z.string(),
    message: z.string(),
    retryable: z.boolean(),
    scope: z.string().optional(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export const named = z.strictObject({
  name: z.string().trim().min(1).max(120),
});
export const issueSchema = named.extend({
  agentId: id.optional(),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
});
export const grantSchema = z.strictObject({
  agentId: id.optional(),
  agencyWorkspaceId: id.optional(),
  parentGrantId: id.optional(),
  brandId: id.optional(),
  accountId: id.optional(),
  allBrands: z.literal(true).optional(),
  action: z.enum(actions),
  autonomy: z.enum(autonomy).default('draft_only'),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
});
