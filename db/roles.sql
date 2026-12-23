-- Prepara la base y un rol por proceso. Se puede repetir sin borrar datos ni contraseñas.
-- psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres -f db/roles.sql
-- Las contraseñas se asignan aparte. No se guardan en este archivo.
SELECT format('CREATE ROLE %I LOGIN', name)
FROM unnest(ARRAY['migrator', 'api', 'worker', 'operator']) AS name
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = name) \gexec

ALTER ROLE migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE api NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE worker NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE operator NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

SELECT 'CREATE DATABASE pilot OWNER migrator'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'pilot') \gexec

REVOKE ALL ON DATABASE pilot FROM PUBLIC;
GRANT CONNECT ON DATABASE pilot TO api, worker, operator;

\connect pilot

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO api, worker, operator;
CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION migrator;
GRANT USAGE ON SCHEMA pgboss TO worker;

-- Lo que ya existe.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO api, worker, operator;
GRANT SELECT, USAGE ON ALL SEQUENCES IN SCHEMA public TO api, worker, operator;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgboss TO worker;
GRANT SELECT, USAGE ON ALL SEQUENCES IN SCHEMA pgboss TO worker;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pgboss TO worker;

-- Lo que creen las próximas migraciones.
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO api, worker, operator;
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
  GRANT SELECT, USAGE ON SEQUENCES TO api, worker, operator;
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA pgboss
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO worker;
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA pgboss
  GRANT SELECT, USAGE ON SEQUENCES TO worker;
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA pgboss
  GRANT EXECUTE ON FUNCTIONS TO worker;

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM pg_roles
    WHERE rolname IN ('api', 'worker', 'operator')
      AND (rolsuper OR has_database_privilege(rolname, 'pilot', 'CREATE')
        OR has_schema_privilege(rolname, 'public', 'CREATE')
        OR has_schema_privilege(rolname, 'pgboss', 'CREATE')
        OR has_schema_privilege(rolname, 'pgboss', 'USAGE') <> (rolname = 'worker'))
  ) THEN
    RAISE EXCEPTION 'Unexpected runtime role privileges';
  END IF;
END $$;
