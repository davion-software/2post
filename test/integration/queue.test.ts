import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { fromDrizzle, PgBoss } from 'pg-boss';
import { expect, it } from 'vite-plus/test';
import { developmentDatabases } from '../../scripts/lib/development.mjs';

it('commits the intent and job together and rolls both back on failure', async () => {
  const connectionString = testConnectionString();
  const schema = 'probe_' + randomUUID().replaceAll('-', '');
  const pool = new Pool({ connectionString, max: 2 });
  const db = drizzle(pool);
  const boss = new PgBoss({
    connectionString,
    schema,
    schedule: false,
    supervise: false,
  });
  const errors: Error[] = [];
  boss.on('error', (error) => errors.push(error));
  const queue = 'publish-probe';
  const intents = sql`${sql.identifier(schema)}.intents`;
  const abort = new Error('Forced rollback');
  try {
    await boss.start();
    await boss.createQueue(queue);
    await db.execute(sql`CREATE TABLE ${intents} (id uuid PRIMARY KEY)`);
    const submit = (id: string, rollback: boolean) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`INSERT INTO ${intents} VALUES (${id})`);
        const jobId = await boss.send(
          queue,
          { id },
          {
            db: fromDrizzle(tx, sql),
            retryLimit: 0,
          },
        );
        expect(jobId).toBeTruthy();
        // El consumidor usa otra conexión. Nunca debe ver trabajo sin confirmar.
        expect(await boss.fetch(queue)).toEqual([]);
        if (rollback) throw abort;
        return jobId;
      });
    await expect(submit(randomUUID(), true)).rejects.toBe(abort);
    expect(await boss.fetch(queue)).toEqual([]);
    const id = randomUUID();
    const jobId = await submit(id, false);
    expect((await db.execute(sql`SELECT id FROM ${intents}`)).rows).toEqual([
      { id },
    ]);
    expect(await boss.fetch(queue)).toMatchObject([
      { id: jobId, data: { id } },
    ]);
    expect(errors).toEqual([]);
  } finally {
    try {
      await boss.stop({ graceful: false });
      await db.execute(
        sql`DROP SCHEMA IF EXISTS ${sql.identifier(schema)} CASCADE`,
      );
    } finally {
      await pool.end();
    }
  }
});

function testConnectionString() {
  developmentDatabases(process.env);
  const connectionString = process.env.TEST_DATABASE_URL;
  if (!connectionString) throw new Error('Missing test database');
  return connectionString;
}
