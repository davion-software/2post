import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { isDevContainer } from './development.mjs';

const gitleaksVersion = '8.30.1';

export function assertNativeGitleaks() {
  const result = spawnSync('gitleaks', ['version'], {
    encoding: 'utf8',
    timeout: 5000,
  });
  if (
    result.status !== 0 ||
    result.stdout.trim().replace(/^v/, '') !== gitleaksVersion
  ) {
    throw new Error(
      `El contenedor requiere Gitleaks ${gitleaksVersion}. Reconstruye el Dev Container.`,
    );
  }
}

/** @param {string} snapshot @param {NodeJS.ProcessEnv} env */
export function secretScanCommand(snapshot, env = process.env) {
  const common = ['--redact', '--verbose', '--no-banner'];
  if (isDevContainer(env)) {
    return {
      command: 'gitleaks',
      args: [
        'dir',
        snapshot,
        `--config=${resolve(snapshot, '.gitleaks.toml')}`,
        ...common,
      ],
    };
  }
  return {
    command: 'docker',
    args: [
      'run',
      '--rm',
      '-v',
      `${snapshot}:/repo:ro`,
      `ghcr.io/gitleaks/gitleaks:v${gitleaksVersion}`,
      'dir',
      '/repo',
      '--config=/repo/.gitleaks.toml',
      ...common,
    ],
  };
}
