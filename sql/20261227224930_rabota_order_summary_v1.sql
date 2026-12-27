-- Version of the caller's visible order revisions. No customer or payment fields.
BEGIN;
SET LOCAL search_path = '';

CREATE FUNCTION public.rabota_order_summary_v1()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = ''
SET row_security = on
SET timezone = 'UTC'
AS $summary$
DECLARE
  actor_id CONSTANT uuid := auth.uid();
BEGIN
  IF actor_id IS NULL OR NOT pg_catalog.row_security_active('public.rabota_orders'::regclass) THEN
    RAISE EXCEPTION 'Нет доступа к сводке заказов' USING ERRCODE = '42501';
  END IF;

  -- Both projections share one MVCC snapshot and the same table policies.
  -- "recent" is a hint only. The client must verify the full digest after any patch.
  RETURN (
    SELECT jsonb_build_object(
      'actor', actor_id,
      'total', count(*),
      'version', encode(sha256(convert_to(coalesce(string_agg(
        o.id::text || '@' || coalesce(to_char(o.updated_at AT TIME ZONE 'UTC',
          'YYYYMMDDHH24MISSUS'), ''), ',' ORDER BY o.id
      ), ''), 'UTF8')), 'hex'),
      'as_of', statement_timestamp(),
      'recent', coalesce((
        SELECT jsonb_agg(to_jsonb(r) ORDER BY r.updated_at DESC NULLS LAST, r.id DESC)
        FROM (
          SELECT id, updated_at FROM public.rabota_orders
          ORDER BY updated_at DESC NULLS LAST, id DESC
          LIMIT 8
        ) AS r
      ), '[]'::jsonb)
    )
    FROM public.rabota_orders AS o
  );
END;
$summary$;

REVOKE ALL ON FUNCTION public.rabota_order_summary_v1() FROM PUBLIC, anon;
-- Supabase may grant function execution to service_role via default privileges.
DO $acl$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN
    REVOKE ALL ON FUNCTION public.rabota_order_summary_v1() FROM service_role;
  END IF;
END;
$acl$;
GRANT EXECUTE ON FUNCTION public.rabota_order_summary_v1() TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
