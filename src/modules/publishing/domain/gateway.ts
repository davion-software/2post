import { parseTweet, extractUrls } from 'twitter-text';
import { xPricing, type CostClass } from './x-cost.js';
import {
  maxImageBytes,
  mimeTypes,
  type StoredImage,
  networks,
  states,
  type behaviors,
} from '../publishing.contracts.js';
const limits = {
  x: { maxLength: 280, countingMethod: 'weighted' },
  bluesky: { maxLength: 300, maxTextBytes: 3000, countingMethod: 'graphemes' },
  linkedin: { maxLength: 3000, countingMethod: 'utf16_code_units' },
};
const segmenter = new Intl.Segmenter('es', { granularity: 'grapheme' });
type Network = (typeof networks)[number];
const lexicons =
  'https://github.com/bluesky-social/atproto/blob/main/packages/api/lexicons/app/bsky/';
const linkedinDocs =
  'https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/';
const sources: Record<Network, string[]> = {
  x: [
    'https://docs.x.com/x-api/posts/create-post',
    'https://docs.x.com/x-api/media/upload-media',
    'https://docs.x.com/x-api/getting-started/pricing',
  ],
  bluesky: [lexicons + 'feed/post.json', lexicons + 'embed/images.json'],
  linkedin: [linkedinDocs + 'posts-api', linkedinDocs + 'images-api'],
};
// Ninguna red ofrece todavía una búsqueda que confirme un envío concreto.
export const reconciliation = 'unsupported';
export function catalog(test: boolean, live: readonly string[] = []) {
  return {
    data: networks.map((network) =>
      test || live.includes(network)
        ? {
            network,
            availability: test ? 'test_only' : 'available',
            accountTypes: ['personal'],
            text: { ...limits[network], allowEmptyWithMedia: true },
            media: {
              maxImages: 1,
              mimeTypes: imageTypes(network),
              maxBytes: imageLimit(network),
              dimensions: null,
              altText: true,
            },
            reconciliation,
            idempotentCreate: false,
            providerTransformations:
              test || network !== 'bluesky' ? [] : ['cdn_image_reencoding'],
            cost:
              network === 'x'
                ? {
                    model: test ? 'simulated' : 'prepaid',
                    operations: ['create'],
                    priceVerifiedAt: test ? null : xPricing.verifiedAt,
                  }
                : null,
            // X y LinkedIn siguen sin una publicación real comprobada (G-01 y G-02).
            verifiedAt:
              test || network !== 'bluesky' ? null : '2026-12-16T15:30:15.397Z',
            sourceUrls: test ? [] : sources[network],
          }
        : { network, availability: 'unavailable' },
    ),
    nextCursor: null,
  };
}
const imageTypes = (network: Network): readonly string[] =>
  network === 'linkedin'
    ? mimeTypes.filter((type) => type !== 'image/webp')
    : mimeTypes;
const imageLimit = (network: Network) =>
  network === 'bluesky' ? 2000000 : maxImageBytes;
export const smallestImageLimit = Math.min(...networks.map(imageLimit));
// Usa la copia reducida solo si la imagen no cabe en la red. El aviso acompaña al contenido que se revisa.
function chooseImage(network: Network, stored?: StoredImage) {
  if (!stored) return { image: undefined, warnings: [] };
  const { reduced, source: _source, ...image } = stored;
  const limit = imageLimit(network);
  if (image.bytes <= limit || !reduced || reduced.bytes > limit)
    return { image, warnings: [] };
  const { width, height, bytes } = image;
  return {
    image: { ...image, ...reduced },
    warnings: [
      {
        code: 'media_resized',
        field: 'media[0]',
        from: { width, height, bytes },
        to: {
          width: reduced.width,
          height: reduced.height,
          bytes: reduced.bytes,
        },
        limit,
      },
    ],
  };
}
type Issue = { code: string; length?: number; [key: string]: unknown };
function characterCount(network: Network, text: string) {
  return network === 'bluesky'
    ? Array.from(segmenter.segment(text)).length
    : text.length;
}
function textErrors(network: Network, text: string): Issue[] {
  const rule = limits[network];
  const tweet = network === 'x' ? parseTweet(text) : null;
  const length = tweet?.weightedLength ?? characterCount(network, text);
  const valid =
    text.trim() && length <= rule.maxLength && tweet?.valid !== false;
  const errors: Issue[] = [];
  if (!valid)
    errors.push({ code: 'content_invalid_for_network', ...rule, length });
  if (network === 'bluesky') checkBytes(text, errors);
  return errors;
}
function checkBytes(text: string, errors: Issue[]) {
  if (Buffer.byteLength(text) > limits.bluesky.maxTextBytes)
    errors.push({
      code: 'content_invalid_for_network',
      field: 'text.bytes',
      value: Buffer.byteLength(text),
      limit: limits.bluesky.maxTextBytes,
    });
}
// La lista de dominios de twitter-text no incluye los más recientes. Ante la duda se aplica la tarifa con enlace.
const hasLink = (text: string) =>
  extractUrls(text).length > 0 || /https?:\/\/\S/i.test(text);
export function inspect(network: Network, text: string, stored?: StoredImage) {
  const { image, warnings } = chooseImage(network, stored);
  const errors = image && text === '' ? [] : textErrors(network, text);
  if (image && image.bytes > imageLimit(network))
    errors.push({
      code: 'media_invalid_for_network',
      field: 'media[0].bytes',
      value: image.bytes,
      limit: imageLimit(network),
    });
  const allowed = imageTypes(network);
  if (image && !allowed.includes(image.mimeType))
    errors.push({
      code: 'media_invalid_for_network',
      field: 'media[0].mimeType',
      value: image.mimeType,
      allowed,
    });
  const costClass: CostClass =
    network === 'x' && hasLink(text) ? 'with_url' : 'without_url';
  return {
    includedUnits: 0,
    ...(network === 'x'
      ? {
          costClass,
          xChargeMicros: 0,
          simulatedXChargeMicros: xPricing.customer[costClass],
        }
      : {}),
    errors,
    warnings,
    image,
    imageSource: stored?.source,
  };
}
// En producción X se cobra por publicación. Las demás redes usan la cuota del ciclo.
export function applyLiveCost(
  t: Pick<
    ReturnType<typeof inspect>,
    'includedUnits' | 'xChargeMicros' | 'simulatedXChargeMicros'
  > & { costClass?: string; network: string; priceVersion?: string },
) {
  if (t.network !== 'x') {
    t.includedUnits = 1;
    return;
  }
  t.xChargeMicros = xPricing.customer[t.costClass as CostClass];
  t.simulatedXChargeMicros = 0;
  t.priceVersion = xPricing.version;
}
export type Result =
  | { kind: 'published'; externalId: string; externalUrl?: string }
  | { kind: 'processing'; reference: string }
  | { kind: 'unknown' }
  | { kind: 'failed'; code: string; safeToRetry: boolean; retryAfter?: number };
export type CreateInput = {
  id: string;
  generation: number;
  attempt: number;
  image?: {
    payload: Uint8Array;
    mimeType: string;
    altText?: string;
    sha256: string;
  };
  behavior: (typeof behaviors)[number];
  text: string;
  network: string;
  accountId: string;
};
export interface Gateway {
  create(input: CreateInput, signal: AbortSignal): Promise<Result>;
  poll(reference: string, signal: AbortSignal): Promise<Result>;
}
export function retryDelay(
  attempt: number,
  retryAfter = 0,
  random = Math.random(),
) {
  const seconds = [5, 30, 120, 600][attempt - 1];
  if (!seconds || retryAfter > 3600) return null;
  return Math.max(
    Math.round(seconds * (800 + random * 400)),
    Math.ceil(retryAfter * 1000),
  );
}
export class SimulatedGateway implements Gateway {
  async create(input: CreateInput, signal: AbortSignal): Promise<Result> {
    signal.throwIfAborted();
    const result = this.outcome(input.behavior, input.attempt);
    switch (result) {
      case 'published':
        return { kind: 'published', externalId: 'sim-' + input.id };
      case 'processing':
        return { kind: 'processing', reference: input.id };
      case 'unknown':
        return input.generation === 1
          ? { kind: 'unknown' }
          : { kind: 'published', externalId: 'sim-' + input.id };
      case 'retry_scheduled':
        return {
          kind: 'failed',
          code: 'rejected_before_creation',
          safeToRetry: true,
        };
      case 'rate_limited':
        return {
          kind: 'failed',
          code: 'provider_rate_limited',
          safeToRetry: true,
          retryAfter: 60,
        };
      default:
        return {
          kind: 'failed',
          code: result === 'failed' ? 'provider_rejected' : result,
          safeToRetry: false,
        };
    }
  }
  async poll(reference: string, signal: AbortSignal): Promise<Result> {
    signal.throwIfAborted();
    return { kind: 'published', externalId: 'sim-' + reference };
  }
  outcome(behavior: (typeof behaviors)[number], attempt: number) {
    switch (behavior) {
      case 'processing':
        return 'processing';
      case 'success':
        return 'published';
      case 'fail_retryable_then_success':
        return attempt === 1 ? 'retry_scheduled' : 'published';
      case 'timeout_unknown':
        return 'unknown';
      case 'rate_limited':
        return 'rate_limited';
      case 'fail_permanent':
        return 'failed';
      case 'reconnect_required':
        return 'reconnect_required';
    }
  }
}
export function aggregate(input: string[]) {
  const counts: Record<string, number> = Object.fromEntries(
    states.map((s) => [s, 0]),
  );
  for (const s of input) counts[s] = (counts[s] ?? 0) + 1;
  const status = postStatus(counts, input.length);
  return {
    status,
    publicationCounts: counts,
    needsAttention: !!counts.unknown,
  };
}

function postStatus(counts: Record<string, number>, total: number) {
  if (!total) return 'draft';
  if (
    ['queued', 'publishing', 'retry_scheduled'].some((state) => counts[state])
  )
    return 'publishing';
  if (counts.scheduled) return 'scheduled';
  if (counts.unknown) return 'unknown';
  if (counts.published === total) return 'published';
  if (counts.cancelled === total) return 'cancelled';
  return counts.published ? 'partially_published' : 'failed';
}
