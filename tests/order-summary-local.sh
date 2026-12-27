#!/usr/bin/env bash
# Only a fresh, private PostgreSQL 17 cluster on a Unix socket. No project credentials.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -n "${RABOTA_PG_BIN:-}" ]]; then
  export PATH="$RABOTA_PG_BIN:$PATH"
fi
unset PGHOSTADDR PGSERVICE PGOPTIONS
cluster="$(mktemp -d /tmp/rabota-summary-db.XXXXXXXX)"
cleanup() {
  pg_ctl -D "$cluster/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf -- "$cluster"
}
trap cleanup EXIT
initdb -D "$cluster/data" --auth=trust --username=postgres --locale=C --encoding=UTF8 >/dev/null
if ! pg_ctl -D "$cluster/data" -l "$cluster/postgres.log" -o "-k $cluster -h '' -p 5432" -w start >/dev/null; then
  cat "$cluster/postgres.log" >&2
  exit 1
fi
db() {
  psql -X -qAt -h "$cluster" -p 5432 -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"
}

db <<'SQL'
SET plpgsql.check_asserts = on;
SELECT version();
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
CREATE ROLE outsider;
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA public, auth TO authenticated, anon;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
CREATE TABLE public.rabota_orders (
  id uuid PRIMARY KEY,
  updated_at timestamptz,
  assigned_user_id uuid NOT NULL,
  private_field text NOT NULL DEFAULT 'must never be returned'
);
ALTER TABLE public.rabota_orders ENABLE ROW LEVEL SECURITY;
GRANT SELECT (id, updated_at) ON public.rabota_orders TO authenticated;
CREATE POLICY own_orders ON public.rabota_orders FOR SELECT TO authenticated
  USING (assigned_user_id = (SELECT auth.uid()));
CREATE POLICY manager_orders ON public.rabota_orders FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = 'eeeeeeee-0000-4000-8000-000000000003'::uuid);
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, service_role;
\i sql/20261227224930_rabota_order_summary_v1.sql

DO $$
DECLARE
  fn CONSTANT regprocedure := 'public.rabota_order_summary_v1()'::regprocedure;
BEGIN
  ASSERT (SELECT provolatile = 's' AND NOT prosecdef AND 'search_path=""' = ANY(proconfig)
          FROM pg_proc WHERE oid = fn);
  ASSERT has_function_privilege('authenticated', fn, 'EXECUTE');
  ASSERT NOT has_function_privilege('anon', fn, 'EXECUTE');
  ASSERT NOT has_function_privilege('outsider', fn, 'EXECUTE');
  ASSERT NOT has_function_privilege('service_role', fn, 'EXECUTE');
END;
$$;

-- A missing subject must not yield even an empty summary.
SET ROLE authenticated;
DO $$
BEGIN
  PERFORM public.rabota_order_summary_v1();
  RAISE EXCEPTION 'missing actor accepted';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END;
$$;
RESET ROLE;

INSERT INTO public.rabota_orders (id,updated_at,assigned_user_id) VALUES
  ('00000000-0000-4000-8000-000000000002', '2026-12-28T09:02:03.001002Z', 'eeeeeeee-0000-4000-8000-000000000002'),
  ('00000000-0000-4000-8000-000000000001', '2026-12-27T11:15:16.123456+03:00', 'eeeeeeee-0000-4000-8000-000000000001');
SET ROLE authenticated;
SET TIME ZONE 'America/New_York';
SET request.jwt.claim.sub = 'eeeeeeee-0000-4000-8000-000000000003';
BEGIN READ ONLY;
DO $$
DECLARE
  s jsonb := public.rabota_order_summary_v1();
BEGIN
  ASSERT s - ARRAY['actor','total','version','as_of','recent'] = '{}'::jsonb;
  ASSERT (s->>'actor')::uuid = auth.uid();
  ASSERT (s->>'as_of')::timestamptz = statement_timestamp();
  ASSERT s->'total' = '2'::jsonb;
  -- Independently calculated SHA-256 over sorted UUID@UTC-microseconds pairs.
  ASSERT s->>'version' = '7dd8f57472c51dac23b2200f1e4e1da33e7c61cc6c7087621fec103e3dc41540';
  ASSERT s->'recent' = '[
    {"id":"00000000-0000-4000-8000-000000000002","updated_at":"2026-12-28T09:02:03.001002+00:00"},
    {"id":"00000000-0000-4000-8000-000000000001","updated_at":"2026-12-27T08:15:16.123456+00:00"}
  ]'::jsonb;
END;
$$;
COMMIT;
SET request.jwt.claim.sub = 'eeeeeeee-0000-4000-8000-000000000004';
DO $$
DECLARE s jsonb := public.rabota_order_summary_v1();
BEGIN
  ASSERT (s->>'actor')::uuid = auth.uid();
  ASSERT s->'total' = '0'::jsonb AND s->'recent' = '[]'::jsonb;
  ASSERT s->>'version' = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
END;
$$;
SET request.jwt.claim.sub = 'eeeeeeee-0000-4000-8000-000000000001';
SELECT (public.rabota_order_summary_v1() - 'as_of')::text AS before_hidden \gset
RESET ROLE;
UPDATE public.rabota_orders SET updated_at = updated_at + interval '1 microsecond'
 WHERE id = '00000000-0000-4000-8000-000000000002';
SET ROLE authenticated;
SELECT 1 / ((public.rabota_order_summary_v1() - 'as_of') = :'before_hidden'::jsonb)::int;
DO $$
DECLARE s jsonb := public.rabota_order_summary_v1();
BEGIN
  ASSERT s->'total' = '1'::jsonb AND jsonb_array_length(s->'recent') = 1;
  ASSERT s#>>'{recent,0,id}' = '00000000-0000-4000-8000-000000000001';
  ASSERT s->>'version' = '4c714266e2f276876084a80472b64efc2139b0c58001e8e7704b1071dab5a29d';
END;
$$;
SET request.jwt.claim.sub = 'eeeeeeee-0000-4000-8000-000000000003';
DO $$
BEGIN
  ASSERT public.rabota_order_summary_v1()->>'version' <> '7dd8f57472c51dac23b2200f1e4e1da33e7c61cc6c7087621fec103e3dc41540';
END;
$$;
RESET ROLE;
-- Swap revisions between IDs without changing total or the maximum timestamp.
UPDATE public.rabota_orders SET updated_at = CASE WHEN id = '00000000-0000-4000-8000-000000000001'
  THEN '2026-12-28T09:02:03.001002Z'::timestamptz ELSE '2026-12-27T11:15:16.123456+03:00'::timestamptz END;
SET ROLE authenticated;
DO $$
DECLARE s jsonb := public.rabota_order_summary_v1();
BEGIN
  ASSERT s->'total' = '2'::jsonb;
  ASSERT s#>>'{recent,0,id}' = '00000000-0000-4000-8000-000000000001';
  ASSERT s->>'version' <> '7dd8f57472c51dac23b2200f1e4e1da33e7c61cc6c7087621fec103e3dc41540';
END;
$$;
RESET ROLE;
DELETE FROM public.rabota_orders WHERE id = '00000000-0000-4000-8000-000000000002';
SET ROLE authenticated;
DO $$
DECLARE s jsonb := public.rabota_order_summary_v1();
BEGIN
  ASSERT s->'total' = '1'::jsonb AND jsonb_array_length(s->'recent') = 1;
  ASSERT s->>'version' <> '4c714266e2f276876084a80472b64efc2139b0c58001e8e7704b1071dab5a29d';
END;
$$;
RESET ROLE;
UPDATE public.rabota_orders SET updated_at = NULL;
SET ROLE authenticated;
DO $$
DECLARE s jsonb := public.rabota_order_summary_v1();
BEGIN
  ASSERT s->>'version' = '6a6f5871a22574042e56fb14da66f5ccb0ed5b543ac681a114c884372829b6da';
  ASSERT s#>'{recent,0,updated_at}' = 'null'::jsonb;
END;
$$;
RESET ROLE;
ALTER TABLE public.rabota_orders DISABLE ROW LEVEL SECURITY;
SET ROLE authenticated;
DO $$
BEGIN
  PERFORM public.rabota_order_summary_v1();
  RAISE EXCEPTION 'RLS bypass accepted';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END;
$$;
RESET ROLE;
ALTER TABLE public.rabota_orders ENABLE ROW LEVEL SECURITY;
SQL

# Rehearse restore and compatibility in a second database on this temporary socket.
pg_dump -h "$cluster" -p 5432 -U postgres -Fc -f "$cluster/fixture.dump" postgres
createdb -h "$cluster" -p 5432 -U postgres recovered
pg_restore -h "$cluster" -p 5432 -U postgres --exit-on-error -d recovered "$cluster/fixture.dump"
psql -X -qAt -h "$cluster" -p 5432 -U postgres -d recovered -v ON_ERROR_STOP=1 <<'SQL'
SET plpgsql.check_asserts = on;
SET ROLE authenticated;
SET request.jwt.claim.sub = 'eeeeeeee-0000-4000-8000-000000000001';
DO $$
BEGIN
  ASSERT public.rabota_order_summary_v1()->>'version' = '6a6f5871a22574042e56fb14da66f5ccb0ed5b543ac681a114c884372829b6da';
  ASSERT NOT has_function_privilege('anon','public.rabota_order_summary_v1()','EXECUTE');
END;
$$;
RESET ROLE;
DROP FUNCTION public.rabota_order_summary_v1();
SET ROLE authenticated;
SELECT 1 / ((SELECT count(id) FROM public.rabota_orders) = 1)::int;
RESET ROLE;
\i sql/20261227224930_rabota_order_summary_v1.sql
SET ROLE authenticated;
SELECT 1 / ((public.rabota_order_summary_v1()->>'total')::int = 1)::int;
\echo restored RLS, legacy reads and reinstallation passed
SQL

db <<'SQL'
TRUNCATE public.rabota_orders;

CREATE FUNCTION public.check_summary_size(expected integer) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  started timestamptz := clock_timestamp();
  s jsonb := public.rabota_order_summary_v1();
  elapsed numeric := extract(epoch FROM clock_timestamp() - started) * 1000;
BEGIN
  ASSERT s->'total' = to_jsonb(expected);
  ASSERT s->>'version' ~ '^[0-9a-f]{64}$';
  ASSERT jsonb_array_length(s->'recent') = least(expected, 8);
  FOR pos IN 0..least(expected, 8)-1 LOOP
    ASSERT (s->'recent'->pos->>'id')::uuid = lpad((expected-pos)::text,32,'0')::uuid;
  END LOOP;
  RETURN format('%s rows / %s ms / %s bytes',expected,round(elapsed,2),octet_length(s::text));
END;
$$;
SQL

previous=0
for size in 0 1 100 999 1000 1001 10000 10001 99999 100000 100001 1000000; do
  db -v size="$size" -v previous="$previous" <<'SQL'
SET plpgsql.check_asserts = on;
INSERT INTO public.rabota_orders (id,updated_at,assigned_user_id)
SELECT lpad(i::text,32,'0')::uuid, CASE WHEN i > 1 THEN
  '2026-01-01T00:00:00Z'::timestamptz + (i / 2) * interval '1 second' END,
  'eeeeeeee-0000-4000-8000-000000000001'::uuid
FROM generate_series(:previous + 1, :size) AS g(i);
ANALYZE public.rabota_orders;
SET ROLE authenticated;
SET request.jwt.claim.sub = 'eeeeeeee-0000-4000-8000-000000000001';
BEGIN READ ONLY;
SELECT public.check_summary_size(:size);
COMMIT;
SQL
  previous="$size"
done

db <<'SQL'
-- Synthetic comparison only. The migration makes no changes to any order table or index.
CREATE INDEX synthetic_recent ON public.rabota_orders (updated_at DESC NULLS LAST, id DESC);
ANALYZE public.rabota_orders;
SET plpgsql.check_asserts = on;
SET ROLE authenticated;
SET request.jwt.claim.sub = 'eeeeeeee-0000-4000-8000-000000000001';
EXPLAIN (COSTS OFF) SELECT id, updated_at FROM public.rabota_orders
  ORDER BY updated_at DESC NULLS LAST, id DESC LIMIT 8;
SELECT 'with synthetic recent index / ' || public.check_summary_size(1000000);
\echo order summary tests passed
SQL
