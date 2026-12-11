-- Synthetic values only. Run after the complete travel/payroll and quick move suite.
\set ON_ERROR_STOP on
\ir ../../sql/20261204103500_rabota_business_settings.sql
\ir ../../sql/20261204103600_rabota_settings_reschedule_duration.sql

BEGIN;
CREATE TEMP TABLE settings_test_before AS
SELECT
  (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM public.rabota_orders o) AS orders,
  (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.order_id) FROM private.rabota_payroll_earnings_v3 e) AS earnings,
  (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM private.rabota_payroll_travel_events e) AS travel,
  (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_finance_operations e) AS ledger,
  (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_cashbook_entries e) AS cashbook;

DO $permissions$
BEGIN
  ASSERT NOT has_function_privilege('anon','public.rabota_business_settings_v1()','EXECUTE');
  ASSERT NOT has_function_privilege('anon','public.rabota_business_settings_save_v1(text,integer,jsonb,uuid,integer)','EXECUTE');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_business_settings_versions','SELECT');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_business_settings_versions','INSERT');
END
$permissions$;
COMMIT;

\ir ../../sql/20261211133000_rabota_booking_schedule.sql

BEGIN;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
DO $master$
DECLARE
  config jsonb := public.rabota_business_settings_v1();
BEGIN
  ASSERT config ? 'pricing' AND config ? 'schedule' AND config ? 'payments';
  ASSERT config->'schedule'->'settings' @> '{"start":"11:00","lastArrival":"18:00","end":"20:00",
    "setupMinutes":25,"packMinutes":30,"radiatorMinutes":25,"loopMinutes":10,
    "cityTravelMinutes":40,"outsideTravelMinutes":60,"generalRadiators":1}';
  ASSERT NOT config ? 'payroll' AND NOT config ? 'expenses';
  BEGIN
    PERFORM public.rabota_business_settings_history_v1('pricing');
    RAISE EXCEPTION 'Master received settings history';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_business_settings_save_v1('payments',1,'{"methods":["card"]}',gen_random_uuid());
    RAISE EXCEPTION 'Master changed settings';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$master$;

SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
DO $manager$
DECLARE
  schedule jsonb := public.rabota_business_settings_v1()->'schedule'->'settings';
BEGIN
  ASSERT (schedule->>'generalRadiators')::integer=1;
  BEGIN
    PERFORM public.rabota_business_settings_save_v1('schedule',2,schedule,gen_random_uuid());
    RAISE EXCEPTION 'Manager changed schedule';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$manager$;

SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
DO $owner$
DECLARE
  config jsonb := public.rabota_business_settings_v1();
  expenses jsonb := '{"categories":["Новые расходы","Материалы"]}';
  schedule jsonb := (config->'schedule'->'settings') || '{"start":"07:00","end":"19:30","radiatorMinutes":480}';
  operation uuid := gen_random_uuid();
BEGIN
  ASSERT (config->'payroll'->'settings') ? 'ratePercent';
  ASSERT (config->'pricing'->'settings'->>'radiatorPrice')::integer=2000;
  ASSERT (public.rabota_business_settings_save_v1('expenses',1,expenses,operation)->>'revision')::integer=2;
  ASSERT (public.rabota_business_settings_save_v1('expenses',1,expenses,operation)->>'revision')::integer=2;
  BEGIN
    PERFORM public.rabota_business_settings_save_v1('expenses',1,'{"categories":["Другая категория"]}',operation);
    RAISE EXCEPTION 'A mismatched request replay succeeded';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_business_settings_save_v1('expenses',1,expenses,gen_random_uuid());
    RAISE EXCEPTION 'A stale write succeeded';
  EXCEPTION WHEN serialization_failure THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_business_settings_save_v1('expenses',2,'{"categories":["[Неверная]"]}',gen_random_uuid());
    RAISE EXCEPTION 'An invalid category was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_business_settings_save_v1('schedule',2,schedule || '{"end":null}',gen_random_uuid());
    RAISE EXCEPTION 'An invalid interval was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  ASSERT (public.rabota_business_settings_save_v1('expenses',2,NULL,gen_random_uuid(),1)->>'revision')::integer=3;
  ASSERT (SELECT count(*) FROM public.rabota_business_settings_history_v1('expenses'))=3;
  ASSERT (SELECT restored_from=1 FROM public.rabota_business_settings_history_v1('expenses') WHERE revision=3);
  ASSERT (public.rabota_business_settings_v1()->'expenses'->'settings')=(config->'expenses'->'settings');
  BEGIN
    PERFORM public.rabota_business_settings_save_v1('schedule',2,schedule || '{"lastArrival":"21:00"}',gen_random_uuid());
    RAISE EXCEPTION 'An arrival after closing was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_business_settings_save_v1('schedule',2,schedule || '{"setupMinutes":null}',gen_random_uuid());
    RAISE EXCEPTION 'An invalid setup duration was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_business_settings_save_v1('schedule',2,schedule || '{"generalRadiators":0}',gen_random_uuid());
    RAISE EXCEPTION 'An empty general workload was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  ASSERT (public.rabota_business_settings_save_v1('schedule',2,schedule || '{"generalRadiators":2}',gen_random_uuid())
    ->>'revision')::integer=3;
  ASSERT (public.rabota_business_settings_save_v1('schedule',3,NULL,gen_random_uuid(),1)
    ->'settings'->>'end')='18:00';
  ASSERT (public.rabota_business_settings_save_v1('schedule',4,NULL,gen_random_uuid(),3)
    ->'settings'->>'generalRadiators')='2';
  ASSERT (public.rabota_business_settings_save_v1('payroll',1,'{"ratePercent":32.25,"bonus":170}',
    gen_random_uuid())->>'revision')::integer=2;
END
$owner$;

RESET ROLE;
DO $historical$
BEGIN
  ASSERT (SELECT orders FROM settings_test_before)
    = (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM public.rabota_orders o);
  ASSERT (SELECT earnings FROM settings_test_before)
    = (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.order_id) FROM private.rabota_payroll_earnings_v3 e);
  ASSERT (SELECT travel FROM settings_test_before)
    IS NOT DISTINCT FROM (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM private.rabota_payroll_travel_events e);
  ASSERT (SELECT ledger FROM settings_test_before)
    = (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_finance_operations e);
  ASSERT (SELECT cashbook FROM settings_test_before)
    = (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_cashbook_entries e);
END
$historical$;

INSERT INTO public.rabota_orders(id,name,master,assigned_user_id,status,price,radiators,appointment_date,appointment_time)
SELECT id::uuid, 'Fixture business settings', 'Рауль','00000000-0000-4000-8000-000000000003',
       'Записан',10000,radiators,(clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date + days,at::time
FROM (VALUES
 ('40000000-0000-4000-8000-000000000100',500,420,'08:00'),
 ('40000000-0000-4000-8000-000000000101',1,740,'15:00'),
 ('40000000-0000-4000-8000-000000000102',1,740,'18:00')
) AS fixture(id,radiators,days,at);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
DO $operations$
DECLARE
  moving_id constant uuid:='40000000-0000-4000-8000-000000000101';
  cash_id constant uuid:='40000000-0000-4000-8000-000000000102';
  refund_id uuid:=gen_random_uuid();
  refund jsonb;
  old public.rabota_orders%ROWTYPE;
BEGIN
  SELECT * INTO STRICT old FROM public.rabota_orders WHERE id=moving_id;
  ASSERT public.rabota_reschedule_order(moving_id,gen_random_uuid(),old.updated_at,old.appointment_date-240,'10:00')->>'state'='occupied';
  ASSERT (public.rabota_business_settings_save_v1('payments',1,'{"methods":["cash"]}',gen_random_uuid())
    ->>'revision')::integer=2;
  BEGIN
    PERFORM public.rabota_record_order_payment(moving_id,10000,'card');
    RAISE EXCEPTION 'A disabled payment method was accepted by the payment RPC';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  PERFORM public.rabota_record_order_payment(cash_id,10000,'cash');
  ASSERT (public.rabota_business_settings_save_v1('payments',2,NULL,gen_random_uuid(),1)->>'revision')::integer=3;
  PERFORM public.rabota_record_order_payment(moving_id,10000,'card');
  ASSERT public.rabota_payroll_snapshot_v3()->'orders' @>
    '[{"order_id":"40000000-0000-4000-8000-000000000101","paid_amount":10000,"earned_amount":3395,"company_share":6605}]';
  ASSERT (public.rabota_business_settings_save_v1('payments',3,'{"methods":["cash"]}',gen_random_uuid())
    ->>'revision')::integer=4;
  refund:=public.rabota_payroll_refund_v3(moving_id,10000,'Fixture refund after disabling card',refund_id);
  ASSERT (refund->>'replayed')::boolean IS FALSE;
  refund:=public.rabota_payroll_refund_v3(moving_id,10000,'Fixture refund after disabling card',refund_id);
  ASSERT (refund->>'replayed')::boolean IS TRUE;
  ASSERT (public.rabota_business_settings_save_v1('payroll',2,NULL,gen_random_uuid(),1)->>'revision')::integer=3;
END
$operations$;
RESET ROLE;

DO $applied$
BEGIN
  ASSERT EXISTS(SELECT 1 FROM private.rabota_payroll_earnings_v3
    WHERE order_id='40000000-0000-4000-8000-000000000101' AND rule_version='settings-payroll-2');
  ASSERT EXISTS(SELECT 1 FROM private.rabota_payroll_policy_v3 WHERE rule_version='settings-payroll-3');
END
$applied$;

ROLLBACK;
\echo 'PASS: settings validation, role checks, optimistic revisions, replay, restore, historical ledger, payroll and configured moves'

\ir ../../sql/20261211140000_rabota_travel_tariffs.sql
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
DO $manager$
DECLARE
  current_schedule jsonb := public.rabota_business_settings_v1()->'schedule';
BEGIN
  ASSERT current_schedule->>'revision'='3';
  ASSERT current_schedule->'settings'->'travelTariffs'='[
    {"amount":0,"minutes":40},{"amount":500,"minutes":60},{"amount":1000,"minutes":120},
    {"amount":2000,"minutes":180},{"amount":5000,"minutes":240}
  ]'::jsonb;
  BEGIN
    PERFORM public.rabota_business_settings_save_v1('schedule',3,current_schedule->'settings',gen_random_uuid());
    RAISE EXCEPTION 'Manager changed travel tariffs';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$manager$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
DO $owner$
DECLARE
  initial jsonb := public.rabota_business_settings_v1()->'schedule'->'settings';
  tariff jsonb;
  updated jsonb;
  saved jsonb;
  operation uuid := gen_random_uuid();
BEGIN
  FOR tariff IN SELECT value FROM jsonb_array_elements('[
    {"amount":500,"minutes":50},{"amount":500.001,"minutes":50},{"amount":"501","minutes":50},
    {"amount":501,"minutes":50.1},{"amount":501,"minutes":481},{"amount":501,"minutes":50,"extra":1},
    {"minutes":50},{"amount":501},{"amount":501,"minutes":null},null
  ]'::jsonb) LOOP
    BEGIN
      PERFORM public.rabota_business_settings_save_v1('schedule',3,
        jsonb_set(initial,'{travelTariffs,0}',tariff),gen_random_uuid());
      RAISE EXCEPTION 'Accepted invalid travel tariff: %',tariff;
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
  END LOOP;
  updated := jsonb_set(initial,'{travelTariffs,1}','{"amount":550.5,"minutes":65}');
  saved := public.rabota_business_settings_save_v1('schedule',3,updated,operation);
  ASSERT saved->>'revision'='4' AND saved->'settings'=updated;
  ASSERT public.rabota_business_settings_save_v1('schedule',3,updated,operation)=saved;
  saved := public.rabota_business_settings_save_v1('schedule',4,NULL,gen_random_uuid(),2);
  ASSERT saved->>'revision'='5' AND NOT (saved->'settings' ? 'travelTariffs');
  saved := public.rabota_business_settings_save_v1('schedule',5,NULL,gen_random_uuid(),4);
  ASSERT saved->>'revision'='6' AND saved->'settings'=updated;
END
$owner$;
RESET ROLE;
DO $preservation$
BEGIN
  ASSERT (SELECT orders FROM settings_test_before)
    IS NOT DISTINCT FROM (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM public.rabota_orders o);
  ASSERT (SELECT earnings FROM settings_test_before)
    IS NOT DISTINCT FROM (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.order_id) FROM private.rabota_payroll_earnings_v3 e);
  ASSERT (SELECT travel FROM settings_test_before)
    IS NOT DISTINCT FROM (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM private.rabota_payroll_travel_events e);
  ASSERT (SELECT ledger FROM settings_test_before)
    IS NOT DISTINCT FROM (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_finance_operations e);
  ASSERT (SELECT cashbook FROM settings_test_before)
    IS NOT DISTINCT FROM (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_cashbook_entries e);
END
$preservation$;
ROLLBACK;
\echo 'PASS: travel tariffs, validation, owner save/retry/restore, manager read only and data preservation'
