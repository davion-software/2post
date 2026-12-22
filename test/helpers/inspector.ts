import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function inspector<T>(
  origin: string,
  key: string,
  invoke: (
    call: (tool?: string, input?: Record<string, unknown>) => Promise<unknown>,
  ) => Promise<T>,
) {
  const binary = process.env.MCP_INSPECTOR;
  if (
    !binary ||
    !key.startsWith('2p_test_') ||
    new URL(origin).hostname !== '127.0.0.1'
  )
    throw Error('Solo se admite la API local de prueba');
  const dir = await mkdtemp(join(tmpdir(), '2post-inspector-'));
  try {
    const config = join(dir, 'config.json');
    await writeFile(
      config,
      JSON.stringify({
        mcpServers: {
          pilot: {
            type: 'http',
            url: origin + '/mcp',
            headers: { Authorization: 'Bearer ' + key },
          },
        },
      }),
      { mode: 0o600 },
    );
    return await invoke(async (tool, input = {}) => {
      const method = tool
        ? [
            'tools/call',
            '--tool-name',
            tool,
            '--tool-args-json',
            JSON.stringify(input),
          ]
        : ['tools/list'];
      const { stdout } = await promisify(execFile)(
        binary,
        [
          '--cli',
          '--config',
          config,
          '--server',
          'pilot',
          '--protocol-era',
          'modern',
          '--format',
          'json',
          '--method',
          ...method,
        ],
        {
          cwd: dir,
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            MCP_INSPECTOR_SECRET_STORE: 'memory',
          },
          timeout: 15000,
          maxBuffer: 8 * 1024 * 1024,
        },
      ).catch((cause: unknown) => {
        const err = cause as {
          code?: number;
          stderr?: string;
          stdout?: string;
        };
        if (
          err.stdout &&
          (JSON.parse(err.stdout) as { result?: { isError?: boolean } }).result
            ?.isError === true
        )
          return { stdout: err.stdout };

        const safe = String(err.stderr)
          .replaceAll(key, '[redactado]')
          .slice(-520);
        throw Error('MCP Inspector ' + err.code + ' ' + safe);
      });
      const data = JSON.parse(stdout) as { result: unknown };
      return data.result;
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
