#!/usr/bin/env bash
# PGHOST=/path/to/socket RABOTA_PAYMENT_TEMPLATE=empty_crm bash tests/payments-local.sh
# Same empty, pre-wallet, schema-only fixture with stub Auth as raul-workspace-local.sh.
# No active sessions on that template during createdb. All writes go to a new clone.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -n "${RABOTA_PG_BIN:-}" ]]; then export PATH="$RABOTA_PG_BIN:$PATH"; fi
template="${RABOTA_PAYMENT_TEMPLATE:-${PGDATABASE:-}}"
[[ "${PGHOST:-}" =~ ^/[a-zA-Z0-9._/-]+$ && "$template" =~ ^[a-zA-Z0-9_]+$ &&
   -z "${PGSERVICE:-}" && -z "${PGHOSTADDR:-}" ]] ||
  { echo 'A local PostgreSQL socket and an isolated pre-wallet CRM template are required.' >&2; exit 1; }

check_empty_template() {
  [[ "$(psql -X -qAt -h "$PGHOST" -d "$1" -v ON_ERROR_STOP=1 -c "
    SELECT inet_server_addr() IS NULL
      AND NOT EXISTS(SELECT FROM auth.users)
      AND NOT EXISTS(SELECT FROM auth.sessions)
      AND NOT EXISTS(SELECT FROM public.rabota_members)
      AND NOT EXISTS(SELECT FROM public.rabota_orders)
      AND NOT EXISTS(SELECT FROM public.rabota_finance_operations)
      AND NOT EXISTS(SELECT FROM public.rabota_cashbook_entries)
      AND NOT EXISTS(SELECT FROM public.rabota_push_subscriptions)
      AND NOT EXISTS(SELECT FROM private.rabota_prospect_devices)
      AND NOT EXISTS(SELECT FROM private.rabota_prospects)
      AND NOT EXISTS(SELECT FROM pg_extension WHERE extname IN ('pg_net','pg_cron','supabase_vault'))
      AND to_regclass('vault.decrypted_secrets') IS NULL
      AND to_regclass('private.rabota_wallet_journal') IS NULL
      AND to_regclass('private.rabota_payment_opening') IS NULL")" == t ]] ||
    { echo 'Refusing a nonempty, connected, or incompatible template.' >&2; exit 1; }
}
check_empty_template "$template"
clone="rabota_payments_qa_${BASHPID}_${RANDOM}"
createdb -h "$PGHOST" --maintenance-db=postgres --template="$template" "$clone"
cleanup_payments_test() {
  wait || true
  dropdb -h "$PGHOST" --maintenance-db=postgres "$clone"
}
trap cleanup_payments_test EXIT
check_empty_template "$clone"
payments_psql() {
  psql -X -qAt -h "$PGHOST" -d "$clone" -v ON_ERROR_STOP=1 "$@"
}
payments_psql -c 'GRANT USAGE,SELECT ON SEQUENCE public.rabota_order_number_seq TO authenticated'
payments_psql -f tests/sql/access-seed.sql -f tests/sql/wallet-settings.sql
node scripts/wallet-migration.cjs | payments_psql >/dev/null
payments_psql <<'SQL'
CREATE SCHEMA IF NOT EXISTS vault;
CREATE TABLE vault.decrypted_secrets(name text,decrypted_secret text,created_at timestamptz);
INSERT INTO private.rabota_manager_rules(member_id,revision,threshold1,threshold2,fee1,fee2,fee3,minimum,first_day,request_id)
VALUES('00000000-0000-4000-8000-000000000003',1,15000,25000,250,500,700,15000,20,gen_random_uuid());
SQL
node scripts/raul-migration.cjs | payments_psql >/dev/null
payments_psql <<'SQL'
-- Same 26 synthetic unpaid orders as the historical portrait fixture.
INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,radiators,created_at)
  SELECT 'Old '||n,'QA 2',date '2026-10-15'+n,time '11:00','В работе',9000,5,
    timestamptz '2026-11-08T03:15:44Z'+(n-22)*interval '1 second'
  FROM generate_series(1,26) n;
SQL
payments_psql -f sql/20261220191000_rabota_order_portraits.sql >/dev/null

# Verify that a failed install leaves the earlier CRM fully available.
node scripts/payments-migration.cjs | sed 's/^COMMIT;$/ROLLBACK;/' | payments_psql >/dev/null
[[ "$(payments_psql -c "SELECT to_regclass('private.rabota_payment_opening') IS NULL
    AND to_regprocedure('public.rabota_payments_v1()') IS NULL
    AND to_regprocedure('public.rabota_payment_action_v1(text,uuid,jsonb)') IS NULL
    AND (SELECT count(*)=26 AND NOT bool_or(paid) FROM public.rabota_orders)")" == t ]]
node scripts/payments-migration.cjs | payments_psql >/dev/null
node scripts/opening-migration.cjs | sed 's/^COMMIT;$/ROLLBACK;/' | payments_psql >/dev/null
[[ "$(payments_psql -c "SELECT to_regclass('private.rabota_payroll_baseline') IS NULL")" == t ]]
node scripts/opening-migration.cjs | payments_psql >/dev/null
node scripts/earn-migration.cjs | sed 's/^COMMIT;$/ROLLBACK;/' | payments_psql >/dev/null
[[ "$(payments_psql -c "SELECT to_regclass('private.rabota_prior_receipts') IS NULL")" == t ]]
node scripts/earn-migration.cjs | payments_psql >/dev/null
for suite in tests/sql/payment-*.sql tests/sql/opening-*.sql tests/sql/earn-*.sql; do
  payments_psql -f "$suite" >/dev/null
  echo "PASS: $suite"
done

# Cross-RPC concurrency. Hold the first transaction after its write. A
# second session may see the previous snapshot, but must fail at commit.
owner='00000000-0000-4000-8000-000000000001'
actor="SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claims='{\"sub\":\"$owner\",\"session_id\":\"$owner\"}';"
payments_conflict() {
  local winner="$1" competitor="$2" expected="$3" winner_pid result attempt
  PGAPPNAME=payments_local_winner payments_psql -c "BEGIN; $actor $winner; SELECT pg_sleep(1.2); COMMIT;" >/dev/null &
  winner_pid=$!
  for ((attempt=0;attempt<80;attempt++)); do
    if [[ "$(payments_psql -c "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database()
        AND application_name='payments_local_winner' AND wait_event='PgSleep')")" == t ]]; then break; fi
    sleep 0.025
  done
  [[ "$attempt" != 80 ]] || { echo 'No in-flight payment.' >&2; exit 1; }
  if result="$(payments_psql -v VERBOSITY=verbose -c "BEGIN; $actor $competitor; COMMIT;" 2>&1)"; then
    echo 'Unexpected success of conflicting payment.' >&2; exit 1
  fi
  wait "$winner_pid"
  [[ "$result" == *"$expected"* ]] || { echo "$result" >&2; exit 1; }
}
start="SELECT public.rabota_payment_action_v1('start',gen_random_uuid(),jsonb_build_object(
    'cash',10000,'card',5000,'version',public.rabota_payments_v1()->>'version'))"
payments_conflict "SELECT public.rabota_cashbook_record_v1('income',340.72,NULL,'card','QA',gen_random_uuid())" "$start" PT409
[[ "$(payments_psql -c 'SELECT count(*) FROM private.rabota_payment_opening')" == 0 ]]
payments_psql -c "BEGIN; $actor $start; COMMIT;" >/dev/null
payments_conflict "SELECT public.rabota_payment_action_v1('withdraw',gen_random_uuid(),jsonb_build_object(
    'cash',8000,'card',0,'date',(now() AT TIME ZONE 'Europe/Moscow')::date))" \
  "SELECT public.rabota_record_expense_v2(80,'QA',gen_random_uuid(),'cash')" 23514
[[ "$(payments_psql -c "SELECT private.rabota_payments_stock() @> '{\"cash\":2000,\"card\":5000}'::jsonb
    AND NOT EXISTS(SELECT FROM public.rabota_finance_operations)
    AND (SELECT count(*)=1 FROM private.rabota_payment_actions)")" == t ]]
echo 'PASS: rollback, stale opening and competing cash operations'
