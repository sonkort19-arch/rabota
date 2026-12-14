#!/usr/bin/env bash
# Run with RABOTA_ORDER_SOURCES_HTTP_TEST=tests/order-sources-http-local.sh bash tests/payroll-v3-local.sh
# Reuse only that suite's disposable Unix-socket cluster. No external auth or data.
set -euo pipefail
[[ ${PGHOST:-} =~ ^/tmp/rabota-payroll-v3-pg\.[[:alnum:]]{8}$ && -S "$PGHOST/.s.PGSQL.5432" ]]
export PGPORT=5432 PGUSER=postgres PGDATABASE=postgres
unset PGHOSTADDR PGSERVICE
[[ "$(psql -XAtqc 'SHOW data_directory')" == "$PGHOST/data" ]]
psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE authenticator LOGIN NOINHERIT;
GRANT anon, authenticated TO authenticator;
-- The SQL fixture sets request.jwt.claim.sub directly. PostgREST sets request.jwt.claims.
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
 AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
SQL
node tests/order-sources-http-local.cjs
