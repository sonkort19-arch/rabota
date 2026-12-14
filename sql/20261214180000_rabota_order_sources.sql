-- Source report. Do not infer a past cancellation from the creation or edit date.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = '';

-- Check the deployed order/receipt contract before installing a write trigger.
DO $preflight$
BEGIN
  PERFORM o.id,o.legacy_id,o.client_source,o.created_by,o.assigned_user_id,o.created_at,
          o.status,r.amount,r.paid_at,f.refunded_at
    FROM public.rabota_orders o
    LEFT JOIN private.rabota_accounting_receipts_v1(NULL::uuid) r ON r.order_id=o.id
    LEFT JOIN private.rabota_payroll_refunds_v3 f ON f.order_id=o.id LIMIT 0;
  PERFORM user_id,hidden_modules,shown_modules FROM public.rabota_module_visibility LIMIT 0;
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.rabota_orders'::regclass
      AND tgname='rabota_manager_creator_guard' AND tgenabled IN ('O','A'))
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.rabota_orders'::regclass)
     OR has_function_privilege('authenticated','private.rabota_accounting_receipts_v1(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'Проверьте авторство заказов и права на финансовые данные';
  END IF;
END
$preflight$;

-- One server timestamp for the latest ordinary cancellation. Refunds already
-- have an authoritative timestamp in the financial ledger. No historical UPDATE.
CREATE TABLE private.rabota_order_cancellations (
  order_id uuid PRIMARY KEY REFERENCES public.rabota_orders(id) ON DELETE CASCADE,
  cancelled_at timestamptz NOT NULL
);
ALTER TABLE private.rabota_order_cancellations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_order_cancellations FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.rabota_capture_order_cancellation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  -- The phone import can insert orders already cancelled long ago.
  IF TG_OP='INSERT' AND (NEW.legacy_id IS NOT NULL OR auth.uid() IS NULL) THEN RETURN NULL; END IF;
  IF TG_OP='UPDATE' AND OLD.status='Отменён' THEN RETURN NULL; END IF;
  IF EXISTS (SELECT FROM private.rabota_payroll_refunds_v3 WHERE order_id=NEW.id) THEN RETURN NULL; END IF;
  INSERT INTO private.rabota_order_cancellations(order_id,cancelled_at) VALUES(NEW.id,clock_timestamp())
    ON CONFLICT (order_id) DO UPDATE SET cancelled_at=excluded.cancelled_at;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.rabota_capture_order_cancellation()
  FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER rabota_capture_order_cancellation
  AFTER INSERT OR UPDATE OF status ON public.rabota_orders
  FOR EACH ROW WHEN (NEW.status='Отменён')
  EXECUTE FUNCTION private.rabota_capture_order_cancellation();

CREATE FUNCTION private.rabota_order_sources_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := auth.uid();
  actor_role text := private.rabota_my_role();
BEGIN
  -- Reports are opt-in for managers. Opening a standard card also requires Orders.
  IF actor IS NULL OR coalesce(actor_role,'') NOT IN ('owner','manager','master')
     OR (actor_role='manager' AND NOT EXISTS (
       SELECT FROM public.rabota_module_visibility v
       WHERE v.user_id=actor AND 'reports'=ANY(v.shown_modules)))
     OR (actor_role<>'owner' AND EXISTS (
       SELECT FROM public.rabota_module_visibility v
       WHERE v.user_id=actor AND v.hidden_modules && ARRAY['orders','reports'])) THEN
    RAISE EXCEPTION 'Нет доступа к отчёту по источникам' USING ERRCODE='42501';
  END IF;

  -- A single snapshot includes the full-payment projection used by payroll,
  -- never its fallback occurred_at or any cost, profit or customer details.
  RETURN (
    SELECT jsonb_build_object('role',actor_role,'user_id',actor,'orders',
      coalesce(jsonb_agg(jsonb_build_object(
        'id',o.id,'client_source',o.client_source,'created_at',o.created_at,'status',o.status,
        'paid_at',r.paid_at,'amount',r.amount,
        'cancelled_at',CASE WHEN o.status='Отменён' THEN coalesce(f.refunded_at,c.cancelled_at) END
      ) ORDER BY o.id),'[]'::jsonb))
    FROM public.rabota_orders o
    LEFT JOIN private.rabota_order_cancellations c ON c.order_id=o.id
    LEFT JOIN private.rabota_payroll_refunds_v3 f ON f.order_id=o.id
    LEFT JOIN private.rabota_accounting_receipts_v1(NULL::uuid) r
      ON r.order_id=o.id AND o.status='Выполнен' AND f.order_id IS NULL
    WHERE actor_role='owner'
       OR (actor_role='manager' AND o.created_by=actor)
       OR (actor_role='master' AND o.assigned_user_id=actor)
  );
END;
$$;

CREATE FUNCTION public.rabota_order_sources_v1()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
RETURN private.rabota_order_sources_v1();

REVOKE ALL ON FUNCTION private.rabota_order_sources_v1(),public.rabota_order_sources_v1()
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_order_sources_v1(),public.rabota_order_sources_v1()
  TO authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;

-- Roll back the shell first. Revoke EXECUTE on both report functions to
-- disable the report. Keep the table and trigger to avoid losing future dates.
