import { afterEach, expect, it, vi } from 'vite-plus/test';
import { createRailwayContext, project } from 'railway/iac';
import configure from '../../.railway/railway.js';

function plan(environmentName = 'preview', projectName = 'two-post-lab') {
  return configure(
    createRailwayContext({ projectName, environmentName }),
    project,
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
});

it('C2.2 rechaza proyectos y entornos ajenos al ensayo', () => {
  expect(() => plan('production')).toThrow('two-post-lab');
  expect(() => plan('preview', 'two-post')).toThrow('two-post-lab');
});

it('C2.2 prepara PostgreSQL y dos servicios sin arrancar una imagen mutable', async () => {
  vi.stubEnv('TWOPOST_LAB_IMAGE', undefined);
  expect((await plan()).resources).toMatchObject([
    { kind: 'database', engine: 'postgres', name: 'postgres' },
    { kind: 'empty', name: 'api' },
    { kind: 'empty', name: 'worker' },
  ]);
  vi.stubEnv('TWOPOST_LAB_IMAGE', 'example.test/team/app:latest');
  expect(() => plan()).toThrow('TWOPOST_LAB_IMAGE');
});

it('C2.2 limita ambos procesos a una imagen de ensayo sin entrada pública ni secretos declarados', async () => {
  const image = 'example.test/team/app@sha256:' + 'a'.repeat(64);
  vi.stubEnv('TWOPOST_LAB_IMAGE', image);
  const resources = (await plan()).resources?.flat();
  expect(resources).toHaveLength(3);
  for (const resource of resources ?? []) {
    if (resource.type === 'database') continue;
    expect(resource).toMatchObject({
      source: { type: 'image', image },
      deploy: {
        startCommand: `node dist/entrypoints/${resource.name}.js`,
        healthcheckPath:
          resource.name === 'api' ? '/health/ready' : '/health/live',
      },
      variables: {
        TWOPOST_STAGE: { value: 'preview' },
        BLUESKY_ENABLED: { value: 'false' },
        DATABASE_URL: { type: 'preserve' },
        API_KEY_PEPPER: { type: 'preserve' },
        PUBLIC_ORIGIN: { type: 'preserve' },
      },
    });
    expect(resource).not.toHaveProperty('networking');
    expect(resource).not.toHaveProperty('variables.SOCIAL_CREDENTIAL_KEY');
    expect(resource).not.toHaveProperty('variables.OPERATOR_DATABASE_URL');
  }
});
