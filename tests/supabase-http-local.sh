#!/usr/bin/env bash
# Run Supabase Auth and PostgREST with disposable PostgreSQL and fake accounts.
# Verified with Auth 2.187.0, its release migrations, PostgREST 14.5 and PostgreSQL 17.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -n "${RABOTA_PG_BIN:-}" ]]; then
  export PATH="$RABOTA_PG_BIN:$PATH"
fi

auth_bin="$(command -v "${RABOTA_AUTH_BIN:-auth}")"
rest_bin="$(command -v "${RABOTA_POSTGREST_BIN:-postgrest}")"
auth_migrations="${RABOTA_AUTH_MIGRATIONS:-$(dirname "$auth_bin")/migrations}"
test -d "$auth_migrations"

cluster="$(mktemp -d /tmp/rabota-supabase-http.XXXXXXXX)"
auth_pid=
rest_pid=
cleanup() {
  if [[ -n "$rest_pid" ]]; then kill "$rest_pid" 2>/dev/null || true; wait "$rest_pid" || true; fi
  if [[ -n "$auth_pid" ]]; then kill "$auth_pid" 2>/dev/null || true; wait "$auth_pid" || true; fi
  pg_ctl -D "$cluster/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf -- "$cluster"
}
trap cleanup EXIT

# Explicit loopback hosts and separate ports from the backup/restore suite.
pg_port=54182
auth_port=54183
rest_port=54184
export RABOTA_HTTP_AUTH_URL="http://127.0.0.1:$auth_port"
export RABOTA_HTTP_REST_URL="http://127.0.0.1:$rest_port"
export RABOTA_HTTP_SOCKET="$cluster"
export RABOTA_HTTP_DB_PORT="$pg_port"
export RABOTA_HTTP_JWT_SECRET="$(openssl rand -hex 32)"
password="$(openssl rand -hex 20)"
printf '%s\n' "$password" > "$cluster/password"
initdb -D "$cluster/data" --auth=scram-sha-256 --username=postgres \
  --pwfile="$cluster/password" --locale=C --encoding=UTF8 >/dev/null
pg_ctl -D "$cluster/data" -l "$cluster/db.log" \
  -o "-k $cluster -h 127.0.0.1 -p $pg_port" -w start >/dev/null
export RABOTA_HTTP_DB_PASSWORD="$password"
db() {
  env -i PATH="$PATH" PGPASSWORD="$password" \
    psql -X -q -h "$cluster" -p "$pg_port" -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"
}
db -f tests/sql/roles-stage3-fixture.sql -f sql/008-protect-paid-orders.sql -f sql/009-owner-only-salary-payout.sql
db -v "test_password=$password" <<'SQL'
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD :'test_password';
GRANT anon, authenticated, service_role TO authenticator;

CREATE TABLE public.rabota_order_notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recipient_id uuid NOT NULL REFERENCES public.rabota_members(user_id),
  order_id uuid NOT NULL REFERENCES public.rabota_orders(id),
  client_name text NOT NULL,
  visit_date date,
  visit_time time,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  sent_at timestamptz,
  delivery_error text
);
ALTER TABLE public.rabota_order_notifications ENABLE ROW LEVEL SECURITY;
GRANT SELECT, UPDATE (read_at) ON public.rabota_order_notifications TO authenticated;
-- The push test reads the actor's membership with their JWT. Match the QA
-- schema's self/owner SELECT policy, absent from the legacy payment fixture.
ALTER TABLE public.rabota_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY rabota_member_read_self_and_owner ON public.rabota_members
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT private.rabota_my_role()) = 'owner');
GRANT SELECT ON public.rabota_members TO authenticated;
GRANT SELECT ON public.rabota_members, public.rabota_orders TO service_role;
GRANT SELECT, UPDATE ON public.rabota_order_notifications TO service_role;
CREATE POLICY rabota_order_notifications_self_read ON public.rabota_order_notifications
  FOR SELECT TO authenticated USING (recipient_id = (SELECT auth.uid()));
CREATE POLICY rabota_order_notifications_self_mark_read ON public.rabota_order_notifications
  FOR UPDATE TO authenticated USING (recipient_id = (SELECT auth.uid()))
    WITH CHECK (recipient_id = (SELECT auth.uid()));

CREATE TABLE public.rabota_push_subscriptions (
  endpoint text PRIMARY KEY,
  subscription jsonb NOT NULL,
  user_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, UPDATE ON public.rabota_push_subscriptions TO service_role;
CREATE FUNCTION public.rabota_internal_push_secrets() RETURNS jsonb
LANGUAGE SQL AS $$
  SELECT '{"private_key": "synthetic-vapid", "webhook_secret": "synthetic-hook"}'::jsonb
$$;
REVOKE ALL ON FUNCTION public.rabota_internal_push_secrets() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rabota_internal_push_secrets() TO service_role;
SQL
db -f sql/20261128165448_rabota_active_master_notifications.sql

auth_command=(env -i PATH="$PATH" API_EXTERNAL_URL="$RABOTA_HTTP_AUTH_URL"
  GOTRUE_API_HOST=127.0.0.1 GOTRUE_API_PORT="$auth_port" \
  GOTRUE_SITE_URL="$RABOTA_HTTP_AUTH_URL" GOTRUE_DB_DRIVER=postgres \
  GOTRUE_DB_DATABASE_URL="postgres://postgres:$password@127.0.0.1:$pg_port/postgres?sslmode=disable&search_path=auth%2Cpublic" \
  GOTRUE_DB_MIGRATIONS_PATH="$auth_migrations" GOTRUE_JWT_SECRET="$RABOTA_HTTP_JWT_SECRET" \
  GOTRUE_JWT_ADMIN_ROLES=service_role GOTRUE_JWT_AUD=authenticated \
  GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated GOTRUE_EXTERNAL_EMAIL_ENABLED=true "$auth_bin")
if ! "${auth_command[@]}" migrate >"$cluster/auth.log" 2>&1; then
  tail -n 15 "$cluster/auth.log" >&2
  exit 1
fi
"${auth_command[@]}" serve >>"$cluster/auth.log" 2>&1 &
auth_pid=$!

env -i PATH="$PATH" PGRST_SERVER_HOST=127.0.0.1 PGRST_SERVER_PORT="$rest_port" \
  PGRST_DB_URI="postgres://authenticator:$password@127.0.0.1:$pg_port/postgres?sslmode=disable" \
  PGRST_DB_SCHEMAS=public PGRST_DB_ANON_ROLE=anon PGRST_JWT_SECRET="$RABOTA_HTTP_JWT_SECRET" \
  "$rest_bin" >"$cluster/rest.log" 2>&1 &
rest_pid=$!

if ! node tests/supabase-http-local.cjs; then
  tail -n 15 "$cluster/auth.log" "$cluster/rest.log" >&2
  exit 1
fi
