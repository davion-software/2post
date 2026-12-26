import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it, vi } from 'vite-plus/test';
import { developmentDatabases } from '../../scripts/lib/development.mjs';
import {
  createApiApplication,
  createWorkerApplication,
  DIRECT_SDK,
  type DirectSdk,
  loadConfig,
} from '../helpers/compiled.js';
import {
  author,
  did,
  endpoints,
  simulatedNetwork,
  uploads,
} from '../helpers/social-http.js';
import { preparedPhoto } from '../helpers/photo.js';

const platforms = ['x', 'bluesky', 'linkedin'] as const;
type Platform = (typeof platforms)[number];
let sdk: DirectSdk;
const blocked = vi.fn(() => {
  throw new Error('Network disabled');
});

beforeAll(async () => {
  developmentDatabases(process.env);
  vi.stubGlobal('fetch', blocked);
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    LOG_LEVEL: 'silent',
  });
  const api = await createApiApplication(config);
  try {
    await api.init();
    const worker = await createWorkerApplication(config);
    try {
      sdk = worker.get<DirectSdk>(DIRECT_SDK);
      expect(api.get<DirectSdk>(DIRECT_SDK).createSocial).toBe(
        sdk.createSocial,
      );
    } finally {
      await worker.close();
    }
  } finally {
    await api.close();
  }
});

afterAll(() => {
  vi.unstubAllGlobals();
  expect(blocked).not.toHaveBeenCalled();
});

it('preserves native import() for the ESM-only SDK in the Nest build', async () => {
  const emitted = await readFile(
    'dist/adapters/social-sdk/direct.module.js',
    'utf8',
  );
  for (const suffix of ['', '/x', '/bluesky', '/linkedin']) {
    expect(emitted).toContain(
      "import('@opencoredev/social-sdk" + suffix + "')",
    );
  }
});

function target(platform: Platform, fetch: typeof globalThis.fetch) {
  const accessToken = 'simulated';
  const userId = '12345';
  const options = { fetch, clock: () => new Date('2026-12-15T12:00:00Z') };
  const adapters = {
    x: () => sdk.x({ ...options, auth: { userId, accessToken } }),
    linkedin: () =>
      sdk.linkedin({
        ...options,
        auth: { accessToken, author },
        apiVersion: '202609',
      }),
    bluesky: () =>
      sdk.bluesky({
        ...options,
        auth: { service: 'https://bsky.social', did, accessJwt: accessToken },
      }),
  };
  const social = sdk.createSocial({ backend: adapters[platform]() });
  const account = sdk.connectedAccountRef({
    backend: 'default',
    platform,
    accountId: { x: userId, bluesky: did, linkedin: author }[platform],
  });
  return { social, account };
}

const scenarios = ['text', 'link', 'image', 'timeout'] as const;
const text = '🪐 Café desde 2post';
const altText = 'La Tierra';
async function withImage(
  platform: Platform,
  { social, account }: ReturnType<typeof target>,
) {
  const blob = new Blob([new Uint8Array(await preparedPhoto())], {
    type: 'image/jpeg',
  });
  const media = {
    kind: 'image',
    mimeType: blob.type,
    altText,
    source: { kind: 'blob', blob, fingerprint: 'photo-p0' },
  } as const;
  if (platform !== 'linkedin') return media;
  const ref = await social.media.upload(media, account);
  return { ...media, source: { kind: 'media-ref', ref } } as const;
}

it.each(
  platforms.flatMap((platform) =>
    scenarios.map((scenario) => ({ platform, scenario })),
  ),
)(
  'checks $platform direct adapter for $scenario with no live network',
  async ({ platform, scenario }) => {
    const { calls, fetch } = simulatedNetwork(
      scenario === 'timeout' ? 'timeout' : undefined,
    );
    const destination = target(platform, fetch);
    const { account, social } = destination;
    const message =
      scenario === 'link' ? text + ' https://example.com/p0' : text;
    const request = {
      targets: [{ account }],
      content: {
        text: message,
        ...(scenario === 'image'
          ? { media: [await withImage(platform, destination)] }
          : {}),
      },
    };
    const count = calls.length;
    expect(social.posts.prepare(request)).toMatchObject({
      ok: true,
      issues: [],
    });
    expect(calls).toHaveLength(count);
    const { outcomes } = await social.posts.publish(request, {
      retry: { maxAttempts: 1 },
    });
    await checkDispatch(calls, platform, scenario, message);
    expect(outcomes).toHaveLength(1);
    if (scenario === 'timeout') {
      expect(outcomes[0]).toMatchObject({
        state: 'unknown',
        reason: 'ambiguous-submission',
      });
    } else {
      expect(outcomes[0]).toMatchObject({
        state: 'published',
        post: { postId: expect.any(String) },
      });
    }
  },
);

it.each(platforms)(
  'classifies expired credentials and throttling on %s without another dispatch',
  async (platform) => {
    for (const status of [401, 429] as const) {
      const { calls, fetch } = simulatedNetwork(status);
      const { account, social } = target(platform, fetch);
      const result = await social.posts.publish(
        { targets: [{ account }], content: { text } },
        { retry: { maxAttempts: 1 } },
      );
      expect(result.outcomes[0]).toMatchObject({
        state: 'failed',
        code: status === 401 ? 'reconnect_required' : 'rate_limited',
      });
      expect(calls.map((call) => call.url)).toEqual([endpoints[platform]]);
    }
  },
);

// NET-03: Bluesky mide los enlaces en bytes UTF-8, no en caracteres de JavaScript.
it.each([
  ['emoji de 4 bytes', '🪐🚀 ', ' 🎉'],
  ['familia unida con ZWJ', '👩‍👩‍👧‍👦 mira ', ' 👩🏽‍💻'],
  ['acento combinado', 'Cafe\u0301 en ', ' man\u0303ana'],
  ['chino y japonés', '新しい投稿 ', ' 查看更多'],
  ['paréntesis y punto', 'Lee (', ').'],
])(
  'marca solo la URL en Bluesky con %s y conserva el texto',
  async (_, before, after) => {
    const url = 'https://example.com/ruta?a=1';
    const second = 'https://example.org/';
    const message = before + url + after + ' ' + second;
    const { calls, fetch } = simulatedNetwork();
    const { account, social } = target('bluesky', fetch);
    await social.posts.publish(
      { targets: [{ account }], content: { text: message } },
      { retry: { maxAttempts: 1 } },
    );
    const { record } = (await calls.at(-1)!.json()) as {
      record: {
        text: string;
        facets: {
          index: { byteStart: number; byteEnd: number };
          features: { uri: string }[];
        }[];
      };
    };
    expect(record.text).toBe(message);
    const bytes = Buffer.from(message);
    expect(
      record.facets.map(({ index, features }) => [
        bytes.subarray(index.byteStart, index.byteEnd).toString(),
        features[0]!.uri,
      ]),
    ).toEqual([
      [url, url],
      [second, second],
    ]);
  },
);

it('demonstrates why a key alone cannot deduplicate social dispatches without a store', async () => {
  const { calls, fetch } = simulatedNetwork();
  const { account, social } = target('x', fetch);
  const request = {
    targets: [{ account }],
    content: { text },
    idempotencyKey: 'same-request-in-test',
  };
  await social.posts.publish(request);
  await social.posts.publish(request);
  expect(calls.map((call) => call.url)).toEqual([endpoints.x, endpoints.x]);
});

async function checkDispatch(
  calls: Request[],
  platform: Platform,
  scenario: (typeof scenarios)[number],
  message: string,
) {
  expect(calls.map((r) => r.url)).toEqual([
    ...(scenario === 'image' ? uploads[platform] : []),
    endpoints[platform],
  ]);
  const dispatch = calls.at(-1);
  expect(dispatch?.method).toBe('POST');
  const payload = await dispatch?.text();
  expect(payload).toContain(message);
  if (scenario === 'link' && platform === 'bluesky') {
    expect(JSON.parse(payload ?? '{}')).toMatchObject({
      record: {
        facets: [
          {
            index: {
              byteStart: Buffer.byteLength(text + ' '),
              byteEnd: Buffer.byteLength(message),
            },
            features: [
              {
                $type: 'app.bsky.richtext.facet#link',
                uri: 'https://example.com/p0',
              },
            ],
          },
        ],
      },
    });
  }
  if (scenario === 'image') {
    const altRequest = platform === 'x' ? await calls[1]?.text() : payload;
    expect(altRequest).toContain(altText);
  }
}
