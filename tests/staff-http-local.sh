#!/usr/bin/env bash
# Real Supabase Auth and PostgREST against a disposable, loopback-only CRM database.
set -euo pipefail
cd "$(dirname "$0")/.."

snapshot_dir="${1:?Pass the local path of qa/staging from the pinned QA checkpoint listed in TESTING.md}"
test -r "$snapshot_dir/schema.sql" && test -r "$snapshot_dir/seed.sql"
# This snapshot is schema-only and uses synthetic fixtures. Refuse changed inputs.
printf '%s  %s\n' \
  308e7d95562f8e1083c4f3bdda39cf984227efaca75a154583a79ab276f2e406 "$snapshot_dir/schema.sql" \
  2cf8c7f8ae989c92a1a4c6e74fe9c87b93e3c0ab5554ef829db9990ea3f56bf4 "$snapshot_dir/seed.sql" \
  | sha256sum --check --quiet

if [[ -n "${RABOTA_PG_BIN:-}" ]]; then export PATH="$RABOTA_PG_BIN:$PATH"; fi
auth_bin="$(command -v "${RABOTA_AUTH_BIN:-auth}")"
rest_bin="$(command -v "${RABOTA_POSTGREST_BIN:-postgrest}")"
auth_migrations="${RABOTA_AUTH_MIGRATIONS:-$(dirname "$auth_bin")/migrations}"
test -d "$auth_migrations"

cluster="$(mktemp -d /tmp/rabota-staff-http.XXXXXXXX)"
auth_pid= rest_pid= smtp_pid=
cleanup() {
  for pid in "$auth_pid" "$rest_pid" "$smtp_pid"; do
    if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  done
  pg_ctl -D "$cluster/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf -- "$cluster"
}
trap cleanup EXIT

export RABOTA_STAFF_HTTP_DIRECTORY="$cluster"
export RABOTA_STAFF_HTTP_AUTH_PORT=54213 RABOTA_STAFF_HTTP_REST_PORT=54214 RABOTA_STAFF_HTTP_SMTP_PORT=54215
export RABOTA_STAFF_HTTP_DB_PORT=54212 RABOTA_STAFF_HTTP_JWT_SECRET="$(openssl rand -hex 32)"
pg_port="$RABOTA_STAFF_HTTP_DB_PORT"
db_name=rabota_qa_rehearsal
password="$(openssl rand -hex 24)"
printf '%s\n' "$password" >"$cluster/password"
export RABOTA_STAFF_HTTP_DB_PASSWORD="$password"
initdb -D "$cluster/data" --username=postgres --locale=C.utf8 --encoding=UTF8 \
  --auth=scram-sha-256 --pwfile="$cluster/password" >/dev/null
pg_ctl -D "$cluster/data" -l "$cluster/db.log" \
  -o "-k $cluster -h 127.0.0.1 -p $pg_port" -w start >/dev/null

db() {
  env -i PATH="$PATH" PGPASSWORD="$password" \
    psql -X -q -h "$cluster" -p "$pg_port" -U postgres -d "$db_name" -v ON_ERROR_STOP=1 "$@"
}
db -d postgres -v "test_password=$password" <<'SQL'
CREATE DATABASE rabota_qa_rehearsal;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD :'test_password';
GRANT anon, authenticated, service_role TO authenticator;
SQL
db <<'SQL'
CREATE SCHEMA auth;
CREATE SCHEMA extensions;
CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
SQL

auth_url="http://127.0.0.1:$RABOTA_STAFF_HTTP_AUTH_PORT"
auth_command=(env -i PATH="$PATH" API_EXTERNAL_URL="$auth_url" GOTRUE_SITE_URL="$auth_url"
  GOTRUE_API_HOST=127.0.0.1 GOTRUE_API_PORT="$RABOTA_STAFF_HTTP_AUTH_PORT" GOTRUE_DB_DRIVER=postgres
  GOTRUE_DB_DATABASE_URL="postgres://postgres:$password@127.0.0.1:$pg_port/$db_name?sslmode=disable&search_path=auth%2Cpublic"
  GOTRUE_DB_MIGRATIONS_PATH="$auth_migrations" GOTRUE_JWT_SECRET="$RABOTA_STAFF_HTTP_JWT_SECRET"
  GOTRUE_JWT_ADMIN_ROLES=service_role GOTRUE_JWT_AUD=authenticated GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated
  GOTRUE_EXTERNAL_EMAIL_ENABLED=true GOTRUE_MAILER_AUTOCONFIRM=false
  GOTRUE_SMTP_HOST=127.0.0.1 GOTRUE_SMTP_PORT="$RABOTA_STAFF_HTTP_SMTP_PORT"
  GOTRUE_SMTP_ADMIN_EMAIL=admin@rabota-qa.example GOTRUE_SMTP_SENDER_NAME=CRM-QA "$auth_bin")
"${auth_command[@]}" migrate >"$cluster/auth.log" 2>&1 || { echo 'Local Auth migrations failed' >&2; exit 1; }
db -c 'GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role'
{ printf "%s\n" "SET rabota.qa_project_ref = 'local-rabota-qa';"; cat "$snapshot_dir/schema.sql"; } | db

db <<'SQL'
INSERT INTO auth.users (id,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) VALUES
  ('a2000000-0000-4000-8000-000000000001','owner@rabota-qa.example',now(),
   '{"rabota_qa_fixture":true}','{"full_name":"Владелец QA"}'),
  ('a2000000-0000-4000-8000-000000000002','manager@rabota-qa.example',now(),
   '{"rabota_qa_fixture":true}','{"full_name":"Менеджер QA"}'),
  ('a2000000-0000-4000-8000-000000000003','master@rabota-qa.example',now(),
   '{"rabota_qa_fixture":true}','{"full_name":"Рауль QA"}');
SQL
db -f "$snapshot_dir/seed.sql"

baseline_migrations=(sql/20261128165448_rabota_active_master_notifications.sql
  sql/20261203225100_rabota_module_visibility.sql sql/20261203231548_rabota_optional_module_visibility.sql
  sql/20261204100000_rabota_hidden_leads_access.sql sql/20261204100100_rabota_ai_settings.sql
  sql/20261204100200_rabota_hidden_order_writes.sql sql/20261204100300_rabota_order_lead_link_access.sql
  sql/20261204103500_rabota_business_settings.sql sql/20261204103600_rabota_settings_reschedule_duration.sql
  sql/20261204105100_rabota_growth_create.sql)
staff_migrations=(sql/20261204110000_rabota_staff_lifecycle.sql sql/20261204110100_rabota_staff_access.sql
  sql/20261204110200_rabota_staff_payroll.sql)
for migration in "${baseline_migrations[@]}"; do
  db -f "$migration"
done
before_history="$(node tests/staff-http-local.cjs fingerprint)"
for migration in "${staff_migrations[@]}"; do
  db -f "$migration"
done
after_history="$(node tests/staff-http-local.cjs fingerprint)"
if [[ "$before_history" != "$after_history" ]]; then
  echo 'Staff migrations changed historical orders or ledgers' >&2
  exit 1
fi
echo 'PASS: historical order and ledger fingerprints across all three staff migrations'

db -f tests/sql/staff-access.sql
for migration in sql/20261205194000_rabota_manager_payroll.sql sql/20261205213000_rabota_helper_role.sql \
  sql/20261211133000_rabota_booking_schedule.sql sql/20261211140000_rabota_travel_tariffs.sql \
  sql/20261213163000_rabota_reminders.sql sql/20261214100100_rabota_services.sql \
  sql/20261214100200_rabota_diagnostic_payroll.sql sql/20261214100300_rabota_diagnostic_reminders.sql; do
  db -f "$migration"
done
node tests/staff-http-local.cjs smtp &
smtp_pid=$!
"${auth_command[@]}" serve >>"$cluster/auth.log" 2>&1 &
auth_pid=$!
env -i PATH="$PATH" PGRST_SERVER_HOST=127.0.0.1 PGRST_SERVER_PORT="$RABOTA_STAFF_HTTP_REST_PORT" \
  PGRST_DB_URI="postgres://authenticator:$password@127.0.0.1:$pg_port/$db_name?sslmode=disable" \
  PGRST_DB_SCHEMAS=public PGRST_DB_ANON_ROLE=anon PGRST_JWT_SECRET="$RABOTA_STAFF_HTTP_JWT_SECRET" \
  "$rest_bin" >"$cluster/rest.log" 2>&1 &
rest_pid=$!
node tests/staff-http-local.cjs verify
