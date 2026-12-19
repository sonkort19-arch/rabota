#!/usr/bin/env bash
# Socket-only PostgreSQL. Optional PostgREST listens on loopback with synthetic JWTs.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -n "${RABOTA_PG_BIN:-}" ]]; then export PATH="$RABOTA_PG_BIN:$PATH"; fi
cluster="$(mktemp -d /tmp/rabota-prospects.XXXXXXXX)"
cleanup() {
  pg_ctl -D "$cluster/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf -- "$cluster"
}
trap cleanup EXIT
initdb --no-sync -D "$cluster/data" --auth=trust --username=postgres --locale=C --encoding=UTF8 >/dev/null
pg_ctl -D "$cluster/data" -l "$cluster/log" -o "-k $cluster -h '' -p 5432" -w start >/dev/null || { cat "$cluster/log"; exit 1; }
db() { psql -X -Atq -h "$cluster" -p 5432 -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
db -f tests/sql/prospect-fixture.sql
for file in sql/*_rabota_prospect_*.sql; do
  if [[ "$file" == *_prospect_push.sql ]]; then
    db -f tests/sql/prospect-push-fixture.sql
  fi
  db -f "$file"
done
db -c 'DO $$ BEGIN ASSERT (SELECT fingerprint FROM private.pre_migration)=private.fixture_fingerprint(); END $$;'
echo 'PASS: historical orders, lead links and receipts unchanged'
for scenario in access core report push; do
  file="tests/sql/prospect-$scenario.sql"
  db -f "$file"
done
# Two real sessions, distinct JWT subjects. Wait for the first transaction to
# finish its write without committing before issuing the conflicting command.
owner='00000000-0000-0000-0000-000000000001'
manager='00000000-0000-0000-0000-000000000002'
as_owner="SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='$owner';"
as_manager="SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='$manager';"
check_race() {
  local winner="$1" competitor="$2" expected="$3" first
  PGAPPNAME=prospect_winner db -c "BEGIN; $as_owner $winner; SELECT pg_sleep(1.5); COMMIT;" \
    >"$cluster/winner.log" 2>&1 &
  first=$!
  for ((n=0; n<50; n++)); do
    if [[ "$(db -c "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE application_name='prospect_winner' AND wait_event='PgSleep')")" == t ]]; then
      break
    fi
    sleep 0.05
  done
  if [[ "$n" == 50 ]]; then cat "$cluster/winner.log"; return 1; fi
  if db -v VERBOSITY=verbose -c "BEGIN; $as_manager $competitor; COMMIT;" >"$cluster/competitor.log" 2>&1; then
    echo 'Concurrent duplicate was accepted' >&2
    return 1
  fi
  wait "$first" || { cat "$cluster/winner.log"; return 1; }
  grep -Fq "$expected" "$cluster/competitor.log" || { cat "$cluster/competitor.log"; return 1; }
}
create="SELECT public.rabota_prospect_write(jsonb_build_object('action','create',
 'source','website','request_id',gen_random_uuid(),'next_date',current_date+3,'phone',"
check_race "${create}'8(000)000-00-01'))" "${create}'+70000000001'))" 23505
[[ "$(db -c "SELECT count(*) FROM private.rabota_prospects")" == 1 ]]
id="$(db -c 'SELECT id FROM private.rabota_prospects')"
lock="SELECT public.rabota_prospect_write(jsonb_build_object('action','lock','id','$id',
 'request_id',gen_random_uuid(),'version',1,'channel',"
check_race "${lock}'call'))" "${lock}'whatsapp'))" 55P03
[[ "$(db -c "SELECT locked_by FROM private.rabota_prospects")" == "$owner" ]]
old="$(db -c 'SELECT lock_id FROM private.rabota_prospects')"
db -c "UPDATE private.rabota_prospects SET locked_until=clock_timestamp()-interval '1 second';"
db -c "BEGIN; $as_manager ${lock}'whatsapp')); COMMIT;" >/dev/null
db -c "BEGIN; $as_owner SELECT public.rabota_prospect_write(jsonb_build_object('action','release',
 'id','$id','version',1,'lock_id','$old','request_id',gen_random_uuid())); COMMIT;" >/dev/null
[[ "$(db -c "SELECT locked_by FROM private.rabota_prospects")" == "$manager" ]]
echo 'PASS: concurrent duplicate and contact lock rejected, expiry enforced, late unlock harmless'

if [[ -n "${RABOTA_POSTGREST_BIN:-}" ]]; then
  db -c "UPDATE private.rabota_prospects SET locked_until=clock_timestamp()-interval '1 second';"
  db -c "BEGIN; $as_owner SELECT public.rabota_prospect_write(jsonb_build_object('action','archive',
    'id','$id','version',1,'request_id',gen_random_uuid())); COMMIT;" >/dev/null
  PGHOST="$cluster" node tests/prospects-http-local.cjs
fi
