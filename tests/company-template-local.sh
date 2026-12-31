#!/usr/bin/env bash
# PostgreSQL 17 only. Both source and destination are disposable, no TCP.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -n "${RABOTA_PG_BIN:-}" ]]; then export PATH="$RABOTA_PG_BIN:$PATH"; fi
unset PGSERVICE PGHOSTADDR PGOPTIONS
export PGHOST="$(mktemp -d /tmp/rabota-template.XXXXXXXX)" PGUSER=postgres PGPORT=5432 PGDATABASE=postgres
cleanup() {
  pg_ctl -D "$PGHOST/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf -- "$PGHOST"
}
trap cleanup EXIT
initdb -D "$PGHOST/data" --auth-local=trust --auth-host=reject --username=postgres \
  --no-locale --encoding=UTF8 >/dev/null
pg_ctl -D "$PGHOST/data" -l "$PGHOST/postgres.log" -o "-k $PGHOST -h '' -p 5432" -w start >/dev/null
query() { psql -X -qAt -v ON_ERROR_STOP=1 "$@"; }
reject() { if "$@" >/dev/null 2>&1; then echo "Unexpected success: $1" >&2; exit 1; fi; }
query <<'SQL'
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz);
CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,created_at timestamptz DEFAULT now(),not_after timestamptz);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE RETURN current_setting('request.jwt.claim.sub',true)::uuid;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE
  RETURN jsonb_build_object('iss',current_setting('request.jwt.claim.iss',true),
    'session_id',current_setting('request.jwt.claim.session_id',true));
SQL
createdb -T postgres empty_crm
query <<'SQL'
CREATE SCHEMA private;
CREATE TABLE public.other_application(secret text DEFAULT 'must_not_export');
CREATE TABLE public.rabota_members(user_id uuid PRIMARY KEY REFERENCES auth.users, role text, active boolean,
  master_name text,email text,activated_at timestamptz,blocked_at timestamptz,archived_at timestamptz,
  staff_sessions_revoked_at timestamptz);
ALTER TABLE public.rabota_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY read_own ON public.rabota_members FOR SELECT TO authenticated USING(user_id=auth.uid());
GRANT SELECT(user_id) ON public.rabota_members TO authenticated;
COMMENT ON TABLE public.rabota_members IS 'must_not_export';
CREATE TABLE public.rabota_orders(id serial PRIMARY KEY, client text);
ALTER TABLE public.rabota_orders ENABLE ROW LEVEL SECURITY;
CREATE INDEX unusual_index ON public.rabota_orders(client);
GRANT USAGE ON SEQUENCE public.rabota_orders_id_seq TO authenticated;
CREATE TABLE public.rabota_cashbook_entries(id uuid);
ALTER TABLE public.rabota_cashbook_entries ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.rabota_cash_collections(id uuid);
ALTER TABLE public.rabota_cash_collections ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.rabota_finance_operations(id uuid);
ALTER TABLE public.rabota_finance_operations ENABLE ROW LEVEL SECURITY;
CREATE TABLE private.rabota_staff_audit(member_user_id uuid,actor_id uuid,action text,changes jsonb);
CREATE TABLE private.rabota_payment_opening(id uuid);
CREATE TABLE private.rabota_payment_actions(id uuid);
CREATE TABLE private.rabota_order_money_events(id uuid);
CREATE TABLE private.rabota_wallet_journal(id uuid);
CREATE TABLE private.rabota_payroll_baseline(id uuid);
CREATE TABLE private.rabota_payroll_earnings_v3(id uuid);
CREATE TABLE private.rabota_payment_gate(singleton boolean DEFAULT true);
CREATE TABLE private.rabota_wallet_config(master_id uuid REFERENCES public.rabota_members);
CREATE TABLE private.rabota_payroll_policy_v3(master_user_id uuid REFERENCES public.rabota_members,activated_at timestamptz,
  approved_by uuid,backup_reference text,rate numeric,bonus numeric);
CREATE TABLE private.rabota_access_keys(key text PRIMARY KEY, kind text, requires text[]);
CREATE TABLE private.rabota_business_settings_versions(section text,revision integer,settings jsonb);
CREATE TABLE private.rabota_payment_categories(name text,advertising boolean,ordinal int);
CREATE UNIQUE INDEX rabota_label ON private.rabota_payment_categories(name) WHERE ordinal>0;
CREATE FUNCTION private.rabota_access_v1(uuid) RETURNS boolean LANGUAGE sql RETURN true;
CREATE FUNCTION public.rabota_access_v1(uuid) RETURNS boolean LANGUAGE sql RETURN private.rabota_access_v1($1);
CREATE FUNCTION public.rabota_staff_invite(uuid,text,text,text,text,text,text[],text[],uuid)
  RETURNS boolean LANGUAGE sql RETURN false;
GRANT EXECUTE ON FUNCTION private.rabota_access_v1(uuid), public.rabota_access_v1(uuid),
  public.rabota_staff_invite(uuid,text,text,text,text,text,text[],text[],uuid) TO authenticated;
CREATE FUNCTION private.rabota_push_new_assignment() RETURNS trigger LANGUAGE plpgsql
  AS $$ BEGIN RAISE EXCEPTION 'must_not_export'; END $$;
CREATE TRIGGER rabota_push_event_webhook AFTER UPDATE ON public.rabota_orders
  FOR EACH ROW EXECUTE FUNCTION private.rabota_push_new_assignment();
CREATE FUNCTION public.rabota_internal_push_secrets() RETURNS text LANGUAGE sql RETURN 'must_not_export';
GRANT EXECUTE ON FUNCTION public.rabota_internal_push_secrets() TO service_role;
INSERT INTO public.rabota_orders(client) VALUES('must_not_export');
INSERT INTO private.rabota_business_settings_versions VALUES('pricing',2,'{"value":"must_not_export"}');
SQL
# Exercise real validators and the access catalogue, without importing
# migrations which assume an existing employee or a financial history.
sed -n '/^CREATE OR REPLACE FUNCTION private.rabota_staff_session_valid/,/^);/p' \
  sql/20261220011030_rabota_personal_access.sql | query
sed -n '/^CREATE FUNCTION private.rabota_access_catalog()/,/^\$json\$::jsonb \$catalog\$;/p' \
  sql/20261220011030_rabota_personal_access.sql | query
sed -n '/^CREATE FUNCTION private.rabota_settings_field_valid/,/^  private.rabota_business_settings_valid(text,jsonb) FROM PUBLIC/p' \
  sql/20261204103500_rabota_business_settings.sql | query
for migration in sql/20261211133000_rabota_booking_schedule.sql sql/20261211140000_rabota_travel_tariffs.sql \
    sql/20261214100100_rabota_services.sql; do
  sed -n '/^ALTER FUNCTION private.rabota_business_settings_valid(text,jsonb)/,/^  FROM PUBLIC, anon, authenticated, service_role;/p' \
    "$migration" | query
done
sed -n '/^CREATE FUNCTION private.rabota_payment_category_sync()/,/^ FOR EACH ROW WHEN(NEW.section=/p' \
  sql/20261220220020_rabota_payment_actions.sql | query
template="$PGHOST/company.sql"
node scripts/company-template.cjs "$template"
[[ "$(stat -c %a "$template")" == 600 ]]
reject grep -E 'must_not_export|other_application|rabota_push_event_webhook|rabota_internal_push_secrets' "$template"
reject node scripts/company-template.cjs "$template"
query -c "CREATE FUNCTION private.rabota_unsafe() RETURNS text LANGUAGE sql RETURN 'https://test.invalid'"
reject node scripts/company-template.cjs "$PGHOST/unsafe.sql"
[[ ! -e "$PGHOST/unsafe.sql" ]]
reject query -f "$template"
export PGDATABASE=empty_crm
query -c 'INSERT INTO auth.users(id) VALUES(gen_random_uuid())'
reject query -f "$template"
query -c 'DELETE FROM auth.users'
query -c 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO authenticated,anon'
query -f "$template" >/dev/null
createdb --template=empty_crm combined_setup
RABOTA_COMPANY_ORIGIN=https://new.example.test RABOTA_COMPANY_SUPABASE_URL=https://bbbbbbbbbbbbbbbbbbbb.supabase.co \
 RABOTA_COMPANY_PUBLISHABLE_KEY=sb_publishable_zzzzzzzzzzzzzzzzzzzzzzz RABOTA_COMPANY_BACKUP_REFERENCE=fixture \
 node scripts/company-slot.cjs "$PGHOST/offline"
query -d combined_setup -f "$PGHOST/offline/install.sql"
reject query -d combined_setup -f "$PGHOST/offline/install.sql"
[[ "$(query -d combined_setup -c "SELECT company_backup_reference FROM private.rabota_company")" = fixture ]]
reject query -f "$template"
[[ "$(query <<'SQL'
SELECT NOT EXISTS(SELECT FROM public.rabota_orders)
  AND nextval('public.rabota_orders_id_seq')=1
  AND to_regclass('public.unusual_index') IS NOT NULL
  AND EXISTS(SELECT FROM pg_policies WHERE tablename='rabota_members' AND policyname='read_own')
  AND has_column_privilege('authenticated','public.rabota_members','user_id','SELECT')
  AND NOT has_column_privilege('authenticated','public.rabota_members','email','SELECT')
  AND NOT has_column_privilege('anon','public.rabota_members','user_id','SELECT')
  AND has_sequence_privilege('authenticated','public.rabota_orders_id_seq','USAGE')
  AND NOT has_function_privilege('anon','public.rabota_access_v1(uuid)','EXECUTE')
  AND EXISTS(SELECT FROM private.rabota_access_keys WHERE key='orders.accept' AND requires @> ARRAY['orders.enabled','orders.full'])
  AND (SELECT count(*) FROM private.rabota_business_settings_versions)=6;
SQL
)" == t ]]
query <<'SQL' >/dev/null
SET rabota.company_origin='https://company.example.invalid';
SET rabota.company_ref='aaaaaaaaaaaaaaaaaaaa';
SELECT set_config('rabota.company_control_hash',encode(sha256(convert_to(repeat('a',64),'UTF8')),'hex'),false);
\i sql/company-instance/20261231022200_rabota_company_onboarding.sql
SQL
migration=sql/company-template/activate-wallet.sql
reject query -f "$migration"
reject query -c "SET rabota.company_backup_reference='   '" -f "$migration"
query -c "SET rabota.company_backup_reference='synthetic-backup'" -f "$migration"
query <<'SQL' >/dev/null
CREATE FUNCTION public.test_reject(stmt text,expected text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE=expected THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'Missing expected error %',expected;
END $$;
CREATE FUNCTION public.test_bind_error(expected text) RETURNS void LANGUAGE sql
  RETURN public.test_reject($q$SELECT public.rabota_company_wallet_v1('00000000-0000-4000-8000-000000000002')$q$,expected);
INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
  ('00000000-0000-4000-8000-000000000001','owner@example.invalid',now()),
  ('00000000-0000-4000-8000-000000000002','first@example.invalid',now()),
  ('00000000-0000-4000-8000-000000000003','second@example.invalid',now()),
  ('00000000-0000-4000-8000-000000000004','manager@example.invalid',now());
INSERT INTO auth.sessions(id,user_id) SELECT id,id FROM auth.users;
SET ROLE anon;
SELECT public.test_bind_error('42501');
SELECT set_config('request.headers',jsonb_build_object('x-rabota-control',repeat('a',64))::text,false);
SELECT public.rabota_company_admin_v1('https://company.example.invalid','invite',0,
  gen_random_uuid(),'Test','owner@example.invalid',repeat('c',64));
SET ROLE authenticated;
SET request.jwt.claim.iss='https://aaaaaaaaaaaaaaaaaaaa.supabase.co/auth/v1';
SET request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
SET request.jwt.claim.session_id='00000000-0000-4000-8000-000000000001';
SELECT public.test_bind_error('42501');
SELECT public.rabota_company_claim_v1(repeat('c',64));
SELECT public.test_reject('SELECT company_backup_reference FROM private.rabota_company','42501');
SELECT public.test_reject('SELECT private.rabota_company_wallet_empty()','42501');
SELECT public.test_reject('SELECT public.rabota_company_wallet_v1(NULL)','22023');
RESET ROLE;
INSERT INTO public.rabota_members(user_id,role,active) VALUES
  ('00000000-0000-4000-8000-000000000002','master',false),
  ('00000000-0000-4000-8000-000000000003','master',true),
  ('00000000-0000-4000-8000-000000000004','manager',true);
SELECT public.test_reject('INSERT INTO public.rabota_orders DEFAULT VALUES','PT409');
SET ROLE authenticated;
SELECT public.test_bind_error('PT409');
SET request.jwt.claim.sub='00000000-0000-4000-8000-000000000004';
SET request.jwt.claim.session_id='00000000-0000-4000-8000-000000000004';
SELECT public.test_bind_error('42501');
SET request.jwt.claim.sub='00000000-0000-4000-8000-000000000003';
SET request.jwt.claim.session_id='00000000-0000-4000-8000-000000000003';
SELECT public.test_bind_error('42501');
SET request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
SELECT public.test_bind_error('42501');
SET request.jwt.claim.session_id='00000000-0000-4000-8000-000000000001';
SET request.jwt.claim.iss='https://bbbbbbbbbbbbbbbbbbbb.supabase.co/auth/v1';
SELECT public.test_bind_error('42501');
SET request.jwt.claim.iss='https://aaaaaaaaaaaaaaaaaaaa.supabase.co/auth/v1';
RESET ROLE;
UPDATE public.rabota_members SET active=true WHERE role='master';
UPDATE public.rabota_members SET staff_sessions_revoked_at=now() WHERE role='owner';
SELECT public.test_bind_error('42501');
UPDATE public.rabota_members SET staff_sessions_revoked_at=NULL, blocked_at=now() WHERE role='owner';
SELECT public.test_bind_error('42501');
UPDATE public.rabota_members SET blocked_at=NULL WHERE role='owner';
UPDATE auth.users SET email_confirmed_at=NULL WHERE id=auth.uid();
SELECT public.test_bind_error('42501');
UPDATE auth.users SET email_confirmed_at=now(),email='new@example.invalid' WHERE id=auth.uid();

-- Simulate an out-of-band historical import, separately from the insert guard.
SELECT public.test_reject('INSERT INTO public.rabota_finance_operations DEFAULT VALUES','PT409');
SELECT public.test_reject($q$UPDATE private.rabota_business_settings_versions SET settings='{}' WHERE section='payroll'$q$,'PT409');
BEGIN;
ALTER TABLE public.rabota_orders DISABLE TRIGGER rabota_company_require_wallet;
INSERT INTO public.rabota_orders DEFAULT VALUES;
ALTER TABLE public.rabota_orders ENABLE TRIGGER rabota_company_require_wallet;
SET LOCAL ROLE authenticated;
SELECT public.test_bind_error('PT409');
ROLLBACK;
BEGIN;
ALTER TABLE private.rabota_payment_opening DISABLE TRIGGER rabota_company_require_wallet;
INSERT INTO private.rabota_payment_opening DEFAULT VALUES;
SET LOCAL ROLE authenticated;
SELECT public.test_bind_error('PT409');
ROLLBACK;
BEGIN;
ALTER TABLE private.rabota_business_settings_versions DISABLE TRIGGER rabota_company_require_wallet;
UPDATE private.rabota_business_settings_versions SET settings='{"ratePercent":40,"bonus":0}' WHERE section='payroll';
SET LOCAL ROLE authenticated;
SELECT public.test_bind_error('PT409');
ROLLBACK;
-- Force the second write to fail. The payroll policy must roll back with it.
BEGIN;
ALTER TABLE private.rabota_wallet_config ADD CHECK (false);
SET LOCAL ROLE authenticated;
SELECT public.test_bind_error('23514');
RESET ROLE;
DO $$ BEGIN
  IF EXISTS(SELECT FROM private.rabota_payroll_policy_v3) THEN RAISE EXCEPTION 'Partial wallet binding'; END IF;
END $$;
ROLLBACK;
SQL

owner="SET ROLE authenticated;
  SET request.jwt.claim.iss='https://aaaaaaaaaaaaaaaaaaaa.supabase.co/auth/v1';
  SET request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
  SET request.jwt.claim.session_id='00000000-0000-4000-8000-000000000001';"
bind_first="SELECT public.rabota_company_wallet_v1('00000000-0000-4000-8000-000000000002')->>'master_id'"
bind_other="SELECT public.rabota_company_wallet_v1('00000000-0000-4000-8000-000000000003')"
PGAPPNAME=wallet_winner query -c "BEGIN; $owner $bind_first; SELECT pg_sleep(1); COMMIT" >/dev/null &
pid=$!
for _ in {1..100}; do
  ready="$(query -c "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE application_name='wallet_winner' AND wait_event='PgSleep')")"
  if [[ "$ready" == t ]]; then break; fi
  sleep .02
done
[[ "$ready" == t ]]
query -c "$owner SELECT public.test_reject(\$q\$$bind_other\$q\$,'PT409')" >/dev/null
wait "$pid"
query -c 'INSERT INTO public.rabota_orders DEFAULT VALUES'
[[ "$(query -c "$owner $bind_first")" == 00000000-0000-4000-8000-000000000002 ]]
[[ "$(query -c "SELECT count(*) FROM private.rabota_wallet_config w JOIN private.rabota_payroll_policy_v3 p
    ON w.master_id=p.master_user_id WHERE p.rate=0.5 AND p.bonus=1500 AND p.backup_reference='synthetic-backup'
    AND p.approved_by='00000000-0000-4000-8000-000000000001'")" == 1 ]]
echo 'PASS: isolated template, ACL/RLS, defaults, onboarding, owner-only wallet, order guard, concurrency and replay'
