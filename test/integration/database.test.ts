import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vite-plus/test';
import { runMigrations } from '../helpers/compiled.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL is required for integration tests');

const pool = new Pool({ connectionString: databaseUrl, max: 1 });
let client: PoolClient;

beforeAll(async () => {
  await runMigrations(databaseUrl);
  await runMigrations(databaseUrl);
});
beforeEach(async () => {
  client = await pool.connect();
  await client.query('BEGIN');
});
afterEach(async () => {
  await client.query('ROLLBACK');
  client.release();
});
afterAll(async () => {
  await pool.end();
});

describe('initial migrations on PostgreSQL', () => {
  it('preserves ownership and default values after applying migrations twice', async () => {
    const userId = randomUUID();
    const workspaceId = randomUUID();
    await client.query('INSERT INTO users (id, email) VALUES ($1, $2)', [
      userId,
      `${userId}@example.test`,
    ]);
    await client.query(
      'INSERT INTO workspaces (id, name, owner_user_id) VALUES ($1, $2, $3)',
      [workspaceId, 'Pilot', userId],
    );
    const result = await client.query(
      'SELECT status, version FROM workspaces WHERE id = $1',
      [workspaceId],
    );
    expect(result.rows).toEqual([{ status: 'active', version: '1' }]);
    await expect(
      client.query('DELETE FROM users WHERE id = $1', [userId]),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('rejects non-normalized email addresses', async () => {
    await expect(
      client.query('INSERT INTO users (id, email) VALUES ($1, $2)', [
        randomUUID(),
        ' Owner@Example.test ',
      ]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('rejects an owner that does not exist', async () => {
    await expect(
      client.query(
        'INSERT INTO workspaces (id, name, owner_user_id) VALUES ($1, $2, $3)',
        [randomUUID(), 'Pilot', randomUUID()],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });
});

it('0010 reconstruye la primera cohorte y el horario original sin sustituir comprobantes', async () => {
  await client.query(`
 set local search_path=pg_temp;
 create temporary table publications(
  id uuid primary key,environment text,network text,status text,error_code text,
  content_hash text,external_id text,snapshot jsonb,version bigint,updated_at timestamptz
 );
 create temporary table publication_events(publication_id uuid,event_type text,created_at timestamptz);
 create temporary table publication_attempts(publication_id uuid,submission_generation integer,version bigint,updated_at timestamptz);
 insert into publications values
 (gen_random_uuid(),'live','bluesky','published',null,'h1','ref1','{"scheduledAt":"2026-01-01T10:00:00Z"}',5,now()),
 (gen_random_uuid(),'test','linkedin','published',null,'h2','ref2','{}',8,now()),
 (gen_random_uuid(),'test','x','failed','reconnect_required','h3',null,'{}',3,now());
 insert into publication_events select id,'publication.'||status,'2026-01-02T10:00:00Z' from publications;
 insert into publication_events select id,'publication.unknown','2026-01-01T10:01:00Z' from publications where content_hash='h1';
 insert into publication_attempts select id,generation,1,now() from publications cross join generate_series(1,2) generation;
 `);
  const inventory = async () =>
    (
      await client.query(
        'select id,status,content_hash,external_id from publications order by id',
      )
    ).rows;
  const before = await inventory();
  const migration = await readFile(
    'db/migrations/0010_pilot_reliability.sql',
    'utf8',
  );
  await client.query(migration);
  expect(await inventory()).toEqual(before);
  const results = await client.query(
    'select first_outcome_at,error_attribution from publications order by content_hash',
  );
  expect(results.rows).toEqual([
    {
      first_outcome_at: new Date('2026-01-01T10:01:00Z'),
      error_attribution: null,
    },
    {
      first_outcome_at: new Date('2026-01-02T10:00:00Z'),
      error_attribution: null,
    },
    {
      first_outcome_at: new Date('2026-01-02T10:00:00Z'),
      error_attribution: 'account',
    },
  ]);
  expect(
    (
      await client.query(
        'select submission_generation,scheduled_for from publication_attempts where scheduled_for is not null',
      )
    ).rows,
  ).toEqual([
    {
      submission_generation: 1,
      scheduled_for: new Date('2026-01-01T10:00:00Z'),
    },
  ]);
});
