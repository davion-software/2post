import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { AccessError } from './access-error.js';
import { pageOf, type PageInput } from './pagination.js';

export { AccessError };

type Environment = 'test' | 'live';
export const actions = [
  'brands:read',
  'accounts:read',
  'accounts:manage',
  'posts:read',
  'posts:write',
  'media:export',
  'publications:read',
  'publish',
  'schedule',
  'reschedule',
  'cancel',
  'retry',
  'webhooks:manage',
  'approvals:read',
  'approvals:review',
  'billing:read',
] as const;
export const autonomy = ['draft_only', 'approval_required', 'direct'] as const;
export const adminActions = [
  ...actions,
  'keys:manage',
  'brands:manage',
  'autonomy:manage',
];

export function missing(): never {
  throw new AccessError(404, 'not_found');
}
export function denied(scope: string): never {
  throw new AccessError(403, 'insufficient_scope', scope);
}
export function invalid(): never {
  throw new AccessError(422, 'invalid_request');
}
export function unauthorized(): never {
  throw new AccessError(401, 'invalid_api_key');
}

export class KeyMaterial {
  private readonly pepper: Buffer;
  constructor(hex: string) {
    if (!/^[a-f0-9]{64}$/.test(hex)) throw new Error('Invalid API_KEY_PEPPER');
    this.pepper = Buffer.from(hex, 'hex');
  }
  private digest(secret: string) {
    return createHmac('sha256', this.pepper).update(secret).digest();
  }
  issue(environment: Environment) {
    const secret =
      '2p_' + environment + '_' + randomBytes(32).toString('base64url');
    return {
      secret,
      fields: {
        lookupPrefix: secret.slice(0, 20),
        lastFour: secret.slice(-4),
        keyDigest: this.digest(secret).toString('hex'),
        pepperKeyId: 'v1',
      },
    };
  }
  verify(
    secret: string,
    record: {
      keyDigest: string;
      environment: Environment;
      pepperKeyId: string;
    },
  ) {
    if (
      record.pepperKeyId !== 'v1' ||
      !secret.startsWith('2p_' + record.environment + '_') ||
      !timingSafeEqual(
        this.digest(secret),
        Buffer.from(record.keyDigest, 'hex'),
      )
    )
      unauthorized();
  }
}

export type Permission = {
  id: string;
  workspaceId: string;
  brandId: string | null;
  accountId: string | null;
  action: string;
  autonomy: string;
  expiresAt: Date | null;
};
export type Principal = {
  apiKeyId: string;
  agentId: string | null;
  environment: Environment;
  home: string;
  owner: string;
  expiresAt: Date | null;
};
export type GrantInput = {
  agentId?: string;
  agencyWorkspaceId?: string;
  parentGrantId?: string;
  brandId?: string;
  accountId?: string;
  allBrands?: boolean;
  action: (typeof actions)[number];
  autonomy: (typeof autonomy)[number];
  expiresAt?: Date;
};
export type Command =
  | { op: 'createBrand'; name: string }
  | { op: 'createAgent'; name: string }
  | { op: 'renameBrand'; id: string; name: string; version: number }
  | { op: 'disableAgent'; id: string }
  | { op: 'revokeKey'; id: string }
  | { op: 'revokeGrant'; id: string }
  | { op: 'listAgents' | 'listKeys' | 'listGrants'; page: PageInput }
  | { op: 'issueKey'; name: string; agentId?: string; expiresAt?: Date }
  | { op: 'grant'; input: GrantInput };

export type Brand = {
  id: string;
  workspaceId: string;
  environment: Environment;
  name: string;
  version: number;
};
export type Account = Omit<Brand, 'version'> & {
  brandId: string;
  network: string;
  active?: boolean;
  draftOnly?: boolean;
  disconnectedAt?: Date | null;
  externalId?: string | null;
  isDefault: boolean;
  accessExpiresAt?: Date | null;
  accountType: 'personal' | 'organization';
};
export type Workspace = {
  id: string;
  name: string;
  permissions: Permission[];
  billing?: Record<string, unknown>;
};
export type Authority = {
  actor: Principal;
  workspaces: Workspace[];
};
export type Directory = Authority & {
  brands: Brand[];
  accounts: Account[];
};
export abstract class AccessStore {
  abstract load(key: string): Promise<Directory>;
  abstract manage(
    key: string,
    workspaceId: string | undefined,
    command: Command,
    intent?: string,
  ): Promise<unknown>;
}

export function requireAdmin(
  actor: Principal,
  selector: string | undefined,
  cmd: Command,
) {
  if (actor.agentId)
    denied(
      cmd.op === 'createBrand' || cmd.op === 'renameBrand'
        ? 'brands:manage'
        : 'keys:manage',
    );
  if (selector !== undefined && selector !== actor.home) missing();
}
export function validateGrant(input: GrantInput, now: Date) {
  if (!!input.agentId === !!input.agencyWorkspaceId) invalid();
  if (!input.parentGrantId && !!input.allBrands === !!input.brandId) invalid();
  if (input.expiresAt && input.expiresAt <= now) invalid();
  if (
    input.accountId &&
    (!input.brandId ||
      ![
        'accounts:read',
        'publications:read',
        'publish',
        'schedule',
        'reschedule',
        'cancel',
        'retry',
      ].includes(input.action))
  )
    invalid();
  if (input.agencyWorkspaceId && input.action === 'billing:read') invalid();
  if (input.action === 'billing:read' && !input.allBrands) invalid();
  if (input.agencyWorkspaceId && (!input.brandId || input.parentGrantId))
    invalid();
}
export function validDelegation(
  child: Pick<
    Permission,
    'brandId' | 'accountId' | 'action' | 'autonomy' | 'expiresAt'
  >,
  parent: Permission,
  now: Date,
) {
  if (
    parent.expiresAt &&
    (parent.expiresAt <= now ||
      !child.expiresAt ||
      child.expiresAt > parent.expiresAt)
  )
    return false;
  return (
    parent.brandId === child.brandId &&
    parent.action === child.action &&
    (!parent.accountId || parent.accountId === child.accountId) &&
    autonomy.findIndex((a) => a === parent.autonomy) >=
      autonomy.findIndex((a) => a === child.autonomy)
  );
}
export function validateParent(
  input: GrantInput,
  parent: Permission,
  now: Date,
) {
  if (
    !input.agentId ||
    input.allBrands ||
    !validDelegation(
      {
        action: input.action,
        autonomy: input.autonomy,
        brandId: input.brandId ?? null,
        accountId: input.accountId ?? null,
        expiresAt: input.expiresAt ?? null,
      },
      parent,
      now,
    )
  )
    denied('keys:manage');
}
export function covers(
  grant: Permission,
  action: string,
  brandId?: string,
  accountId?: string,
) {
  return (
    grant.action === action &&
    (!grant.brandId || grant.brandId === brandId) &&
    (!grant.accountId || grant.accountId === accountId)
  );
}

export function selectWorkspaces(spaces: Workspace[], selector?: string) {
  if (selector === undefined) return spaces;
  const selected = spaces.filter((w) => w.id === selector);
  if (!selected.length) missing();
  return selected;
}

export function can(authority: Authority, action: string) {
  return authority.workspaces.some((w) =>
    w.permissions.some((p) => p.action === action),
  );
}

export class DirectoryView {
  readonly data: Directory;
  constructor(data: Directory, selector?: string) {
    if (selector === undefined) {
      this.data = data;
      return;
    }
    const workspaces = selectWorkspaces(data.workspaces, selector);
    this.data = {
      actor: data.actor,
      workspaces,
      brands: data.brands.filter((b) => b.workspaceId === selector),
      accounts: data.accounts.filter((a) => a.workspaceId === selector),
    };
  }
  me() {
    const { apiKeyId, agentId, environment, expiresAt } = this.data.actor;
    return {
      apiKeyId,
      agentId,
      environment,
      expiresAt: expiresAt?.toISOString() ?? null,
      workspaces: this.data.workspaces.map((w) => ({
        ...w,
        permissions: w.permissions.map((p) => ({
          ...p,
          expiresAt: p.expiresAt?.toISOString() ?? null,
        })),
      })),
    };
  }
  can(action: string) {
    return can(this.data, action);
  }
  canDeliver(action: string, required: string, extra?: string) {
    if (!this.data.actor.agentId) return false;
    return this.data.accounts.some((a) => {
      if (a.draftOnly || (!a.active && action !== 'cancel')) return false;
      const rules = this.data.workspaces.find(
        (w) => w.id === a.workspaceId,
      )!.permissions;
      const matching = (op: string) =>
        rules.filter((g) => covers(g, op, a.brandId, a.id));
      const permits = (op: string) => {
        const grants = matching(op);
        return (
          grants.length > 0 && grants.every((g) => g.autonomy !== 'draft_only')
        );
      };
      return (
        matching(required).length > 0 &&
        permits(action) &&
        (!extra || permits(extra))
      );
    });
  }
  brands() {
    if (!this.can('brands:read')) denied('brands:read');
    return this.data.brands;
  }
  page<T extends { id: string }>(
    name: string,
    items: T[],
    input: PageInput,
    filters: object = {},
  ) {
    const { actor, workspaces } = this.data;
    const rules = workspaces.flatMap((w) => w.permissions.map((p) => p.id));
    const binding = [
      name,
      actor.apiKeyId,
      workspaces.map((w) => w.id).sort(),
      [...new Set(rules)].sort(),
      Object.entries(filters)
        .filter(([, v]) => v !== undefined)
        .sort(([x], [y]) => (x < y ? -1 : 1)),
    ];
    return pageOf(items, binding, input);
  }
}
export function listBrands(view: DirectoryView, input: PageInput) {
  return view.page('brands', view.brands(), input);
}
export function listWorkspaces(view: DirectoryView, input: PageInput) {
  return view.page('workspaces', view.me().workspaces, input);
}
export function getBrand(view: DirectoryView, id: string) {
  return view.brands().find((b) => b.id === id) ?? missing();
}
export function listAccounts(
  view: DirectoryView,
  {
    limit,
    cursor,
    ...filter
  }: PageInput & {
    brandId?: string;
    status?: string;
    accountType?: string;
    network?: string;
  } = {},
) {
  const { brandId } = filter;
  if (!view.can('accounts:read')) denied('accounts:read');
  if (
    brandId &&
    !view.data.accounts.some((a) => a.brandId === brandId) &&
    !view.data.brands.some((b) => b.id === brandId)
  )
    missing();
  const accounts = view.data.accounts
    .filter((a) => !brandId || a.brandId === brandId)
    .map(
      ({
        active,
        disconnectedAt,
        externalId,
        draftOnly: _draftOnly,
        accessExpiresAt,
        ...a
      }) => ({
        ...(externalId ? { externalId } : {}),
        ...(accessExpiresAt
          ? { accessExpiresAt: accessExpiresAt.toISOString() }
          : {}),
        ...a,
        status: disconnectedAt
          ? 'disconnected'
          : active === false
            ? 'reconnect_required'
            : 'active',
      }),
    )
    .filter(
      (a) =>
        (!filter.network || a.network === filter.network) &&
        (!filter.accountType || a.accountType === filter.accountType) &&
        (!filter.status || a.status === filter.status),
    );
  return view.page('accounts', accounts, { limit, cursor }, filter);
}

export class AccessService {
  constructor(private readonly store: AccessStore) {}
  async directory(key: string, workspaceId?: string) {
    return new DirectoryView(await this.store.load(key), workspaceId);
  }
  manage(
    key: string,
    workspaceId: string | undefined,
    cmd: Command,
    intent?: string,
  ) {
    return this.store.manage(key, workspaceId, cmd, intent);
  }
}
