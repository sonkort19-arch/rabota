-- Discard any inherited Supabase defaults on the new CRM objects before
-- replaying explicit source ACLs, including column grants and sequence USAGE.
CREATE FUNCTION pg_temp.company_revoke(first_pass boolean) RETURNS void LANGUAGE plpgsql SET search_path='' AS $reset$
DECLARE obj record;
BEGIN
  FOR obj IN SELECT c.oid::regclass::text AS target, CASE c.relkind WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END AS kind
    FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
    WHERE n.nspname IN ('public','private') AND c.relname ~ '^rabota_' AND c.relkind IN ('r','v','S')
    UNION ALL SELECT p.oid::regprocedure::text,'FUNCTION'
    FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid
    WHERE n.nspname IN ('public','private') AND p.proname ~ '^rabota_'
  LOOP
    EXECUTE format('REVOKE ALL ON %s %s FROM PUBLIC, anon%s',obj.kind,obj.target,
      CASE WHEN first_pass THEN ', authenticated, service_role' ELSE '' END);
  END LOOP;
END $reset$;
SELECT pg_temp.company_revoke(true);
