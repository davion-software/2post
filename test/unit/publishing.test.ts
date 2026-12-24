import { it, expect } from 'vite-plus/test';
import {
  aggregate,
  retryDelay,
  inspect,
  SimulatedGateway,
} from '../../src/modules/publishing/domain/gateway.js';
import { preview } from '../../src/modules/publishing/domain/plan.js';
import {
  states,
  type Plan,
} from '../../src/modules/publishing/publishing.contracts.js';

it('computes all 512 combinations including uncertainty behind active jobs', () => {
  for (let mask = 0; mask < 2 ** states.length; mask++) {
    const subset = states.filter((_, i) => mask & (1 << i));
    const result = aggregate([...subset, ...subset].reverse());
    expect(result.needsAttention).toBe(subset.includes('unknown'));
    const expected = referenceStatus(subset);
    expect(result.status).toBe(expected);
    for (const state of states)
      expect(result.publicationCounts[state]).toBe(
        subset.includes(state) ? 2 : 0,
      );
  }
});
it('declares deterministic outcomes without issuing a provider request', () => {
  const gateway = new SimulatedGateway();
  expect(gateway.outcome('success', 1)).toBe('published');
  expect(gateway.outcome('fail_permanent', 1)).toBe('failed');
  expect(gateway.outcome('fail_retryable_then_success', 1)).toBe(
    'retry_scheduled',
  );
  expect(gateway.outcome('fail_retryable_then_success', 2)).toBe('published');
  expect(gateway.outcome('timeout_unknown', 1)).toBe('unknown');
  expect(gateway.outcome('rate_limited', 1)).toBe('rate_limited');
  expect(gateway.outcome('reconnect_required', 1)).toBe('reconnect_required');
});
it('counts weighted text, grapheme clusters and UTF-16 units using the simulator catalog', () => {
  expect(inspect('bluesky', '👨‍👧'.repeat(270)).errors).toEqual([]);
  expect(inspect('bluesky', '👨‍👧'.repeat(300)).errors[0]).toMatchObject({
    field: 'text.bytes',
    limit: 3000,
  });
  expect(inspect('linkedin', '😀'.repeat(1501)).errors[0]?.length).toBe(3002);
  expect(inspect('x', '漢'.repeat(141)).errors[0]?.length).toBe(282);
  expect(inspect('x', 'https://example.com')).toMatchObject({
    xChargeMicros: 0,
    simulatedXChargeMicros: 250000,
  });
});
const now = new Date('2026-01-01T01:00:00Z');
function run(plan: Plan) {
  return preview(
    'publish',
    { brandId: 'b', content: { text: 'original' } },
    plan,
    [
      {
        id: 'a',
        name: 'A',
        network: 'x',
        brandId: 'b',
        isDefault: true,
        version: 1,
      },
    ],
    {
      policy: { default: 'direct' },
      version: 1,
      grants: () => [
        { id: '1', autonomy: 'direct' },
        { id: '2', autonomy: 'approval_required' },
      ],
    },
    now,
  );
}
it('enforces the cutoff, explicit offsets and daylight saving time across both folds', () => {
  const at = (scheduledAt: string, timeZone?: string) =>
    run({ scheduledAt, timeZone, targets: [{ accountId: 'a' }] });
  expect(() => at('2026-01-02T01:00:00')).toThrow('scheduled_at_invalid');
  expect(() => at('2026-01-01T01:00:59.999Z')).toThrow('scheduled_at_too_soon');
  expect(at('2026-01-01T01:01:00Z').decision).toBe('approval_required');
  expect(() => at('2027-01-01T01:00:01Z')).toThrow('scheduled_at_too_far');
  expect(() => at('2026-02-02T01:00:00Z', 'Mars/Nowhere')).toThrow(
    'time_zone_invalid',
  );
  const zone = 'America/New_York';
  expect(() => at('2026-03-08T02:30:00-05:00', zone)).toThrow(
    'time_zone_offset_mismatch',
  );
  expect(at('2026-11-01T01:30:00-04:00', zone).targets[0]?.scheduledAt).toBe(
    '2026-11-01T05:30:00.000Z',
  );
  expect(at('2026-11-01T01:30:00-05:00', zone).targets[0]?.scheduledAt).toBe(
    '2026-11-01T06:30:00.000Z',
  );
});
it('preserves explicit empty text and never falls back to the common text', () => {
  const view = run({
    targets: [{ accountId: 'a', content: { text: '', media: [] } }],
  });
  expect(view).toMatchObject({
    decision: 'blocked',
    targets: [
      {
        content: { text: '', media: [] },
        contentSource: { text: 'request', media: 'request' },
      },
    ],
  });
});

function referenceStatus(input: string[]) {
  const statuses = new Set(input);
  if (!statuses.size) return 'draft';
  if (['queued', 'retry_scheduled', 'publishing'].some((s) => statuses.has(s)))
    return 'publishing';
  if (statuses.has('scheduled')) return 'scheduled';
  if (statuses.has('unknown')) return 'unknown';
  if (statuses.has('published'))
    return statuses.size === 1 ? 'published' : 'partially_published';
  if (statuses.has('cancelled') && statuses.size === 1) return 'cancelled';
  return 'failed';
}
it('aplica el calendario con jitter, prioriza Retry-After y cierra tras cinco intentos', () => {
  expect([1, 2, 3, 4, 5].map((i) => retryDelay(i, 0, 0.5))).toEqual([
    5000,
    30000,
    120000,
    600000,
    null,
  ]);
  expect(retryDelay(1, 0, 0)).toBe(4000);
  expect(retryDelay(1, 0, 1)).toBe(6000);
  expect(retryDelay(1, 90)).toBe(90000);
  expect(retryDelay(2, 3601)).toBeNull();
});

it('LinkedIn cuenta como la red y rechaza WebP antes de aceptar el envío', () => {
  expect(inspect('linkedin', 'a'.repeat(3000)).errors).toEqual([]);
  expect(inspect('linkedin', '😀'.repeat(1501)).errors).toMatchObject([
    { code: 'content_invalid_for_network', length: 3002 },
  ]);
  const image = {
    mediaId: 'a',
    sha256: 'b',
    bytes: 10,
    width: 1,
    height: 1,
    mimeType: 'image/webp',
  } as const;
  expect(inspect('linkedin', 'Hola', image).errors).toMatchObject([
    { code: 'media_invalid_for_network', field: 'media[0].mimeType' },
  ]);
  expect(inspect('bluesky', 'Hola', image).errors).toEqual([]);
});

it('X cobra como enlace también un dominio que su librería no reconoce', () => {
  for (const text of [
    'davosdo.dev',
    'Ver https://a.test/x',
    'HTTP://nuevo.zzz',
  ])
    expect(inspect('x', text).costClass).toBe('with_url');
  expect(inspect('x', 'Sin enlace. Fin').costClass).toBe('without_url');
});
