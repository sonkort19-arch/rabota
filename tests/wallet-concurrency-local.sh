#!/usr/bin/env bash
# PGDATABASE must be a local, disposable CRM fixture with access-seed,
# personal_access and wallet installed. No connections to the source during
# cloning. Only the private test clone receives committed operations.
set -euo pipefail
[[ "${PGHOST:-}" == /* && "${PGDATABASE:-}" =~ ^[a-zA-Z0-9_]+$ && -z "${PGSERVICE:-}" && -z "${PGHOSTADDR:-}" ]] ||
  { echo 'Set PGHOST to the local socket directory and PGDATABASE to an isolated CRM fixture.' >&2; exit 1; }
fixture_psql() {
  psql -X -qAt -h "$PGHOST" -d "$PGDATABASE" -v ON_ERROR_STOP=1 "$@"
}
[[ "$(fixture_psql -c "select inet_server_addr() is null and
  (select count(*)=6 from auth.users) and
  (select count(*)=6 from public.rabota_members where full_name like 'QA _') and
  not exists(select from private.rabota_wallet_journal) and
  not exists(select from public.rabota_orders)")" == t ]] ||
  { echo 'Unexpected CRM fixture.' >&2; exit 1; }
clone="rabota_wallet_race_${BASHPID}"
createdb -h "$PGHOST" --template="$PGDATABASE" "$clone"
export PGDATABASE="$clone"
cleanup_wallet_clone() {
  wait || true
  dropdb -h "$PGHOST" "$clone"
}
trap cleanup_wallet_clone EXIT
wait_wallet_lock() {
  for ((attempt=0;attempt<80;attempt++)); do
    if [[ "$(fixture_psql -c "select exists(select from pg_stat_activity where datname=current_database()
        and application_name='wallet_race_first' and wait_event='PgSleep')")" == t ]]; then return 0; fi
    sleep 0.025
  done
  echo 'Missing in-flight transaction.' >&2
  exit 1
}
wallet_actor() {
  local key="00000000-0000-4000-8000-00000000000$1"
  printf "set local role authenticated; set local request.jwt.claims='{\"sub\":\"%s\",\"session_id\":\"%s\"}';" "$key" "$key"
}
owner="$(wallet_actor 1)"
master="$(wallet_actor 2)"
manager="$(wallet_actor 3)"
recipient='00000000-0000-4000-8000-000000000003'
fixture_psql -c "begin; $owner
select public.rabota_set_access_v1('$recipient',1,'{\"wallet.enabled\":true,\"wallet.receive\":true}',gen_random_uuid());
select public.rabota_wallet_act_v1('expense',
 '{\"amount\":3500000,\"allocation\":\"master\",\"payer\":\"company\",\"method\":\"cash\",\"purpose\":\"QA\"}',gen_random_uuid());
commit;" >/dev/null
payload="$(fixture_psql -c "select jsonb_build_object('amount',3500000,'revision',max(id)) from private.rabota_wallet_journal")"

# Two requests with different IDs cannot reserve the same balance twice.
PGAPPNAME=wallet_race_first fixture_psql -c "begin; $master
  select public.rabota_wallet_act_v1('send','$payload',gen_random_uuid());
  select pg_sleep(1); commit;" >/dev/null &
winner=$!
wait_wallet_lock
fixture_psql -c "begin; $master
  do \$\$ begin perform public.rabota_wallet_act_v1('send','$payload',gen_random_uuid());
    raise exception 'Duplicate submission';
    exception when check_violation then null; end \$\$; commit;"
wait "$winner"
decision="$(fixture_psql -c "select jsonb_build_object('id',id,'amount',amount,'cash',2000000)
  from private.rabota_wallet_transfers where status='pending'")"
[[ -n "$decision" ]]

# A concurrent revocation locks the employee row. A stale page cannot accept
# a transfer after the revocation commits.
PGAPPNAME=wallet_race_first fixture_psql -c "begin; $owner
  select public.rabota_set_access_v1('$recipient',2,'{\"wallet.enabled\":false}',gen_random_uuid());
  select pg_sleep(1); commit;" >/dev/null &
winner=$!
wait_wallet_lock
fixture_psql -c "begin; $manager
  do \$\$ begin perform public.rabota_wallet_act_v1('receive','$decision',gen_random_uuid());
    raise exception 'Revoked grant was honored';
    exception when insufficient_privilege then null; end \$\$; commit;"
wait "$winner"
fixture_psql -c "begin; $owner
  select public.rabota_set_access_v1('$recipient',3,'{\"wallet.enabled\":true,\"wallet.receive\":true}',gen_random_uuid());
  commit;" >/dev/null

# An authorized manager wins, the owner loses. Retrying the winner after a
# lost response must produce the existing receipt and no second posting.
req='00000000-0000-4000-8000-000000000200'
PGAPPNAME=wallet_race_first fixture_psql -c "begin; $manager
  select public.rabota_wallet_act_v1('receive','$decision','$req');
  select pg_sleep(1); commit;" >/dev/null &
winner=$!
wait_wallet_lock
fixture_psql -c "begin; $owner
  do \$\$ begin perform public.rabota_wallet_act_v1('receive','$decision',gen_random_uuid());
    raise exception 'Duplicate confirmation';
    exception when serialization_failure then null; end \$\$; commit;"
wait "$winner"
[[ "$(fixture_psql -c "begin; $manager
  select public.rabota_wallet_request_v1('$req')=public.rabota_wallet_act_v1('receive','$decision','$req');
  commit;")" == t ]]
[[ "$(fixture_psql -c "select (select count(*)=1 and bool_and(receiver_id='$recipient'
  and status='confirmed' and cash=2000000 and card=1500000) from private.rabota_wallet_transfers)
  and (select sum(delta)=0 and count(*) filter(where kind='transfer')=1 from private.rabota_wallet_journal)
  and (select count(*)=1 from private.rabota_wallet_requests where action='receive')")" == t ]]
echo 'OK: concurrent send, access revocation, two recipients and response recovery.'
