#!/usr/bin/env bash
# Synthetic PostgreSQL 17 only. Never accept a database URL from the caller.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -n "${RABOTA_PG_BIN:-}" ]]; then export PATH="$RABOTA_PG_BIN:$PATH"; fi
unset PGHOSTADDR PGSERVICE PGOPTIONS
tmp="$(mktemp -d /tmp/rabota-companies.XXXXXXXX)"
cleanup() {
  pg_ctl -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT
initdb -D "$tmp/data" --auth=trust --username=postgres --locale=C --encoding=UTF8 >/dev/null
pg_ctl -D "$tmp/data" -l "$tmp/log" -o "-k $tmp -h '' -p 5432" -w start >/dev/null
export PGHOST="$tmp" PGUSER=postgres PGPORT=5432 PGDATABASE=postgres
sed -n '/^CREATE OR REPLACE FUNCTION private.rabota_staff_session_valid(/,/^);$/p' \
  sql/20261220011030_rabota_personal_access.sql > "$tmp/session.sql"
query(){ psql -X -qAt -v ON_ERROR_STOP=1 "$@"; }
for letter in a b; do
  createdb "company_$letter"
  query -d "company_$letter" -v session_check="$tmp/session.sql" -v "letter=$letter" \
    -v "origin=https://$letter.example.test" -v "ref=$(printf '%0.s'"$letter" {1..20})" \
    -f tests/sql/company-fixture.sql >/dev/null
done
export PGDATABASE=company_a
query -f tests/sql/company-invite.sql >/dev/null
claim(){
  query -c "SET ROLE authenticated;
    SET request.jwt.claim.iss='https://aaaaaaaaaaaaaaaaaaaa.supabase.co/auth/v1';
    SET request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
    SET request.jwt.claim.session_id='00000000-0000-4000-8000-000000000001';
    SELECT rabota_company_claim_v1(repeat('5',64))->>'role';" >"$tmp/$1" 2>&1 || grep -q 'Invalid invitation' "$tmp/$1"
}
claim one & pid=$!
claim two
wait "$pid"
[[ $(grep -hx 'owner' "$tmp/one" "$tmp/two" | wc -l) = 1 ]]
query -f tests/sql/company-active.sql >/dev/null
query -d company_b -c "SELECT test_check(NOT EXISTS(SELECT FROM public.rabota_orders) AND
  NOT EXISTS(SELECT FROM public.rabota_members) AND
  (SELECT revision=0 FROM private.rabota_company),'Pristine second workspace');
  SET ROLE authenticated;
  SET request.jwt.claim.iss='https://bbbbbbbbbbbbbbbbbbbb.supabase.co/auth/v1';
  SET request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
  SET request.jwt.claim.session_id='00000000-0000-4000-8000-000000000001';
  SELECT test_error(\$q\$SELECT rabota_company_claim_v1(repeat('5',64))\$q\$,'22023');
  SELECT test_error(\$q\$SELECT rabota_staff_list(0,200)\$q\$,'42501');" >/dev/null
if query -f sql/company-instance/20261231022200_rabota_company_onboarding.sql >"$tmp/restore" 2>&1; then exit 1; fi
grep -q 'fresh project' "$tmp/restore"
echo 'Two isolated company databases, owner activation race and staff lifecycle passed.'
