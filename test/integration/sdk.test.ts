import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vite-plus/test';
import { pilot } from '../helpers/pilot.js';
import {
  Execution,
  SimulatedGateway,
  webhookKeys,
} from '../helpers/compiled.js';

const run = promisify(execFile);

function signedEvent({
  workspaceId,
  brandId,
}: {
  workspaceId: string;
  brandId: string;
}) {
  const root = randomBytes(32).toString('hex');
  const ref = {
    id: randomUUID(),
    environment: 'test' as const,
    workspaceId,
    brandId,
  };
  const previous = webhookKeys.issueSecret(root, ref);
  const current = webhookKeys.issueSecret(root, ref);
  const now = new Date();
  const eventId = randomUUID();
  const body = JSON.stringify({
    id: eventId,
    apiVersion: 'v1',
    environment: 'test',
    workspaceId,
    brandId,
    type: 'post.created',
    createdAt: now.toISOString(),
    actor: { type: 'system' },
    data: { object: { id: randomUUID(), version: 1 } },
  });
  const signature = webhookKeys.sign(
    root,
    {
      ...ref,
      sealed: current.sealed,
      previous: previous.sealed,
      overlapUntil: new Date(+now + 60000),
    },
    body,
    now,
  );
  return JSON.stringify({
    body,
    signature,
    eventId,
    previous: previous.secret,
    current: current.secret,
    now: +now,
  });
}

it('instala el SDK en un consumidor limpio y prueba publicación, recuperación y dos clientes SaaS', async () => {
  const dir = await mkdtemp(join(tmpdir(), '2post-sdk-'));
  const local = await pilot();
  try {
    const { version } = JSON.parse(await readFile('sdk/manifest.json', 'utf8'));
    const tarball = resolve('dist', '2post-sdk-' + version + '.tgz');
    // El ensayo de pnpm dev puede haber limpiado dist antes de esta suite.
    await run(process.execPath, ['scripts/sdk.mjs']);
    await copyFile(tarball, join(dir, 'sdk.tgz'));
    await copyFile('sdk/test/consumer.mts', join(dir, 'consumer.mts'));
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({
        private: true,
        dependencies: { '@2post/sdk': 'file:./sdk.tgz' },
      }),
    );
    await run('pnpm', ['install', '--offline', '--ignore-scripts'], {
      cwd: dir,
    });
    const installed = JSON.parse(
      await readFile(join(dir, 'node_modules/@2post/sdk/package.json'), 'utf8'),
    );
    expect(installed.dependencies).toBeUndefined();
    const guide = await readFile(
      join(dir, 'node_modules/@2post/sdk/README.md'),
      'utf8',
    );
    const examples = Array.from(
      guide.matchAll(/```ts\n([\s\S]*?)```/g),
      (m) => m[1],
    );
    expect(examples.length).toBeGreaterThan(0);
    await writeFile(join(dir, 'guide.mts'), examples.join('\n'));
    await run(
      process.execPath,
      [
        resolve('node_modules/typescript/bin/tsc'),
        '--ignoreConfig',
        '--target',
        'ES2023',
        '--module',
        'NodeNext',
        '--strict',
        '--noEmit',
        '--typeRoots',
        resolve('node_modules/@types'),
        '--types',
        'node',
        'consumer.mts',
        'guide.mts',
      ],
      { cwd: dir },
    );
    async function tenant(approval = false) {
      const owner = await local.bootstrap(
        'Demo',
        randomUUID() + '@example.test',
      );
      const { workspaceId } = owner;
      const d = await local.provisionInput({
        operation: 'invite',
        workspaceId,
        reference: randomUUID(),
        integration: true,
      });
      if (!('key' in d) || !d.integration) throw Error('invite');
      if (approval) {
        const policy = await local.app.inject({
          method: 'PUT',
          url: '/v1/brands/' + d.brandId + '/autonomy/' + d.key.agentId,
          headers: {
            authorization: 'Bearer ' + owner.test.secret,
            'if-match': '"1"',
          },
          payload: { default: 'approval_required' },
        });
        expect(policy.statusCode, policy.body).toBeLessThan(300);
      }
      return {
        workspaceId,
        brandId: d.brandId,
        key: d.key.secret,
        integration: d.integration.secret,
      };
    }
    const tenants = [await tenant(), await tenant(true)];
    const { stdout } = await run(process.execPath, ['consumer.mts'], {
      cwd: dir,
      env: {
        API: local.origin,
        TENANTS: JSON.stringify(tenants),
        WEBHOOK: signedEvent(tenants[0]!),
      },
    });
    const id = stdout.trim();
    const workspaceId = tenants[0]!.workspaceId;
    const jobs = await local.database.db.execute(
      sql`select id from publications where workspace_id=${workspaceId}`,
    );
    expect(jobs.rows).toEqual([{ id }]);
    const engine = new Execution(local.database, new SimulatedGateway(), {
      grace: 900,
      late: 60,
      perMinute: 600,
    });
    await engine.run({ id, workspaceId, environment: 'test', version: 1 });
    const published = await local.database.db.execute(
      sql`select status from publications where id=${id}`,
    );
    expect(published.rows).toEqual([{ status: 'published' }]);
  } finally {
    await local.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 90000);
