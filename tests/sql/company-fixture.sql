-- Only for disposable PostgreSQL clusters created by tests/companies-local.sh.
\set ON_ERROR_STOP on
\i tests/sql/paid-guard-fixture.sql
\i tests/sql/master-provisioning-fixture.sql
TRUNCATE auth.users,public.rabota_orders,public.rabota_members,public.rabota_cash_collections,public.rabota_finance_operations;
ALTER TABLE public.rabota_members ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.rabota_members ADD CHECK(role IN ('owner','manager','master'));
CREATE FUNCTION public.rabota_request_access() RETURNS boolean LANGUAGE sql AS 'SELECT false';
\i sql/20261203225100_rabota_module_visibility.sql
\i sql/20261203231548_rabota_optional_module_visibility.sql
\i sql/20261204110000_rabota_staff_lifecycle.sql
CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL,created_at timestamptz DEFAULT now(),not_after timestamptz);
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE
RETURN jsonb_build_object('session_id',current_setting('request.jwt.claim.session_id',true),
  'iss',current_setting('request.jwt.claim.iss',true));
\i :session_check
REVOKE USAGE ON SCHEMA private FROM PUBLIC,anon,authenticated;
SET rabota.company_origin=:'origin';
SET rabota.company_ref=:'ref';
SELECT set_config('rabota.company_control_hash',encode(sha256(convert_to(repeat(:'letter',64),'UTF8')),'hex'),false);
\i sql/company-instance/20261231022200_rabota_company_onboarding.sql
CREATE FUNCTION public.test_check(ok boolean,reason text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION '%',reason; END IF;
END $$;
CREATE FUNCTION public.test_error(stmt text,expected text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE=expected THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'Missing expected error %',expected;
END $$;
INSERT INTO auth.users VALUES
  ('00000000-0000-4000-8000-000000000001','owner@example.test',NULL),
  ('00000000-0000-4000-8000-000000000002','worker@example.test',now());
INSERT INTO auth.sessions(id,user_id) SELECT id,id FROM auth.users;
