-- Keep the original rows and accounting evidence intact. History shown to the
-- wallet holder is a separate allow-list, not a client-side redaction.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='45s';
SET LOCAL search_path='';

-- Re-evaluate the identity on every statement. No name or session-local flag
-- can opt the employee into, or out of, the restricted history.
CREATE FUNCTION private.rabota_raul_history_scope() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
RETURN auth.uid()=private.rabota_wallet_master() AND private.rabota_my_role() IS DISTINCT FROM 'owner';

-- Paid orders use the payment instant even when created or visited earlier.
-- An undated payment stays private. Jobs still awaiting payment remain usable.
-- For completed free jobs and cancellations there is no payment timestamp.
CREATE FUNCTION private.rabota_before_wallet(
  p_id uuid,p_paid boolean,p_paid_at timestamptz,p_status text,p_completed timestamptz,
  p_appointment date,p_created timestamptz,p_total numeric
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
RETURN CASE
  WHEN p_paid OR p_paid_at IS NOT NULL
    THEN p_paid_at IS NULL OR p_paid_at<timestamptz '2026-12-20 00:00:00+03'
  -- A newly cancelled old visit must still accept retries of the same
  -- cancellation. Legacy imports may lack a cancellation event altogether.
  WHEN p_status='Отменён' THEN coalesce((
    SELECT c.cancelled_at<timestamptz '2026-12-20 00:00:00+03'
    FROM private.rabota_order_cancellations c JOIN public.rabota_orders o ON o.id=c.order_id
    WHERE c.order_id=p_id AND o.assigned_user_id=auth.uid()
      AND auth.uid()=private.rabota_wallet_master()
      AND EXISTS (
        SELECT FROM jsonb_to_record(private.rabota_my_rights()) AS rights("orders.full" boolean,"orders.scope" text)
        WHERE rights."orders.full" AND (rights."orders.scope" IN ('assigned','all')
          OR (rights."orders.scope"='own' AND o.created_by=auth.uid())))
  ),p_created<timestamptz '2026-12-20 00:00:00+03' OR p_appointment<date '2026-12-20',true)
  WHEN p_status='Выполнен' AND coalesce(p_total,0)=0
    THEN coalesce(p_completed<timestamptz '2026-12-20 00:00:00+03',
                  p_appointment<date '2026-12-20',p_created<timestamptz '2026-12-20 00:00:00+03',true)
  ELSE false
END;
REVOKE ALL ON FUNCTION private.rabota_raul_history_scope(),
  private.rabota_before_wallet(uuid,boolean,timestamptz,text,timestamptz,date,timestamptz,numeric)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_raul_history_scope(),
  private.rabota_before_wallet(uuid,boolean,timestamptz,text,timestamptz,date,timestamptz,numeric) TO authenticated;

-- Restrict existing rows even for an UPDATE without a WHERE clause. Keep the
-- separate creation and transition checks for new rows and cancellation.
CREATE POLICY rabota_raul_history ON public.rabota_orders AS RESTRICTIVE
 FOR ALL TO authenticated
 USING (NOT (SELECT private.rabota_raul_history_scope()) OR NOT private.rabota_before_wallet(
   id,paid,paid_at,status,completed_at,appointment_date,created_at,price+travel_amount))
 WITH CHECK (true);

-- The SECURITY DEFINER payment and assignment RPCs also use this central
-- predicate. Restrict UUID lookups and old payment signatures before checking
-- amounts, issuing a receipt or returning any previous request's result.
-- The schedule-only history carries no payment data.
DO $guard$
DECLARE
  src text:=pg_get_functiondef('private.rabota_order_allowed(text,uuid)'::regprocedure);
  anchor constant text:='RETURN EXISTS(SELECT FROM public.rabota_orders o WHERE o.id=p_order_id AND';
BEGIN
  IF position(anchor IN src)=0 THEN
    RAISE EXCEPTION 'Проверьте исходную функцию доступа к заказам';
  END IF;
  EXECUTE replace(src,anchor,anchor||$extra$
    (p_key='orders.history' OR NOT private.rabota_raul_history_scope()
     OR NOT private.rabota_before_wallet(o.id,o.paid,o.paid_at,o.status,o.completed_at,
       o.appointment_date,o.created_at,o.price+o.travel_amount)) AND$extra$);
END $guard$;

-- Legacy text and the internal part of structured comments are private. Only
-- forward the technician's note, excluding lines with numbers or money terms.
-- Never pass malformed source text or other JSON properties to the device.
CREATE FUNCTION private.rabota_raul_history_note(p_details text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  prefix constant text:='[rabota-notes:1]';
  source jsonb;
  message text;
BEGIN
  IF p_details IS NULL OR NOT starts_with(p_details,prefix) THEN RETURN ''; END IF;
  BEGIN
    source:=substr(p_details,length(prefix)+1)::jsonb;
  EXCEPTION WHEN data_exception THEN RETURN ''; END;
  IF jsonb_typeof(source->'m') IS DISTINCT FROM 'string'
     OR jsonb_typeof(source->'i') IS DISTINCT FROM 'string' THEN RETURN ''; END IF;
  SELECT string_agg(line,E'\n' ORDER BY n) INTO message
  FROM regexp_split_to_table(source->>'m',E'[\r\n]+') WITH ORDINALITY AS lines(line,n)
  WHERE translate(line,'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ','абвгдеёжзийклмнопрстуфхцчшщъыьэюя')
    !~* '[[:digit:]₽$€£%]|руб|копе|тыс|миллион|сумм|деньг|плат|скид|налич|предопл|перевод|цен[ауые]|зарп|стоим|[сз]ч[её]т|долг|касс|комис|аванс|тариф|карт[ауые]|rur|rub|usd|eur';
  IF coalesce(btrim(message),'')='' THEN RETURN ''; END IF;
  RETURN prefix||jsonb_build_object('m',message,'i','')::text;
END $$;
REVOKE ALL ON FUNCTION private.rabota_raul_history_note(text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.rabota_raul_archive_v1() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid:=auth.uid();
  rights jsonb:=private.rabota_my_rights();
BEGIN
  IF actor IS NULL OR actor IS DISTINCT FROM private.rabota_wallet_master()
     OR private.rabota_my_role() IS DISTINCT FROM 'master'
     OR rights->'orders.full' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'Нет доступа к истории заказов' USING ERRCODE='42501';
  END IF;
  RETURN jsonb_build_object('user_id',actor,'orders',coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'archived_finance',true,'id',o.id,'order_number',o.order_number,
      'name',o.name,'phone',o.phone,'address',o.address,
      'radiator_type',o.radiator_type,'radiators',o.radiators,'floor_loops',o.floor_loops,
      'appointment_date',o.appointment_date,'appointment_time',o.appointment_time,
      'status',o.status,'details',private.rabota_raul_history_note(o.details),
      'completed_at',o.completed_at,'created_at',o.created_at,'updated_at',o.updated_at,
      'assigned_user_id',o.assigned_user_id,'master',o.master,'service_type',o.service_type
    ) ORDER BY o.created_at DESC,o.id DESC)
    FROM public.rabota_orders o
    WHERE o.assigned_user_id=actor AND o.status IN ('Выполнен','Отменён')
      AND CASE rights->>'orders.scope'
        WHEN 'assigned' THEN true WHEN 'all' THEN true WHEN 'own' THEN o.created_by=actor ELSE false END
      AND private.rabota_before_wallet(o.id,o.paid,o.paid_at,o.status,o.completed_at,
        o.appointment_date,o.created_at,o.price+o.travel_amount)
  ),'[]'::jsonb));
END $$;

CREATE FUNCTION public.rabota_raul_archive_v1() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_raul_archive_v1();

REVOKE ALL ON FUNCTION private.rabota_raul_archive_v1(),public.rabota_raul_archive_v1()
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_raul_archive_v1(),public.rabota_raul_archive_v1()
  TO authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;
