#!/usr/bin/env bash
# Requires an empty schema-only CRM template with stubbed auth.users and
# auth.sessions. Never run with real subscriptions, external workers or Vault.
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
  { echo 'Refusing to modify a non-empty or connected template.' >&2; exit 1; }
clone="rabota_wallet_qa_${BASHPID}"
createdb -h "$PGHOST" --template="$PGDATABASE" "$clone"
trap 'dropdb -h "$PGHOST" --maintenance-db=postgres "$clone"' EXIT
export PGDATABASE="$clone"
fixture_psql -c 'grant usage,select on sequence public.rabota_order_number_seq to authenticated'
for file in access-seed wallet-settings; do
  fixture_psql -f "tests/sql/$file.sql"
done
# Exercise failed-install recovery before the successful atomic cutover.
node scripts/wallet-migration.cjs | sed 's/^COMMIT;$/ROLLBACK;/' | fixture_psql >/dev/null
[[ "$(fixture_psql -c "select to_regclass('private.rabota_wallet_journal') is null
  and to_regprocedure('public.rabota_access_v1(uuid)') is null
  and not exists(select from pg_attribute where attrelid='public.rabota_members'::regclass
    and attname='access_api' and not attisdropped)")" == t ]]
node scripts/wallet-migration.cjs | fixture_psql >/dev/null
for suite in personal-access wallet-security wallet-cutover wallet order-money; do
  fixture_psql -f "tests/sql/$suite.sql" >/dev/null
  echo "PASS: $suite"
done
bash tests/wallet-concurrency-local.sh
