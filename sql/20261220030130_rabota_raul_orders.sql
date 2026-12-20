-- The existing payment, correction and reschedule RPCs remain authoritative.
-- Only this wallet's master gets the additional restrictions on direct writes.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='45s';
SET LOCAL search_path='';

CREATE TABLE private.rabota_raul_order_actions (
  request_id uuid PRIMARY KEY,
  order_id uuid NOT NULL,
  prior_version timestamptz NOT NULL,
  result_version timestamptz NOT NULL,
  actor_id uuid NOT NULL,
  actor_name text NOT NULL,
  action text NOT NULL CHECK (action IN ('edit','cancel')),
  reason text,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  before_data jsonb NOT NULL,
  after_data jsonb NOT NULL,
  CHECK ((action='edit' AND reason IS NULL) OR
         (action='cancel' AND reason IS NOT NULL AND reason ~ '[^[:space:]]' AND length(reason)<=300))
);
CREATE INDEX rabota_raul_order_actions_history ON private.rabota_raul_order_actions(order_id,occurred_at DESC);
ALTER TABLE private.rabota_raul_order_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_raul_order_actions FROM PUBLIC,anon,authenticated,service_role;

-- Legacy comments are internal. Mirror order-notes.js without copying the
-- internal note into the change history or permitting its replacement.
CREATE FUNCTION private.rabota_raul_notes(raw text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE
  prefix constant text:='[rabota-notes:1]';
  value jsonb;
BEGIN
  IF starts_with(raw,prefix) AND substr(raw,length(prefix)+1) IS JSON OBJECT WITH UNIQUE KEYS THEN
    BEGIN
      value:=substr(raw,length(prefix)+1)::jsonb;
      IF jsonb_typeof(value)='object' AND jsonb_typeof(value->'m')='string'
         AND jsonb_typeof(value->'i')='string' THEN
        RETURN value;
      END IF;
    EXCEPTION WHEN data_exception THEN NULL;
    END;
  END IF;
  RETURN jsonb_build_object('m','','i',coalesce(raw,''));
END $$;

CREATE FUNCTION private.rabota_raul_contact(o public.rabota_orders)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=''
RETURN jsonb_build_object('name',o.name,'phone',o.phone,'address',o.address,
    'comment',private.rabota_raul_notes(o.details)->>'m','status',o.status,'travel_taken',o.travel_taken);

CREATE FUNCTION private.rabota_raul_unpaid(o public.rabota_orders)
RETURNS boolean LANGUAGE sql STABLE SET search_path=''
RETURN NOT o.paid AND o.payment_method IS NULL AND o.payment_amount IS NULL
  AND o.payment_received_by IS NULL AND o.paid_at IS NULL AND o.paid_by IS NULL
  AND o.status<>'Отменён' AND NOT (o.status='Выполнен' AND o.service_type='diagnostic')
  AND NOT EXISTS(SELECT FROM private.rabota_order_money_events WHERE order_id=o.id)
  AND NOT EXISTS(SELECT FROM private.rabota_payroll_earnings_v3 WHERE order_id=o.id)
  AND NOT EXISTS(SELECT FROM public.rabota_finance_operations WHERE order_id=o.id AND voided_at IS NULL);

CREATE FUNCTION private.rabota_raul_contact_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF auth.uid()=private.rabota_wallet_master() AND private.rabota_my_role()='master' THEN
    RAISE EXCEPTION 'Обновите приложение и выберите действие в карточке заказа' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;

-- WHEN is evaluated in the context of the calling statement, before entering
-- the security-definer trigger. An authenticated PATCH must never substitute
-- for an RPC (including a forged status, date, service, price or road charge).
CREATE TRIGGER rabota_contact_raul_guard BEFORE UPDATE ON public.rabota_orders
 FOR EACH ROW WHEN (CURRENT_USER IN ('authenticated','anon'))
 EXECUTE FUNCTION private.rabota_raul_contact_guard();

-- Keep the existing slot lock and travel-time model. Check actual availability
-- for the master's own new bookings and for the normal quick move RPC.
CREATE FUNCTION private.rabota_raul_booking_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF auth.uid() IS DISTINCT FROM private.rabota_wallet_master()
    OR private.rabota_my_role() IS DISTINCT FROM 'master' THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.assigned_user_id IS DISTINCT FROM auth.uid() OR NEW.created_by IS DISTINCT FROM auth.uid()
       OR NEW.status<>'Записан' OR NEW.paid OR NEW.travel_taken IS NOT NULL THEN
      RAISE EXCEPTION 'Создать можно только собственный заказ' USING ERRCODE='42501';
    END IF;
    NEW.created_at:=clock_timestamp();
  ELSIF ROW(NEW.appointment_date,NEW.appointment_time) IS NOT DISTINCT FROM
        ROW(OLD.appointment_date,OLD.appointment_time) THEN
    RETURN NEW;
  ELSIF OLD.assigned_user_id IS DISTINCT FROM auth.uid() OR NOT private.rabota_raul_unpaid(OLD)
      OR NOT private.rabota_order_allowed('orders.reschedule',OLD.id) THEN
    RAISE EXCEPTION 'Перенос заказа недоступен' USING ERRCODE='42501';
  END IF;
  IF NEW.service_type='flush' THEN PERFORM private.rabota_validate_booking(NEW,true); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_raul_booking_guard BEFORE INSERT OR UPDATE OF appointment_date,appointment_time
 ON public.rabota_orders FOR EACH ROW EXECUTE FUNCTION private.rabota_raul_booking_guard();

-- The original quick-move RPC uses a manager label as the default. Record the
-- actual employee from CRM on new moves, preserving existing events verbatim.
CREATE FUNCTION private.rabota_raul_reschedule_name()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NEW.actor_id=private.rabota_wallet_master() AND NEW.actor_id=auth.uid()
    AND private.rabota_my_role()='master' THEN
    NEW.actor_name:=private.rabota_wallet_name(NEW.actor_id);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_raul_reschedule_name BEFORE INSERT ON private.rabota_order_reschedule_events
 FOR EACH ROW EXECUTE FUNCTION private.rabota_raul_reschedule_name();

-- A master without helper controls should not receive helper identities from
-- the previous client. Other users and explicit grants use the existing rules.
CREATE OR REPLACE FUNCTION private.rabota_helper_order_allowed(p_order uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
RETURN private.rabota_order_allowed('orders.full',p_order) AND
  (auth.uid() IS DISTINCT FROM private.rabota_wallet_master() OR private.rabota_my_role()<>'master'
   OR private.rabota_can('orders.helper') OR private.rabota_can('orders.confirm_helper'));

CREATE FUNCTION private.rabota_cancel_own_order_v1(
  p_order_id uuid,p_version timestamptz,p_reason text,p_travel_taken boolean,p_request_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid:=auth.uid();
  detail text:=btrim(p_reason);
  original public.rabota_orders%ROWTYPE;
  cancelled public.rabota_orders%ROWTYPE;
  prior private.rabota_raul_order_actions%ROWTYPE;
  receipt jsonb:=jsonb_build_object('ok',true,'order_id',p_order_id,'request_id',p_request_id);
BEGIN
  IF actor IS NULL OR actor IS DISTINCT FROM private.rabota_wallet_master() THEN
    RAISE EXCEPTION 'Нет доступа к отмене' USING ERRCODE='42501';
  END IF;
  IF p_order_id IS NULL OR p_request_id IS NULL OR p_version IS NULL OR detail IS NULL
    OR detail !~ '[^[:space:]]' OR length(detail)>300 THEN
    RAISE EXCEPTION 'Укажите заказ и причину отмены до 300 символов' USING ERRCODE='23514';
  END IF;
  -- Lock in the same order as the payment and travel writers.
  PERFORM private.rabota_wallet_lock();
  PERFORM 1 FROM public.rabota_members WHERE user_id=actor FOR UPDATE;
  IF private.rabota_staff_order_or_push_actor() IS DISTINCT FROM 'master'
     OR private.rabota_order_allowed('orders.cancel',p_order_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Нет доступа к отмене' USING ERRCODE='42501';
  END IF;
  SELECT * INTO original FROM public.rabota_orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND OR original.assigned_user_id IS DISTINCT FROM actor
    OR private.rabota_order_allowed('orders.cancel',p_order_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Нет доступа к отмене' USING ERRCODE='42501';
  END IF;
  SELECT * INTO prior FROM private.rabota_raul_order_actions WHERE request_id=p_request_id;
  IF FOUND THEN
    IF prior.actor_id<>actor OR prior.order_id<>p_order_id OR prior.action<>'cancel'
       OR prior.prior_version<>p_version OR prior.reason IS DISTINCT FROM detail
       OR (prior.after_data->>'travel_taken')::boolean IS DISTINCT FROM p_travel_taken THEN
      RAISE EXCEPTION 'Этот запрос уже выполнен с другими параметрами' USING ERRCODE='23505';
    END IF;
    RETURN receipt;
  END IF;
  IF original.updated_at IS DISTINCT FROM p_version THEN
    RAISE EXCEPTION 'Заказ изменился. Обновите карточку' USING ERRCODE='40001';
  END IF;
  IF private.rabota_raul_unpaid(original) IS NOT TRUE THEN
    RAISE EXCEPTION 'Отменить можно только неоплаченный заказ' USING ERRCODE='23514';
  END IF;
  IF (original.travel_amount>0) IS DISTINCT FROM (p_travel_taken IS NOT NULL) THEN
    RAISE EXCEPTION 'Проверьте, состоялась ли поездка' USING ERRCODE='23514';
  END IF;
  PERFORM set_config('rabota.raul_cancel_reason',detail,true);
  UPDATE public.rabota_orders SET status='Отменён',completed_at=NULL,travel_taken=p_travel_taken
    WHERE id=original.id RETURNING * INTO STRICT cancelled;
  PERFORM set_config('rabota.raul_cancel_reason','',true);
  INSERT INTO private.rabota_raul_order_actions
    (request_id,order_id,prior_version,result_version,actor_id,actor_name,action,reason,before_data,after_data)
  VALUES (p_request_id,original.id,original.updated_at,cancelled.updated_at,actor,private.rabota_wallet_name(actor),
          'cancel',detail,private.rabota_raul_contact(original),private.rabota_raul_contact(cancelled));
  RETURN receipt;
END $$;
CREATE FUNCTION public.rabota_cancel_own_order_v1(
  p_order_id uuid,p_version timestamptz,p_reason text,p_travel_taken boolean,p_request_id uuid
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_cancel_own_order_v1(p_order_id,p_version,p_reason,p_travel_taken,p_request_id);

CREATE FUNCTION private.rabota_raul_order_actions_v1(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF private.rabota_my_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'История изменений доступна владельцу' USING ERRCODE='42501';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'action',a.action,'at',a.occurred_at,'actor_name',a.actor_name,'reason',a.reason,
      'before',a.before_data,'after',a.after_data) ORDER BY a.occurred_at DESC,a.request_id),'[]'::jsonb)
    FROM private.rabota_raul_order_actions a WHERE a.order_id=p_order_id);
END $$;
CREATE FUNCTION public.rabota_raul_order_actions_v1(p_order_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_raul_order_actions_v1(p_order_id);

REVOKE ALL ON FUNCTION private.rabota_raul_notes(text),
  private.rabota_raul_contact(public.rabota_orders),private.rabota_raul_unpaid(public.rabota_orders),
  private.rabota_raul_contact_guard(),private.rabota_raul_booking_guard(),private.rabota_raul_reschedule_name(),
  private.rabota_cancel_own_order_v1(uuid,timestamptz,text,boolean,uuid),
  public.rabota_cancel_own_order_v1(uuid,timestamptz,text,boolean,uuid),
  private.rabota_raul_order_actions_v1(uuid),public.rabota_raul_order_actions_v1(uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_cancel_own_order_v1(uuid,timestamptz,text,boolean,uuid),
  public.rabota_cancel_own_order_v1(uuid,timestamptz,text,boolean,uuid),
  private.rabota_raul_order_actions_v1(uuid),public.rabota_raul_order_actions_v1(uuid)
  TO authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;
