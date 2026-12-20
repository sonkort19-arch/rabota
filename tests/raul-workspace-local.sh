#!/usr/bin/env bash
# PGDATABASE must be a local, empty pre-wallet CRM schema with synthetic Auth.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "${PGHOST:-}" == /* && "${PGDATABASE:-}" =~ ^[a-zA-Z0-9_]+$ && -z "${PGSERVICE:-}" && -z "${PGHOSTADDR:-}" ]] ||
  { echo 'A local socket and a disposable schema-only template are required.' >&2; exit 1; }
fixture_psql() {
  psql -X -qAt -h "$PGHOST" -d "$PGDATABASE" -v ON_ERROR_STOP=1 "$@"
}
[[ "$(fixture_psql -c "select inet_server_addr() is null and
  not exists(select from auth.users) and not exists(select from auth.sessions)
  and not exists(select from public.rabota_orders) and not exists(select from public.rabota_members)
  and not exists(select from public.rabota_push_subscriptions)
  and not exists(select from private.rabota_prospect_devices)
  and not exists(select from pg_extension where extname in ('pg_cron','pg_net','supabase_vault'))
  and to_regclass('private.rabota_wallet_journal') is null")" == t ]] ||
  { echo 'An empty, isolated schema is required.' >&2; exit 1; }
clone="rabota_raul_qa_${BASHPID}"
createdb -h "$PGHOST" --template="$PGDATABASE" "$clone"
trap 'dropdb -h "$PGHOST" --maintenance-db=postgres "$clone"' EXIT
export PGDATABASE="$clone"
fixture_psql -c 'grant usage,select on sequence public.rabota_order_number_seq to authenticated'
for file in access-seed wallet-settings; do
  fixture_psql -f "tests/sql/$file.sql"
done
node scripts/wallet-migration.cjs | fixture_psql >/dev/null
fixture_psql <<'SQL'
INSERT INTO private.rabota_manager_rules(member_id,revision,threshold1,threshold2,fee1,fee2,fee3,minimum,first_day,request_id)
VALUES('00000000-0000-4000-8000-000000000003',1,15000,25000,250,500,700,15000,20,gen_random_uuid());
SQL
node scripts/raul-migration.cjs | sed 's/^COMMIT;$/ROLLBACK;/' | fixture_psql >/dev/null
[[ "$(fixture_psql -c "select not exists(select from private.rabota_access_overrides)
  and to_regprocedure('public.rabota_raul_archive_v1()') is null")" == t ]]
node scripts/raul-migration.cjs | fixture_psql >/dev/null
fixture_psql -f sql/20261220030150_rabota_raul_workspace.sql
for file in tests/sql/raul-*.sql; do
  fixture_psql -f "$file" >/dev/null
  echo "PASS: $file"
done

# Check the actual one-time portrait binding in the candidate migration, then
# roll back the synthetic history and run the independent personal ACL matrix.
portraits=sql/20261220191000_rabota_order_portraits.sql
{
  echo 'BEGIN;'
  cat <<'SQL'
CREATE SCHEMA IF NOT EXISTS vault;
CREATE TABLE IF NOT EXISTS vault.decrypted_secrets(name text,decrypted_secret text,created_at timestamptz);
DO $$ BEGIN IF EXISTS(SELECT FROM vault.decrypted_secrets) THEN RAISE EXCEPTION 'Unexpected webhook settings'; END IF; END $$;
INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,radiators,created_at)
  SELECT 'Old '||n,'QA 2',date '2026-10-15'+n,time '11:00','В работе',9000,5,
    timestamptz '2026-11-08T03:15:44Z'+(n-22)*interval '1 second'
  FROM generate_series(1,26) n;
SQL
  sed '/^BEGIN;$/d;/^COMMIT;$/d' "$portraits"
  cat <<'SQL'
DO $$ BEGIN
 IF (SELECT count(*) FROM private.rabota_portrait_legacy)<>21
   OR (SELECT count(*) FROM public.rabota_orders WHERE created_by IS NULL)<>26
   OR EXISTS(SELECT FROM private.rabota_portrait_legacy l JOIN public.rabota_orders o ON o.id=l.order_id
     WHERE o.created_at>=timestamptz '2026-11-08T03:15:44Z'
     OR l.member_id<>'00000000-0000-4000-8000-000000000001') THEN
   RAISE EXCEPTION 'Unexpected historical portrait assignments';
 END IF;
END $$;
ROLLBACK;
SQL
} | fixture_psql >/dev/null
fixture_psql -f "$portraits" >/dev/null
fixture_psql -f tests/sql/portraits.sql >/dev/null
echo 'PASS: historical portrait binding, rollback and tests/sql/portraits.sql'
