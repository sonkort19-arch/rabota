-- Read-only projection. Keep event dates and attribution independent of the
-- original inquiry, using the same payment authority as rabota_order_sources_v1.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = '';

CREATE FUNCTION private.rabota_prospect_report()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := auth.uid();
BEGIN
  IF actor IS NULL OR private.rabota_my_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Отчёт доступен только владельцу' USING ERRCODE = '42501';
  END IF;

  RETURN (
    WITH inquiries AS MATERIALIZED (
      SELECT i.id,i.prospect_id,i.source,i.created_at,i.created_by,i.is_repeat,i.status,i.mode,
             coalesce(nullif(btrim(p.name),''),p.phone) AS client,
             CASE WHEN i.status='active'
               THEN private.rabota_prospect_due(i.mode,i.next_date,i.next_time) END AS due_at,
             CASE WHEN i.status='active'
               THEN private.rabota_prospect_overdue(i.next_date,i.next_time) END AS overdue_at
        FROM private.rabota_prospect_inquiries i
        JOIN private.rabota_prospects p ON p.id=i.prospect_id
        WHERE p.archived_at IS NULL
    )
    SELECT jsonb_build_object(
      'role','owner','user_id',actor,'as_of',statement_timestamp(),
      'staff',coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'id',m.user_id,'name',coalesce(nullif(btrim(m.full_name),''),nullif(btrim(m.master_name),''),
            CASE m.role WHEN 'owner' THEN 'Владелец' WHEN 'master' THEN 'Мастер' ELSE 'Менеджер' END)
        ) ORDER BY m.full_name,m.user_id)
        FROM public.rabota_members m WHERE m.role IN ('owner','master','manager')
      ),'[]'::jsonb),
      'inquiries',coalesce((SELECT jsonb_agg(i ORDER BY i.created_at DESC,i.id) FROM inquiries i),'[]'::jsonb),
      'events',coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'id',e.id::text,'inquiry_id',e.inquiry_id,'created_at',e.created_at,'actor_id',e.actor_id,
          'action',e.action,'reason',e.reason,'call_attempt',e.call_attempt
        ) ORDER BY e.created_at DESC,e.id)
        FROM private.rabota_prospect_events e JOIN inquiries i ON i.id=e.inquiry_id
        WHERE e.call_attempt OR e.action IN ('decline','unreachable')
      ),'[]'::jsonb),
      'orders',coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'id',l.order_id,'inquiry_id',l.inquiry_id,'created_by',l.created_by,'created_at',o.created_at,
          'status',o.status,'cancelled_at',coalesce(f.refunded_at,l.cancelled_at),
          'paid_at',r.paid_at,'amount',r.amount
        ) ORDER BY l.created_at DESC,l.order_id)
        FROM private.rabota_prospect_orders l JOIN inquiries i ON i.id=l.inquiry_id
        LEFT JOIN public.rabota_orders o ON o.id=l.order_id
        LEFT JOIN private.rabota_payroll_refunds_v3 f ON f.order_id=l.order_id
        LEFT JOIN private.rabota_accounting_receipts_v1(NULL::uuid) r
          ON r.order_id=l.order_id AND o.status='Выполнен' AND f.order_id IS NULL
      ),'[]'::jsonb)
    )
  );
END;
$$;

CREATE FUNCTION public.rabota_prospect_report()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
RETURN private.rabota_prospect_report();

REVOKE ALL ON FUNCTION private.rabota_prospect_report(),public.rabota_prospect_report()
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_prospect_report(),public.rabota_prospect_report()
  TO authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;

-- Disable the projection after rolling back the shell by revoking EXECUTE on
-- both functions from authenticated. No writes or changes to payroll/receipts.
