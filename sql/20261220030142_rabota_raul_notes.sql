-- No contact, comment or financial data is rewritten by this migration.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='45s';
SET LOCAL search_path='';

CREATE FUNCTION private.rabota_raul_order_reader() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
RETURN auth.uid()=private.rabota_wallet_master() AND private.rabota_my_role()='master';

-- A malformed or legacy note is internal. Do not copy a raw object with extra
-- or duplicate keys, even when the last value of its "i" key happens to be "".
CREATE FUNCTION private.rabota_raul_public_note(raw text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  prefix constant text:='[rabota-notes:1]';
  parts jsonb;
BEGIN
  IF raw IS NULL OR NOT starts_with(raw,prefix)
     OR substr(raw,length(prefix)+1) IS NOT JSON OBJECT WITH UNIQUE KEYS THEN
    RETURN '';
  END IF;
  parts:=private.rabota_raul_notes(raw);
  IF parts->>'i'='' AND parts-ARRAY['m','i']='{}'::jsonb THEN
    RETURN raw;
  END IF;
  IF coalesce(parts->>'m','')='' THEN RETURN ''; END IF;
  RETURN prefix||jsonb_build_object('m',parts->>'m','i','')::text;
EXCEPTION WHEN data_exception THEN RETURN '';
END $$;

REVOKE ALL ON FUNCTION private.rabota_raul_order_reader(),private.rabota_raul_public_note(text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_raul_order_reader(),private.rabota_raul_public_note(text)
  TO authenticated;

-- An older client can still read ordinary orders, but no raw private comment
-- is available by selecting a different set of columns or using a known UUID.
CREATE POLICY rabota_raul_internal_notes ON public.rabota_orders AS RESTRICTIVE
 FOR SELECT TO authenticated USING (
   NOT (SELECT private.rabota_raul_order_reader()) OR details=''
   OR details=private.rabota_raul_public_note(details)
 );

-- The declared table result preserves PostgREST column filters, count, sorting
-- and paging. Explicit columns prevent a future field from being forwarded
-- without a review. The separate archived projection remains read-only.
CREATE FUNCTION private.rabota_raul_orders_v1() RETURNS SETOF public.rabota_orders
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid:=auth.uid();
  rights jsonb:=private.rabota_my_rights();
BEGIN
  IF private.rabota_raul_order_reader() IS NOT TRUE
     OR rights->'orders.full' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'Нет доступа к заказам мастера' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
    SELECT o.id,o.name,o.phone,o.address,o.radiator_type,o.radiators,o.floor_loops,o.master,
      o.appointment_date,o.appointment_time,o.price,o.paid,o.status,
      private.rabota_raul_public_note(o.details),o.legacy_id,o.created_by,o.completed_at,
      o.created_at,o.updated_at,o.assigned_user_id,o.payment_method,o.payment_amount,
      o.payment_received_by,o.paid_at,o.paid_by,o.lead_id,o.order_number,o.client_source,
      o.travel_amount,o.travel_taken,o.service_type,o.service_revision,o.service_minutes
    FROM public.rabota_orders o
    WHERE CASE rights->>'orders.scope'
      WHEN 'assigned' THEN o.assigned_user_id=actor
      WHEN 'own' THEN o.created_by=actor
      WHEN 'all' THEN true
      ELSE false END
    AND NOT private.rabota_before_wallet(o.id,o.paid,o.paid_at,o.status,o.completed_at,
      o.appointment_date,o.created_at,o.price+o.travel_amount);
END $$;

CREATE FUNCTION public.rabota_raul_orders_v1() RETURNS SETOF public.rabota_orders
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT * FROM private.rabota_raul_orders_v1()
$$;
REVOKE ALL ON FUNCTION private.rabota_raul_orders_v1(),public.rabota_raul_orders_v1()
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_raul_orders_v1(),public.rabota_raul_orders_v1()
  TO authenticated;

-- Assignment notifications have no note column and must continue to be
-- readable and markable even for orders with internal notes. The separate
-- recipient/session constraints and notification permission still apply.
ALTER POLICY rabota_personal_notification_scope ON public.rabota_order_notifications
 USING ((SELECT private.rabota_can('settings.notifications')) AND
   CASE WHEN (SELECT private.rabota_raul_order_reader() AND private.rabota_can('orders.full'))
     THEN order_id IN (SELECT id FROM private.rabota_raul_orders_v1())
     ELSE order_id IN (SELECT id FROM public.rabota_orders)
   END);

-- Keep the five-argument compatibility entry point's server validation after
-- payment. Its invoker cannot SELECT the original private comment anymore.
DO $guard$
DECLARE
  src text:=pg_get_functiondef('public.rabota_record_order_payment(uuid,numeric,text,text,numeric)'::regprocedure);
  anchor constant text:=$anchor$IF NOT EXISTS (
    SELECT FROM public.rabota_orders
    WHERE id=p_order_id AND service_type=p_service_type AND price=p_price
      AND travel_amount=p_amount-p_price
  ) THEN$anchor$;
BEGIN
  IF cardinality(string_to_array(src,anchor))<>2 THEN
    RAISE EXCEPTION 'Проверьте версию подтверждения оплаты';
  END IF;
  EXECUTE replace(src,anchor,$check$IF (CASE WHEN private.rabota_raul_order_reader() THEN
    NOT EXISTS (SELECT FROM private.rabota_raul_orders_v1()
      WHERE id=p_order_id AND service_type=p_service_type AND price=p_price AND travel_amount=p_amount-p_price)
  ELSE
    NOT EXISTS (SELECT FROM public.rabota_orders
      WHERE id=p_order_id AND service_type=p_service_type AND price=p_price AND travel_amount=p_amount-p_price)
  END) THEN$check$);
END $guard$;
NOTIFY pgrst,'reload schema';
COMMIT;
