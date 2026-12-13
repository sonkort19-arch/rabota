-- PostgreSQL 17. Apply in order with the diagnostic payroll migration. Existing
-- orders inherit a constant default without UPDATE, version bumps or triggers.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SET LOCAL search_path='';

DO $preflight$
BEGIN
  IF current_setting('server_version_num')::integer NOT BETWEEN 170000 AND 179999
    OR EXISTS (
      SELECT FROM (VALUES
        ('public.rabota_business_settings_v1()','942547dc32c465713ea301be3e5da7c6',true),
        ('public.rabota_business_settings_save_v1(text,integer,jsonb,uuid,integer)','73003b2371175e048fcb1935471ecbe3',true),
        ('private.rabota_business_settings_valid(text,jsonb)','4bf72901bd437c03f2a3677db7f132d5',false),
        ('private.rabota_reschedule_order(uuid,uuid,timestamptz,date,time)','05feff05cc5ae3d4e7d2773d92f18017',true),
        ('private.rabota_helper_order_controls(uuid)','49adbb2d6d3b2b4b0cd88682b612dccd',true),
        ('private.rabota_helper_order_change(uuid,integer,text,uuid)','55ff31b564b72b0cdf165338402c7909',true)
      ) baseline(signature,source_md5,definer)
      LEFT JOIN pg_catalog.pg_proc p ON p.oid=to_regprocedure(signature)
      WHERE md5(p.prosrc) IS DISTINCT FROM source_md5 OR p.prosecdef IS DISTINCT FROM definer
        OR p.proowner IS DISTINCT FROM current_user::regrole::oid
        OR p.proconfig IS DISTINCT FROM CASE WHEN signature LIKE '%reschedule_order%'
          THEN ARRAY['search_path=""','lock_timeout=2s'] ELSE ARRAY['search_path=""'] END
    ) OR NOT EXISTS (
      SELECT FROM pg_class WHERE oid='public.rabota_orders'::regclass AND relrowsecurity
    ) OR EXISTS (
      SELECT FROM unnest(ARRAY['rabota_link_master_trigger','rabota_paid_order_guard_trigger',
        'rabota_capture_payroll_payment_v3','rabota_capture_travel_payroll']) AS required(name)
      WHERE NOT EXISTS (SELECT FROM pg_trigger t WHERE t.tgrelid='public.rabota_orders'::regclass
        AND t.tgname=required.name AND t.tgenabled='O')
    ) THEN
    RAISE EXCEPTION 'CRM order, schedule or settings definitions changed. Review before installing services.';
  END IF;
END
$preflight$;

ALTER TABLE private.rabota_business_settings_versions
  DROP CONSTRAINT rabota_business_settings_versions_section_check,
  ADD CONSTRAINT rabota_business_settings_versions_section_check CHECK (
    section IN ('pricing','schedule','expenses','payments','payroll','diagnostic')
  );
INSERT INTO private.rabota_business_settings_versions(section,revision,settings)
VALUES ('diagnostic',1,'{"price":3000,"durationMinutes":30,"ratePercent":50,"managerFee":250}');

ALTER FUNCTION private.rabota_business_settings_valid(text,jsonb)
  RENAME TO rabota_business_settings_valid_pre_services;
CREATE FUNCTION private.rabota_business_settings_valid(p_section text, p_settings jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
BEGIN
  IF p_section IS DISTINCT FROM 'diagnostic' THEN
    RETURN private.rabota_business_settings_valid_pre_services(p_section,p_settings);
  END IF;
  IF jsonb_typeof(p_settings) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
  RETURN (p_settings-ARRAY['price','durationMinutes','ratePercent','managerFee'])='{}'::jsonb
    AND private.rabota_settings_field_valid(p_settings->'price',0,10000000,2)
    AND private.rabota_settings_field_valid(p_settings->'durationMinutes',1,480,0)
    AND private.rabota_settings_field_valid(p_settings->'ratePercent',0,100,2)
    AND private.rabota_settings_field_valid(p_settings->'managerFee',0,10000000,2);
END
$$;
REVOKE ALL ON FUNCTION private.rabota_business_settings_valid(text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- Old shells reject the entire response if it contains an unknown section.
CREATE FUNCTION public.rabota_business_settings_v1(p_services boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor_role text := private.rabota_my_role();
BEGIN
  IF actor_role IS NULL OR actor_role NOT IN ('owner','manager','master') THEN
    RAISE EXCEPTION 'Нет доступа к настройкам' USING ERRCODE='42501';
  END IF;
  RETURN coalesce((
    SELECT jsonb_object_agg(section,jsonb_build_object('revision',revision,'settings',
      CASE WHEN section='diagnostic' AND actor_role<>'owner'
        THEN settings-ARRAY['ratePercent','managerFee'] ELSE settings END))
    FROM (
      SELECT DISTINCT ON (section) section,revision,settings
      FROM private.rabota_business_settings_versions
      WHERE (actor_role='owner' OR section IN ('pricing','schedule','payments','diagnostic'))
        AND (section<>'diagnostic' OR p_services IS TRUE)
      ORDER BY section,revision DESC
    ) AS current_settings
  ),'{}'::jsonb);
END
$$;
REVOKE ALL ON FUNCTION public.rabota_business_settings_v1(boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rabota_business_settings_v1(boolean) TO authenticated;
CREATE OR REPLACE FUNCTION public.rabota_business_settings_v1()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN public.rabota_business_settings_v1(false);

-- Extend only the section allowlist and serialization key in the verified save
-- RPC. Its owner check, request replay, revision check and restore stay in place.
DO $save$
DECLARE
  ddl text := pg_get_functiondef('public.rabota_business_settings_save_v1(text,integer,jsonb,uuid,integer)'::regprocedure);
BEGIN
  ddl := replace(ddl,'''payments'',''payroll'')','''payments'',''payroll'',''diagnostic'')');
  ddl := replace(ddl,'THEN 4 ELSE 5 END','THEN 4 WHEN ''diagnostic'' THEN 6 ELSE 5 END');
  EXECUTE ddl;
END
$save$;

ALTER TABLE public.rabota_orders
  ADD COLUMN service_type text NOT NULL DEFAULT 'flush',
  ADD COLUMN service_revision integer,
  ADD COLUMN service_minutes integer,
  ADD CONSTRAINT rabota_service_terms CHECK (
    CASE service_type
      WHEN 'flush' THEN service_revision IS NULL AND service_minutes IS NULL
      WHEN 'diagnostic' THEN service_revision IS NOT NULL AND service_revision>0
        AND service_minutes IS NOT NULL AND service_minutes BETWEEN 1 AND 480
        AND price IS NOT NULL AND price BETWEEN 0 AND 10000000 AND price=round(price,2)
        AND radiators IS NULL AND floor_loops IS NULL AND radiator_type=''
        AND assigned_user_id IS NOT NULL AND appointment_date IS NOT NULL AND appointment_time IS NOT NULL
      ELSE false
    END
  );
COMMENT ON COLUMN public.rabota_orders.service_revision IS
  'Owner settings revision at booking or service change. Rates remain in private.rabota_business_settings_versions.';
COMMENT ON COLUMN public.rabota_orders.service_minutes IS
  'Fixed onsite minutes for timed services, excluding travel. NULL for scope-based flushing.';

-- Keep the original, versioned trip settings. If a pre-tariff or pre-norm
-- revision is restored, use the same normalized defaults as the booking model.
CREATE FUNCTION private.rabota_booking_rules()
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE
  rules jsonb;
  initial jsonb;
  legacy jsonb;
  k text;
BEGIN
  SELECT settings INTO STRICT rules FROM private.rabota_business_settings_versions
    WHERE section='schedule' ORDER BY revision DESC LIMIT 1;
  IF NOT rules ? 'travelTariffs' OR NOT rules ? 'setupMinutes' THEN
    SELECT settings INTO STRICT initial FROM private.rabota_business_settings_versions
      WHERE section='schedule' AND settings ? 'travelTariffs' ORDER BY revision LIMIT 1;
    IF NOT rules ? 'setupMinutes' THEN
      SELECT settings INTO STRICT legacy FROM private.rabota_business_settings_versions
        WHERE section='schedule' AND revision=1;
      FOR k IN SELECT jsonb_object_keys(legacy) LOOP
        IF rules->k IS DISTINCT FROM legacy->k THEN
          initial := jsonb_set(initial,ARRAY[CASE WHEN k='end' THEN 'lastArrival' ELSE k END],rules->k);
        END IF;
      END LOOP;
      rules := initial || jsonb_build_object('end',
        greatest(initial->>'end',initial->>'start',initial->>'lastArrival'),
        'travelTariffs',coalesce(rules->'travelTariffs',initial->'travelTariffs'));
    ELSE
      rules := rules || jsonb_build_object('travelTariffs',initial->'travelTariffs');
    END IF;
  END IF;
  RETURN rules;
END
$$;

-- Reuse the same volume estimator and outside-city detector as the existing
-- reschedule procedure, separating onsite time from the destination's fare.
CREATE FUNCTION private.rabota_work_minutes(o public.rabota_orders, rules jsonb)
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT coalesce(o.service_minutes,
    private.rabota_reschedule_block_minutes(o.radiators,o.floor_loops,'',rules)
      - (rules->>'cityTravelMinutes')::integer
      + (rules->>'setupMinutes')::integer + (rules->>'packMinutes')::integer)
$$;
CREATE FUNCTION private.rabota_leg_minutes(previous public.rabota_orders, destination public.rabota_orders, rules jsonb)
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT coalesce(
    (SELECT (t->>'minutes')::integer FROM jsonb_array_elements(rules->'travelTariffs') t
      WHERE (t->>'amount')::numeric=destination.travel_amount),
    private.rabota_reschedule_block_minutes(0,0,previous.address||', '||destination.address,
      rules || '{"defaultWorkMinutes":0}'))
$$;

CREATE FUNCTION private.rabota_validate_booking(candidate public.rabota_orders, strict_check boolean)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  rules jsonb;
  arrival timestamp := candidate.appointment_date+candidate.appointment_time;
  finish timestamp;
  day_start timestamp;
  day_end timestamp;
  other public.rabota_orders%ROWTYPE;
  at_other timestamp;
BEGIN
  IF arrival IS NULL THEN
    IF strict_check THEN
      RAISE EXCEPTION 'Укажите дату и время записи' USING ERRCODE='22007';
    END IF;
    RETURN;
  END IF;

  -- Direct writes, AI confirmations and service changes need to see an earlier
  -- concurrent booking even if it has a different start time. Quick moves
  -- already serialize via their existing EXCLUSIVE lock on the orders table.
  PERFORM pg_advisory_xact_lock(74005204,7);
  rules := private.rabota_booking_rules();
  finish := arrival + make_interval(mins=>private.rabota_work_minutes(candidate,rules));
  day_start := candidate.appointment_date+(rules->>'start')::time;
  day_end := candidate.appointment_date+(rules->>'end')::time;
  IF candidate.service_type='diagnostic' AND (
    NOT isfinite(arrival) OR extract(second FROM arrival)<>0 OR arrival<day_start OR finish>day_end
  ) THEN
    RAISE EXCEPTION 'Диагностика не помещается в рабочий день' USING ERRCODE='22007';
  END IF;

  -- A previous long job can run into a later day. Check all previous jobs,
  -- then only the immediate successor. Completed visits keep just their exact
  -- arrival slot. Ordinary flush-only edits retain their advisory warnings.
  FOR other IN
    SELECT o.* FROM public.rabota_orders o
    WHERE o.id<>candidate.id AND o.status<>'Отменён'
      AND (strict_check OR o.service_type='diagnostic')
      AND o.appointment_date IS NOT NULL AND o.appointment_date<=finish::date+1
      AND CASE WHEN o.assigned_user_id IS NOT NULL AND candidate.assigned_user_id IS NOT NULL
        THEN o.assigned_user_id=candidate.assigned_user_id
        ELSE lower(btrim(o.master))=lower(btrim(candidate.master)) END
      AND (o.status<>'Выполнен' OR o.appointment_date+o.appointment_time=arrival)
      AND (o.appointment_time IS NOT NULL OR o.appointment_date=candidate.appointment_date)
    ORDER BY o.appointment_date,o.appointment_time NULLS FIRST
  LOOP
    at_other := other.appointment_date+other.appointment_time;
    IF at_other IS NULL OR at_other=arrival OR
      (at_other<arrival AND at_other+make_interval(mins=>
        private.rabota_work_minutes(other,rules)+private.rabota_leg_minutes(other,candidate,rules))>arrival) OR
      (at_other>arrival AND finish+make_interval(mins=>
        private.rabota_leg_minutes(candidate,other,rules))>at_other)
    THEN
      RAISE EXCEPTION 'Мастер не успевает к следующей записи с учётом дороги' USING ERRCODE='23P01';
    END IF;
    EXIT WHEN at_other>=arrival;
  END LOOP;
END
$$;

CREATE FUNCTION private.rabota_order_service_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  changed boolean := TG_OP='UPDATE' AND NEW.service_type IS DISTINCT FROM OLD.service_type;
  free_completion boolean := NEW.service_type='diagnostic' AND NEW.status='Выполнен'
    AND NEW.price=0 AND NEW.travel_amount=0 AND NOT NEW.paid;
  terms private.rabota_business_settings_versions%ROWTYPE;
BEGIN
  IF changed AND (OLD.status NOT IN ('Записан','В работе')
    OR (NEW.status NOT IN ('Записан','В работе') AND free_completion IS NOT TRUE)
    OR OLD.paid OR NEW.paid OR OLD.payment_amount IS NOT NULL OR OLD.payment_method IS NOT NULL
    OR OLD.paid_at IS NOT NULL OR OLD.paid_by IS NOT NULL OR OLD.payment_received_by IS NOT NULL) THEN
    RAISE EXCEPTION 'Услугу можно менять только у активного неоплаченного заказа' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' AND NOT changed AND ROW(NEW.service_revision,NEW.service_minutes)
    IS DISTINCT FROM ROW(OLD.service_revision,OLD.service_minutes) THEN
    RAISE EXCEPTION 'Параметры услуги защищены от изменения' USING ERRCODE='23514';
  END IF;
  IF NEW.service_type='diagnostic' THEN
    IF to_regprocedure('private.rabota_additional_payroll_masters()') IS NULL THEN
      RAISE EXCEPTION 'Настройка начислений за диагностику ещё не завершена' USING ERRCODE='55000';
    END IF;
    IF TG_OP='INSERT' OR changed THEN
      IF (NEW.status NOT IN ('Записан','В работе') AND free_completion IS NOT TRUE)
        OR NEW.assigned_user_id IS NULL THEN
        RAISE EXCEPTION 'Назначьте мастера и запишите диагностику' USING ERRCODE='23514';
      END IF;
      IF changed AND EXISTS (SELECT FROM private.rabota_helper_assignments a
          WHERE a.order_id=OLD.id AND a.helper_id IS NOT NULL) THEN
        RAISE EXCEPTION 'Снимите назначение помощника перед сменой услуги' USING ERRCODE='23514';
      END IF;
      SELECT * INTO STRICT terms FROM private.rabota_business_settings_versions
        WHERE section='diagnostic' ORDER BY revision DESC LIMIT 1;
      IF NEW.service_revision IS NOT NULL AND NEW.service_revision<>terms.revision THEN
        RAISE EXCEPTION 'Условия диагностики изменились. Обновите настройки заказа' USING ERRCODE='40001';
      END IF;
      NEW.service_revision := terms.revision;
      NEW.service_minutes := (terms.settings->>'durationMinutes')::integer;
      NEW.price := coalesce(NEW.price,(terms.settings->>'price')::numeric);
      NEW.radiators := NULL;
      NEW.floor_loops := NULL;
      NEW.radiator_type := '';
    END IF;
    IF free_completion AND (TG_OP='INSERT' OR OLD.status<>'Выполнен') THEN
      NEW.completed_at := coalesce(NEW.completed_at,clock_timestamp());
    END IF;
    IF TG_OP='UPDATE' AND OLD.status='Выполнен' AND NOT OLD.paid AND
      ROW(NEW.status,NEW.price,NEW.travel_amount,NEW.completed_at,NEW.paid)
      IS DISTINCT FROM ROW(OLD.status,OLD.price,OLD.travel_amount,OLD.completed_at,OLD.paid) THEN
      RAISE EXCEPTION 'Бесплатная диагностика уже выполнена' USING ERRCODE='23514';
    END IF;
    IF NEW.status='Выполнен' AND NOT NEW.paid AND NEW.price+NEW.travel_amount>0 THEN
      RAISE EXCEPTION 'Примите полную оплату диагностики и дороги' USING ERRCODE='23514';
    END IF;
  ELSIF changed THEN
    NEW.service_minutes := NULL;
    NEW.service_revision := NULL;
  END IF;

  IF (NEW.status IN ('Записан','В работе') OR (free_completion AND (TG_OP='INSERT' OR changed))) AND (
    TG_OP='INSERT' OR changed OR OLD.status NOT IN ('Записан','В работе') OR
    ROW(NEW.appointment_date,NEW.appointment_time,NEW.master,NEW.assigned_user_id,
      NEW.travel_amount,NEW.address,NEW.radiators,NEW.floor_loops)
    IS DISTINCT FROM
    ROW(OLD.appointment_date,OLD.appointment_time,OLD.master,OLD.assigned_user_id,
      OLD.travel_amount,OLD.address,OLD.radiators,OLD.floor_loops)
  ) THEN
    PERFORM private.rabota_validate_booking(NEW,changed OR NEW.service_type='diagnostic');
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.rabota_booking_rules(),
  private.rabota_work_minutes(public.rabota_orders,jsonb),
  private.rabota_leg_minutes(public.rabota_orders,public.rabota_orders,jsonb),
  private.rabota_validate_booking(public.rabota_orders,boolean),
  private.rabota_order_service_guard() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER rabota_order_service_guard
  BEFORE INSERT OR UPDATE ON public.rabota_orders
  FOR EACH ROW EXECUTE FUNCTION private.rabota_order_service_guard();

-- Keep the existing RPC's replay, authorization, revision handling, locks and
-- history. Its original block estimator applies to flush/flush pairs only.
-- Mixed appointments use the common trigger on UPDATE, as on direct writes.
DO $moves$
DECLARE
  ddl text := pg_get_functiondef('private.rabota_reschedule_order(uuid,uuid,timestamptz,date,time)'::regprocedure);
BEGIN
  ddl := replace(ddl,'IF EXISTS (
    SELECT 1 FROM public.rabota_orders o
    WHERE o.id<>p_order_id', 'IF v_order.service_type=''flush'' AND EXISTS (
    SELECT 1 FROM public.rabota_orders o
    WHERE o.service_type=''flush'' AND o.id<>p_order_id');
  ddl := replace(ddl,'EXCEPTION WHEN unique_violation THEN',
    'EXCEPTION WHEN invalid_datetime_format THEN
    RETURN jsonb_build_object(''state'',''invalid_time'');
  WHEN unique_violation OR exclusion_violation THEN');
  EXECUTE ddl;
END
$moves$;

-- The helper's share comes from the flush bonus. Disallow assigning a helper
-- after a concurrent change to diagnostic, under the existing order row lock.
DO $helpers$
DECLARE
  ddl text := pg_get_functiondef('private.rabota_helper_order_controls(uuid)'::regprocedure);
BEGIN
  EXECUTE replace(ddl,'''can_assign'',r IN','''can_assign'',o.service_type=''flush'' AND r IN');
  ddl := pg_get_functiondef('private.rabota_helper_order_change(uuid,integer,text,uuid)'::regprocedure);
  EXECUTE replace(ddl,'IF p_action=''assign'' THEN
  IF r NOT IN','IF p_action=''assign'' THEN
  IF o.service_type<>''flush'' OR r NOT IN');
END
$helpers$;

NOTIFY pgrst, 'reload schema';
COMMIT;
