/** @param {NodeJS.ProcessEnv} env */
export function isDevContainer(env = process.env) {
  return env.TWOPOST_DEV_CONTAINER === '1';
}

/** @param {NodeJS.ProcessEnv} env */
export function developmentDatabases(env) {
  if (env.NODE_ENV === 'production')
    throw new Error('dev:setup requiere un entorno de desarrollo.');
  if (!env.DATABASE_URL || !env.TEST_DATABASE_URL)
    throw new Error('Configura DATABASE_URL y TEST_DATABASE_URL en .env.');
  let appUrl;
  let testUrl;
  try {
    appUrl = new URL(env.DATABASE_URL);
    testUrl = new URL(env.TEST_DATABASE_URL);
  } catch {
    throw new Error('Las URLs de PostgreSQL no son válidas.');
  }
  const hosts = [
    'localhost',
    '127.0.0.1',
    '[::1]',
    ...(isDevContainer(env) ? ['postgres'] : []),
  ];
  const protocols = ['postgres:', 'postgresql:'];
  if (
    !protocols.includes(appUrl.protocol) ||
    !protocols.includes(testUrl.protocol) ||
    !hosts.includes(appUrl.hostname) ||
    !hosts.includes(testUrl.hostname) ||
    appUrl.host !== testUrl.host ||
    decodeURIComponent(appUrl.pathname) === decodeURIComponent(testUrl.pathname)
  ) {
    throw new Error(
      'dev:setup requiere bases distintas en el mismo PostgreSQL local, o en el servicio postgres del Dev Container.',
    );
  }
  const name = decodeURIComponent(testUrl.pathname.slice(1));
  if (!name || Buffer.byteLength(name) > 63)
    throw new Error('El nombre de la base de pruebas no es válido.');
  return { connectionString: env.DATABASE_URL, testDatabase: name };
}
