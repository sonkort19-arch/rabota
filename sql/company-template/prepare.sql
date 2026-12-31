-- Part of scripts/company-template.cjs output. Run that output as a whole with psql -X.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';
DO $prepare$
BEGIN
  IF current_user<>'postgres' OR current_setting('server_version_num')::int/10000<>17
     OR EXISTS(SELECT FROM auth.users) OR EXISTS(SELECT FROM auth.sessions)
     OR EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
       WHERE n.nspname IN ('public','private') AND NOT EXISTS (
         SELECT FROM pg_depend WHERE classid='pg_class'::regclass AND objid=c.oid AND deptype='e'))
     OR EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid
       WHERE n.nspname IN ('public','private') AND NOT EXISTS (
         SELECT FROM pg_depend WHERE classid='pg_proc'::regclass AND objid=p.oid AND deptype='e'))
  THEN RAISE EXCEPTION 'Требуется новый пустой проект Supabase PostgreSQL 17'; END IF;
END $prepare$;
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated, service_role;
