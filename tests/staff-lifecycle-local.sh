#!/usr/bin/env bash
# Requires PostgreSQL 17 executables. Runs only an isolated synthetic database.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -n "${RABOTA_PG_BIN:-}" ]]; then
  export PATH="$RABOTA_PG_BIN:$PATH"
fi

db_dir="$(mktemp -d /tmp/rabota-staff-db.XXXXXXXX)"
cleanup() {
  pg_ctl -D "$db_dir/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf -- "$db_dir"
}
trap cleanup EXIT

initdb -D "$db_dir/data" --auth=trust --username=rabota_staff_test \
  --locale=C.utf8 --encoding=UTF8 >/dev/null
pg_ctl -D "$db_dir/data" -l "$db_dir/postgres.log" -o "-k $db_dir -h '' -p 5432" -w start >/dev/null
psql -X -q -h "$db_dir" -p 5432 -U rabota_staff_test -d postgres \
  -v ON_ERROR_STOP=1 -f tests/sql/staff-lifecycle.sql
