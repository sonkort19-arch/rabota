-- Only for payroll-v3-local.sh, after the existing order source tests.
CREATE FUNCTION pg_temp.prospect_baseline() RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_array(
  (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM public.rabota_orders o),
  (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.order_id) FROM private.rabota_payroll_earnings_v3 e),
  (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM private.rabota_payroll_travel_events t),
  (SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id) FROM public.rabota_finance_operations f),
  (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM public.rabota_cashbook_entries c),
  (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.order_id) FROM private.rabota_payroll_refunds_v3 r))
$$;
CREATE TEMP TABLE pre_prospects AS SELECT pg_temp.prospect_baseline() AS history;
\ir ../../sql/20261219233948_rabota_prospect_access.sql
\ir ../../sql/20261219233951_rabota_prospect_core.sql
\ir ../../sql/20261219234003_rabota_prospect_report.sql
BEGIN;
DO $$ BEGIN ASSERT (SELECT history FROM pre_prospects)=pg_temp.prospect_baseline(); END $$;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub='00000000-0000-4000-8000-000000000002';
DO $$
DECLARE
  day date := (now() AT TIME ZONE 'Europe/Moscow')::date + 2100;
  visit uuid := 'e8000000-0000-4000-8000-000000000001';
  card jsonb;
  inquiry uuid;
  submitted jsonb := jsonb_build_object('id',visit,'appointment_date',day) || '{
    "name":"New","phone":"70000000023","client_source":"vk","address":"Fixture","details":"",
    "master":"Рауль","appointment_time":"11:00","radiator_type":"","radiators":null,"floor_loops":null,
    "service_type":"diagnostic","service_revision":1,"price":3000,"travel_amount":1000,
    "status":"В работе","paid":false
  }'::jsonb;
  receipt jsonb;
BEGIN
  card:=public.rabota_prospect_write(jsonb_build_object('request_id',gen_random_uuid(),'action','create',
    'phone','80000000023','source','vk','mode','call','next_date',day))->'item';
  inquiry:=(card->>'inquiry_id')::uuid;
  PERFORM public.rabota_prospect_order(submitted,inquiry,1);
  PERFORM public.rabota_prospect_order(submitted,inquiry,1);
  ASSERT (SELECT count(*)=1 FROM public.rabota_orders WHERE id=visit AND order_number=99000 AND service_minutes=30 AND service_revision=1);
  PERFORM set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
  PERFORM public.rabota_record_order_payment(visit,4000,'cash');
  PERFORM set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
  receipt:=public.rabota_prospect_report();
  ASSERT jsonb_array_length(receipt->'orders')=1 AND receipt->'orders'->0->>'status'='Выполнен'
    AND (receipt->'orders'->0->>'amount')::numeric=4000;
  ASSERT receipt->'orders'->0->>'paid_at' IS NOT NULL;
  ASSERT receipt-'as_of'=public.rabota_prospect_report()-'as_of';
END;
$$;
RESET ROLE;
DO $$
DECLARE visit uuid := 'e8000000-0000-4000-8000-000000000001';
BEGIN
  ASSERT (SELECT count(*)=1 AND sum(amount)=4000 FROM private.rabota_accounting_receipts_v1(NULL) WHERE order_id=visit);
  ASSERT (SELECT count(*)=1 AND sum(delta)=1000 FROM private.rabota_payroll_travel_events WHERE order_id=visit);
  ASSERT (SELECT count(*)=1 AND sum(earned_amount)=1500 FROM private.rabota_payroll_earnings_v3 WHERE order_id=visit);
  ASSERT (SELECT count(*)=1 AND sum(amount)=250 FROM private.rabota_manager_events WHERE order_id=visit);
END;
$$;
ROLLBACK;
\echo 'PASS: linked diagnostic booking replay, full payment, road, master and manager accruals'
