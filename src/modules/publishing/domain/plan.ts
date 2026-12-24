import { z } from 'zod';
import {
  fail,
  levels,
  requireScope,
  type storedSnapshot,
  type ImageInfo,
  type StoredImage,
  type Draft,
  type Level,
  type Plan,
  type Operation,
  type Policy,
  type networks,
} from '../publishing.contracts.js';
import { inspect } from './gateway.js';

export type Destination = {
  id: string;
  brandId: string;
  network: (typeof networks)[number];
  active?: boolean;
  disconnectedAt?: Date | null;
  externalId?: string | null;
  isDefault: boolean;
  name: string;
  version: number;
  accessExpiresAt?: Date;
};
export type Authorization = {
  policy: Policy;
  version: number;
  grants: (action: string, id: string) => { id: string; autonomy: string }[];
};
type Selection = Plan['targets'][number];
const instant = z.iso.datetime({ offset: true });
function zoneOffset(at: Date, zone: string) {
  try {
    if (/^[+-]/.test(zone)) fail('time_zone_invalid');
    const formatter = new Intl.DateTimeFormat('en', {
      timeZone: zone,
      timeZoneName: 'longOffset',
    });
    return (
      formatter
        .formatToParts(at)
        .find((p) => p.type === 'timeZoneName')
        ?.value.slice(3) || '+00:00'
    );
  } catch {
    return fail('time_zone_invalid');
  }
}
export function timing(target: Selection, plan: Plan, now: Date) {
  const original =
    target.scheduledAt === undefined ? plan.scheduledAt : target.scheduledAt;
  if (original == null) {
    if (target.timeZone) fail('time_zone_invalid');
    return { scheduledAt: null, scheduledAtOriginal: null, timeZone: null };
  }
  const date = validateDate(original, now);
  const zone = target.timeZone ?? plan.timeZone ?? null;
  if (zone) verifyOffset(zone, date, target, original);
  return {
    scheduledAt: date.toISOString(),
    scheduledAtOriginal: original,
    timeZone: zone,
  };
}
function choose(target: Selection, accounts: Destination[]) {
  if (!!target.network === !!target.accountId) fail('invalid_request');
  if (target.accountId)
    return (
      accounts.find((a) => a.id === target.accountId) ??
      fail('account_not_allowed_for_key', 403)
    );
  const candidates = accounts.filter((a) => a.network === target.network);
  return (
    candidates.find((a) => a.isDefault) ??
    fail('account_selection_required', 422, {
      candidates: candidates.map((a) => ({
        id: a.id,
        username: a.name,
        isDefault: a.isDefault,
        status: 'active',
      })),
    })
  );
}
function contentFor(draft: Draft, account: Destination, target: Selection) {
  const sources = {
    request: target.content,
    account: draft.targets?.find((t) => t.accountId === account.id)?.content,
    network: draft.overrides?.[account.network],
    base: draft.content,
  };
  const source = (field: 'text' | 'media') =>
    (['request', 'account', 'network', 'base'] as const).find(
      (s) => sources[s]?.[field] !== undefined,
    ) ?? 'base';
  const text = source('text'),
    media = source('media');
  return {
    content: { text: sources[text]!.text!, media: sources[media]?.media ?? [] },
    contentSource: { text, media },
  };
}
export function authorize(auth: Authorization, action: string, id: string) {
  const grants = auth.grants(action, id);
  if (!grants.length) requireScope(action);
  const level = auth.policy.accounts?.[id] ?? auth.policy.default;
  const rank = Math.min(
    levels.indexOf(level),
    ...grants.map((g) => levels.indexOf(g.autonomy as Level)),
  );
  return {
    autonomy: levels[rank] ?? 'draft_only',
    policyVersion: auth.version,
    grantIds: grants.map((g) => g.id).sort(),
  };
}
// Avisa sin bloquear: la cuenta se puede reconectar antes de la hora.
export function withExpiryWarning(
  warnings: unknown[],
  { accessExpiresAt }: Pick<Destination, 'accessExpiresAt'>,
  scheduledAt: string | null,
) {
  const code = 'account_access_expires';
  const others = warnings.filter(
    (w) => !(w && typeof w === 'object' && 'code' in w && w.code === code),
  );
  if (
    !accessExpiresAt ||
    !scheduledAt ||
    new Date(scheduledAt) < accessExpiresAt
  )
    return others;
  return [...others, { code, accessExpiresAt: accessExpiresAt.toISOString() }];
}
// Una persona acepta cada uso de una variante, también con autonomía directa.
export function approvalFor(autonomy: Level, variantOf?: ImageInfo) {
  return {
    requiresApproval: autonomy === 'approval_required' || !!variantOf,
    approvalReason: variantOf ? ('media_variant' as const) : undefined,
  };
}
function checkSchedule(op: Operation, plan: Plan) {
  const scheduled = plan.targets.some((t) =>
    t.scheduledAt === undefined ? !!plan.scheduledAt : t.scheduledAt !== null,
  );
  if (op === 'publish_post' && scheduled) fail('scheduled_at_invalid');
  if (
    !scheduled &&
    (op === 'schedule_post' || plan.scheduledAt || plan.timeZone)
  )
    fail('scheduled_at_invalid');
  if (scheduled && lacksSchedule(plan)) fail('scheduled_at_invalid');
}
export function preview(
  op: Operation,
  draft: Draft,
  plan: Plan,
  accounts: Destination[],
  auth: Authorization,
  now: Date,
  images: ReadonlyMap<string, StoredImage> = new Map(),
) {
  checkSchedule(op, plan);
  const seen = new Set<string>();
  const targets: Snapshot[] = plan.targets.map((item, index) => {
    const schedule = timing(item, plan, now);
    const action = schedule.scheduledAt ? 'schedule' : 'publish';
    const a = choose(
      item,
      item.network
        ? accounts.filter(
            (candidate) => auth.grants(action, candidate.id).length,
          )
        : accounts,
    );
    if (a.active === false) fail('account_not_active', 409);
    if (seen.has(a.id)) fail('duplicate_target');
    seen.add(a.id);
    const authority = authorize(auth, action, a.id);
    const resolved = contentFor(draft, a, item);
    const ref = resolved.content.media[0];
    const image = ref
      ? (images.get(ref.mediaId) ?? fail('media_not_found'))
      : undefined;
    const validation = inspect(a.network, resolved.content.text, image);
    return {
      index,
      accountId: a.id,
      accountName: a.name,
      accountVersion: a.version,
      network: a.network,
      action,
      ...authority,
      ...schedule,
      ...resolved,
      ...validation,
      warnings: withExpiryWarning(validation.warnings, a, schedule.scheduledAt),
      ...approvalFor(authority.autonomy, validation.imageSource),
    };
  });
  const decision = targets.some(
    (t) => t.errors.length || t.autonomy === 'draft_only',
  )
    ? 'blocked'
    : targets.some((t) => t.requiresApproval)
      ? 'approval_required'
      : 'direct';
  return {
    brandId: draft.brandId,
    decision,
    targets,
    includedUnitsTotal: 0,
    xTotalMicros: 0,
    simulatedXTotalMicros: targets.reduce(
      (s, t) => s + (t.simulatedXChargeMicros ?? 0),
      0,
    ),
  };
}
export type Snapshot = z.output<typeof storedSnapshot>;
export function allowSend(targets: Snapshot[]) {
  if (targets.some((t) => t.autonomy === 'draft_only')) fail('draft_only', 403);
  const bad = targets.find((t) => t.errors.length);
  if (bad)
    fail('content_invalid_for_network', 422, {
      targets: targets.flatMap((t) =>
        t.errors.map((e) => ({ index: t.index, ...e })),
      ),
      index: bad.index,
      ...bad.errors[0],
    });
}
export function deadline(now: Date, targets: Snapshot[]) {
  return new Date(
    Math.min(
      +now + 86400000,
      ...targets.flatMap((t) =>
        t.scheduledAt ? [Date.parse(t.scheduledAt) - 60000] : [],
      ),
    ),
  );
}

function validateDate(original: string, now: Date) {
  if (
    !instant.safeParse(original).success ||
    !/^.+T\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(original)
  )
    fail('scheduled_at_invalid');
  const date = new Date(original);
  const left = +date - +now;
  if (!Number.isFinite(left)) fail('scheduled_at_invalid');
  if (left < 60000) fail('scheduled_at_too_soon');
  if (left > 365 * 86400000) fail('scheduled_at_too_far');
  return date;
}
function lacksSchedule(plan: Plan) {
  return (
    !plan.scheduledAt && plan.targets.some((t) => t.scheduledAt === undefined)
  );
}

function verifyOffset(
  zone: string,
  date: Date,
  target: Selection,
  original: string,
) {
  const offset = zoneOffset(date, zone);
  if (
    (target.scheduledAt !== undefined || !target.timeZone) &&
    offset !== (original.endsWith('Z') ? '+00:00' : original.slice(-6))
  )
    fail('time_zone_offset_mismatch');
}
