-- Version business settings without rewriting orders, earnings or the cash ledger.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE private.rabota_business_settings_versions (
  section text NOT NULL CHECK (section IN ('pricing','schedule','expenses','payments','payroll')),
  revision integer NOT NULL CHECK (revision > 0),
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by uuid,
  request_id uuid UNIQUE,
  restored_from integer,
  PRIMARY KEY (section, revision),
  FOREIGN KEY (section, restored_from)
    REFERENCES private.rabota_business_settings_versions(section, revision),
  CHECK (restored_from IS NULL OR restored_from < revision)
);
ALTER TABLE private.rabota_business_settings_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_business_settings_versions FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO private.rabota_business_settings_versions(section, revision, settings)
VALUES
  ('pricing', 1, '{"radiatorPrice":2000,"loopPrice":1000,"minimumPrice":10000,"cityFare":null,"outsideFare":null,"freeTravelFrom":null}'),
  ('schedule', 1, '{"start":"10:00","end":"18:00","radiatorMinutes":20,"loopMinutes":10,"defaultWorkMinutes":180,"cityTravelMinutes":30,"outsideTravelMinutes":60,"bookingTravelMinutes":20}'),
  ('expenses', 1, '{"categories":["Запчасти","Расходники","Реклама","Оборудование","Транспорт","Прочее"]}'),
  ('payments', 1, '{"methods":["cash","card"]}');

-- Take the financial baseline from the active policy, including custom values.
INSERT INTO private.rabota_business_settings_versions(section, revision, settings)
SELECT 'payroll', 1, jsonb_build_object('ratePercent',rate*100,'bonus',bonus)
FROM private.rabota_payroll_policy_v3;

CREATE FUNCTION private.rabota_settings_field_valid(p_value jsonb, p_min numeric, p_max numeric, p_scale integer)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN jsonb_typeof(p_value)='number'
    THEN (p_value #>> '{}')::numeric BETWEEN p_min AND p_max
      AND (p_value #>> '{}')::numeric=round((p_value #>> '{}')::numeric,p_scale)
    ELSE false END
$$;

CREATE FUNCTION private.rabota_business_settings_valid(p_section text, p_settings jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  key text;
  value jsonb;
  distinct_values integer;
BEGIN
  IF jsonb_typeof(p_settings) IS DISTINCT FROM 'object' OR octet_length(p_settings::text)>4096 THEN
    RETURN false;
  END IF;
  CASE p_section
    WHEN 'pricing' THEN
      IF NOT p_settings ?& ARRAY['radiatorPrice','loopPrice','minimumPrice','cityFare','outsideFare','freeTravelFrom']
        OR (SELECT count(*) FROM jsonb_object_keys(p_settings))<>6 THEN RETURN false; END IF;
      FOREACH key IN ARRAY ARRAY['radiatorPrice','loopPrice','minimumPrice','cityFare','outsideFare','freeTravelFrom'] LOOP
        value := p_settings -> key;
        IF NOT (value='null'::jsonb AND key IN ('cityFare','outsideFare','freeTravelFrom'))
          AND NOT private.rabota_settings_field_valid(value,0,10000000,2) THEN RETURN false; END IF;
      END LOOP;
      RETURN true;
    WHEN 'schedule' THEN
      IF NOT p_settings ?& ARRAY['start','end','radiatorMinutes','loopMinutes','defaultWorkMinutes','cityTravelMinutes','outsideTravelMinutes','bookingTravelMinutes']
        OR (SELECT count(*) FROM jsonb_object_keys(p_settings))<>8 THEN RETURN false; END IF;
      IF (p_settings->>'start') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        OR (p_settings->>'end') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        OR (p_settings->>'start') >= (p_settings->>'end')
        OR jsonb_typeof(p_settings->'start')<>'string' OR jsonb_typeof(p_settings->'end')<>'string' THEN
        RETURN false;
      END IF;
      FOREACH key IN ARRAY ARRAY['radiatorMinutes','loopMinutes','defaultWorkMinutes'] LOOP
        IF NOT private.rabota_settings_field_valid(p_settings->key,1,480,0) THEN RETURN false; END IF;
      END LOOP;
      FOREACH key IN ARRAY ARRAY['cityTravelMinutes','outsideTravelMinutes','bookingTravelMinutes'] LOOP
        IF NOT private.rabota_settings_field_valid(p_settings->key,0,480,0) THEN RETURN false; END IF;
      END LOOP;
      RETURN true;
    WHEN 'expenses' THEN
      IF jsonb_typeof(p_settings->'categories') IS DISTINCT FROM 'array'
        OR (p_settings-'categories')<>'{}'::jsonb THEN RETURN false; END IF;
      IF jsonb_array_length(p_settings->'categories') NOT BETWEEN 1 AND 20 THEN RETURN false; END IF;
      SELECT count(DISTINCT entries.value #>> '{}') INTO distinct_values
        FROM jsonb_array_elements(p_settings->'categories') AS entries(value);
      IF distinct_values<>jsonb_array_length(p_settings->'categories') THEN RETURN false; END IF;
      FOR value IN SELECT entries.value FROM jsonb_array_elements(p_settings->'categories') AS entries(value) LOOP
        IF jsonb_typeof(value)<>'string' OR char_length(value #>> '{}') NOT BETWEEN 1 AND 25
          OR btrim(value #>> '{}')<>(value #>> '{}') OR (value #>> '{}') ~ '[[:cntrl:]]'
          OR strpos(value #>> '{}','[')>0 OR strpos(value #>> '{}',']')>0 THEN RETURN false; END IF;
      END LOOP;
      RETURN true;
    WHEN 'payments' THEN
      IF jsonb_typeof(p_settings->'methods') IS DISTINCT FROM 'array'
        OR (p_settings-'methods')<>'{}'::jsonb THEN RETURN false; END IF;
      RETURN (p_settings->'methods') IN ('["cash"]','["card"]','["cash","card"]');
    WHEN 'payroll' THEN
      RETURN p_settings ?& ARRAY['ratePercent','bonus']
        AND (SELECT count(*) FROM jsonb_object_keys(p_settings))=2
        AND private.rabota_settings_field_valid(p_settings->'ratePercent',0,100,2)
        AND private.rabota_settings_field_valid(p_settings->'bonus',0,10000000,2);
    ELSE RETURN false;
  END CASE;
END
$$;
REVOKE ALL ON FUNCTION private.rabota_settings_field_valid(jsonb,numeric,numeric,integer),
  private.rabota_business_settings_valid(text,jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.rabota_business_settings_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor_role text := private.rabota_my_role();
BEGIN
  IF actor_role IS NULL OR actor_role NOT IN ('owner','manager','master') THEN
    RAISE EXCEPTION 'Нет доступа к настройкам' USING ERRCODE='42501';
  END IF;
  RETURN coalesce((
    SELECT jsonb_object_agg(section,jsonb_build_object('revision',revision,'settings',settings))
    FROM (
      SELECT DISTINCT ON (section) section,revision,settings
      FROM private.rabota_business_settings_versions
      WHERE actor_role='owner' OR section IN ('pricing','schedule','payments')
      ORDER BY section,revision DESC
    ) AS current_settings
  ),'{}'::jsonb);
END
$$;

CREATE FUNCTION public.rabota_business_settings_history_v1(p_section text, p_before_revision integer DEFAULT NULL)
RETURNS TABLE(revision integer, settings jsonb, changed_at timestamptz, changed_by uuid, restored_from integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF private.rabota_my_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'История настроек доступна владельцу' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
    SELECT v.revision, v.settings, v.changed_at, v.changed_by, v.restored_from
    FROM private.rabota_business_settings_versions v
    WHERE v.section=p_section AND (p_before_revision IS NULL OR v.revision<p_before_revision)
    ORDER BY v.revision DESC LIMIT 20;
END
$$;

CREATE FUNCTION public.rabota_business_settings_save_v1(
  p_section text, p_revision integer, p_settings jsonb, p_request_id uuid, p_restore_revision integer DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  latest private.rabota_business_settings_versions%ROWTYPE;
  previous private.rabota_business_settings_versions%ROWTYPE;
  desired jsonb := p_settings;
  active_payroll private.rabota_payroll_policy_v3%ROWTYPE;
BEGIN
  IF actor IS NULL OR private.rabota_my_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Изменять настройки может только владелец' USING ERRCODE='42501';
  END IF;
  IF p_section IS NULL OR p_section NOT IN ('pricing','schedule','expenses','payments','payroll')
    OR p_revision IS NULL OR p_revision<1 OR p_request_id IS NULL
    OR (p_settings IS NULL)=(p_restore_revision IS NULL) THEN
    RAISE EXCEPTION 'Проверьте реквизиты изменения настроек' USING ERRCODE='22023';
  END IF;
  -- A section lock serializes concurrent writers, including the first after seeding.
  PERFORM pg_advisory_xact_lock(74005204, CASE p_section
    WHEN 'pricing' THEN 1 WHEN 'schedule' THEN 2 WHEN 'expenses' THEN 3 WHEN 'payments' THEN 4 ELSE 5 END);
  SELECT * INTO latest FROM private.rabota_business_settings_versions
    WHERE section=p_section ORDER BY revision DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Раздел пока недоступен' USING ERRCODE='22023';
  END IF;
  IF p_restore_revision IS NOT NULL THEN
    SELECT v.settings INTO desired FROM private.rabota_business_settings_versions v
    WHERE v.section=p_section AND v.revision=p_restore_revision;
  END IF;
  IF private.rabota_business_settings_valid(p_section,desired) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Проверьте значения настроек' USING ERRCODE='22023';
  END IF;
  SELECT * INTO previous FROM private.rabota_business_settings_versions WHERE request_id=p_request_id;
  IF FOUND THEN
    IF previous.section IS DISTINCT FROM p_section OR previous.changed_by IS DISTINCT FROM actor
      OR previous.revision<>p_revision+1 OR previous.settings IS DISTINCT FROM desired
      OR previous.restored_from IS DISTINCT FROM p_restore_revision THEN
      RAISE EXCEPTION 'Идентификатор уже использован для другого изменения' USING ERRCODE='22023';
    END IF;
    RETURN jsonb_build_object('revision',latest.revision,'settings',latest.settings);
  END IF;
  IF latest.revision<>p_revision THEN
    RAISE EXCEPTION 'Настройки изменились. Загрузите текущую версию' USING ERRCODE='40001';
  END IF;
  IF p_section='payroll' THEN
    -- Same member lock used by payment, payout and refund. Keep the existing
    -- configured master and activation boundary. Accruals persist their own rule.
    PERFORM 1 FROM public.rabota_members m
    JOIN private.rabota_payroll_policy_v3 p ON p.master_user_id=m.user_id FOR UPDATE OF m;
    SELECT * INTO active_payroll FROM private.rabota_payroll_policy_v3 FOR UPDATE;
    IF NOT FOUND
      OR active_payroll.rate*100 IS DISTINCT FROM (latest.settings->>'ratePercent')::numeric
      OR active_payroll.bonus IS DISTINCT FROM (latest.settings->>'bonus')::numeric
      OR (latest.revision>1 AND active_payroll.rule_version<>('settings-payroll-'||latest.revision)) THEN
      RAISE EXCEPTION 'Активная политика начислений изменилась вне настроек' USING ERRCODE='40001';
    END IF;
    UPDATE private.rabota_payroll_policy_v3
    SET rate=(desired->>'ratePercent')::numeric/100, bonus=(desired->>'bonus')::numeric,
        rule_version='settings-payroll-'||(p_revision+1);
  END IF;
  INSERT INTO private.rabota_business_settings_versions(section,revision,settings,changed_by,request_id,restored_from)
  VALUES(p_section,p_revision+1,desired,actor,p_request_id,p_restore_revision);
  RETURN jsonb_build_object('revision',p_revision+1,'settings',desired);
END
$$;

REVOKE ALL ON FUNCTION public.rabota_business_settings_v1(),
  public.rabota_business_settings_history_v1(text,integer),
  public.rabota_business_settings_save_v1(text,integer,jsonb,uuid,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rabota_business_settings_v1(),
  public.rabota_business_settings_history_v1(text,integer),
  public.rabota_business_settings_save_v1(text,integer,jsonb,uuid,integer) TO authenticated;

-- Check configured channels only on a newly recorded order payment.
-- Refunds, historical rows, and payout or ledger channels retain their contracts.
CREATE FUNCTION private.rabota_check_new_order_payment_method()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  enabled jsonb;
BEGIN
  SELECT settings->'methods' INTO STRICT enabled FROM private.rabota_business_settings_versions
  WHERE section='payments' ORDER BY revision DESC LIMIT 1;
  IF NOT enabled ? NEW.payment_method THEN
    RAISE EXCEPTION 'Способ оплаты изменился. Откройте форму оплаты заново'
      USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.rabota_check_new_order_payment_method()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER rabota_check_new_order_payment_method
  BEFORE UPDATE OF paid,payment_method ON public.rabota_orders
  FOR EACH ROW WHEN (NEW.paid IS TRUE AND OLD.paid IS NOT TRUE AND NEW.payment_method IN ('cash','card'))
  EXECUTE FUNCTION private.rabota_check_new_order_payment_method();

NOTIFY pgrst, 'reload schema';
COMMIT;

-- Roll back the interface independently. Keep the recorded versions and applied payroll rate.
-- To restore a previous value, write a new revision from that historical snapshot.
