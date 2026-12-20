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
