-- Only for the disposable PostgreSQL 17 tests/payroll-v3-local.sh fixture.
\set ON_ERROR_STOP on
CREATE FUNCTION pg_temp.financial_history() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_array(
    (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM public.rabota_orders o),
    (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.order_id) FROM private.rabota_payroll_earnings_v3 e),
    (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.order_id,e.kind) FROM private.rabota_manager_events e),
    (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.order_id) FROM private.rabota_payroll_refunds_v3 e),
    (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM private.rabota_payroll_travel_events e),
    (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_finance_operations e),
    (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_cashbook_entries e),
    (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.user_id) FROM public.rabota_members e)
  )
$$;
CREATE TEMP TABLE pre_diagnostic_payroll AS SELECT pg_temp.financial_history() AS history;
\ir ../../sql/20261214100200_rabota_diagnostic_payroll.sql

BEGIN;
-- The monthly projection uses generate_series. Compiling it on each tiny
-- synthetic snapshot costs much more than running the actual calculation.
SET LOCAL jit=off;
DO $history$ BEGIN
  ASSERT (SELECT history FROM pre_diagnostic_payroll) = pg_temp.financial_history();
  ASSERT NOT has_function_privilege('authenticated','private.rabota_payroll_member_v3(uuid,timestamptz,boolean)','EXECUTE');
  ASSERT NOT has_function_privilege('authenticated','private.rabota_additional_payroll_masters()','EXECUTE');
  ASSERT NOT has_function_privilege('anon','public.rabota_payroll_snapshot_v3()','EXECUTE');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_payroll_earnings_v3','SELECT');
END $history$;

SET LOCAL ROLE authenticated;
DO $cases$
DECLARE
  owner_id constant text:='00000000-0000-4000-8000-000000000001';
  manager_id constant text:='00000000-0000-4000-8000-000000000002';
  master_id constant text:='00000000-0000-4000-8000-000000000003';
  visit_day date:=current_date+930;
  r record;
  oid uuid;
  snapshot jsonb;
  commission jsonb;
  before_master numeric;
  before_manager numeric;
  profit numeric;
  receipt jsonb;
  credit jsonb;
  fee numeric;
  trip numeric;
  refund_id uuid;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    (3000,0,3000,1500,250,1250),
    (3000,1000,4000,2500,250,1250),
    (0,0,0,0,0,0),
    (0,1000,1000,1000,0,0),
    (2000,500,2500,1500,250,750),
    (3000,2000,5000,3500,250,1250),
    (3000,5000,8000,6500,250,1250),
    (30000.01,5000,35000.01,20000.01,250,14750)
  ) AS t(price,travel,customer,master_due,manager_due,company) LOOP
    oid:=gen_random_uuid();
    visit_day:=visit_day+1;
    PERFORM set_config('request.jwt.claim.sub',master_id,true);
    before_master:=(public.rabota_payroll_snapshot_v3()->>'earned')::numeric;
    PERFORM set_config('request.jwt.claim.sub',manager_id,true);
    before_manager:=(public.rabota_manager_payroll_v1()->>'earned')::numeric;
    INSERT INTO public.rabota_orders(id,order_number,name,master,price,travel_amount,appointment_date,appointment_time,service_type)
    VALUES(oid,91000+visit_day-current_date,'Diagnostic fixture','Рауль',r.price,r.travel,visit_day,'19:30','diagnostic');
    ASSERT (public.rabota_manager_payroll_v1()->>'earned')::numeric=before_manager;
    PERFORM set_config('request.jwt.claim.sub',master_id,true);
    ASSERT public.rabota_master_action(oid,'accept')='В работе';
    ASSERT (public.rabota_payroll_snapshot_v3()->>'earned')::numeric=before_master+r.travel;
    BEGIN
      PERFORM public.rabota_record_order_payment(oid,r.customer+1,'cash');
      RAISE EXCEPTION 'Payment did not match order';
    EXCEPTION WHEN check_violation THEN NULL; END;
    IF r.customer=0 THEN
      ASSERT public.rabota_master_action(oid,'complete')='Выполнен';
      ASSERT EXISTS(SELECT FROM public.rabota_orders WHERE id=oid AND NOT paid
        AND payment_method IS NULL AND payment_amount IS NULL AND paid_at IS NULL);
    ELSE
      BEGIN
        PERFORM public.rabota_record_order_payment(oid,r.customer,'cash','flush',r.price);
        RAISE EXCEPTION 'Stale service accepted';
      EXCEPTION WHEN check_violation THEN NULL; END;
      BEGIN
        PERFORM public.rabota_record_order_payment(oid,r.customer,'cash','diagnostic',r.price+1);
        RAISE EXCEPTION 'Stale split accepted';
      EXCEPTION WHEN check_violation THEN NULL; END;
      ASSERT EXISTS(SELECT FROM public.rabota_orders WHERE id=oid AND NOT paid);
      ASSERT (public.rabota_record_order_payment(oid,r.customer,
        CASE WHEN r.travel=0 THEN 'card' ELSE 'cash' END,'diagnostic',r.price)->>'amount')::numeric=r.customer;
      BEGIN
        PERFORM public.rabota_record_order_payment(oid,r.customer,'cash');
        RAISE EXCEPTION 'Duplicate payment succeeded';
      EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM='Заказ уже оплачен'; END;
    END IF;
    snapshot:=public.rabota_payroll_snapshot_v3();
    ASSERT (snapshot->>'earned')::numeric=before_master+r.master_due;
    ASSERT NOT snapshot ?| ARRAY['manager_payroll_costs','additional_masters'];
    PERFORM set_config('request.jwt.claim.sub',manager_id,true);
    commission:=public.rabota_manager_payroll_v1();
    ASSERT (commission->>'earned')::numeric=before_manager+r.manager_due;
    ASSERT NOT (public.rabota_payroll_snapshot_v3() ? 'orders');
    IF r.price>0 THEN
      ASSERT commission->'accruals' @> jsonb_build_array(jsonb_build_object('order_id',oid,'service_type','diagnostic',
        'kind','order','gross',r.price,'amount',r.manager_due));
    ELSE
      ASSERT NOT EXISTS(SELECT FROM jsonb_array_elements(commission->'accruals') x WHERE x->>'order_id'=oid::text);
    END IF;
    PERFORM set_config('request.jwt.claim.sub',owner_id,true);
    snapshot:=public.rabota_payroll_snapshot_v3();
    SELECT x INTO receipt FROM jsonb_array_elements(snapshot->'accounting_receipts') x WHERE x->>'order_id'=oid::text;
    SELECT x INTO credit FROM jsonb_array_elements(snapshot->'orders') x WHERE x->>'order_id'=oid::text;
    SELECT coalesce(sum((x->>'amount')::numeric),0) INTO fee FROM jsonb_array_elements(snapshot->'manager_payroll_costs') x
      WHERE x->>'order_id'=oid::text AND x->>'service_type'='diagnostic';
    SELECT coalesce(sum((x->>'delta')::numeric),0) INTO trip FROM jsonb_array_elements(snapshot->'travel_events') x
      WHERE x->>'order_id'=oid::text;
    IF r.customer=0 THEN
      ASSERT receipt IS NULL AND credit IS NULL;
    ELSE
      ASSERT receipt @> jsonb_build_object('amount',r.customer,'travel_amount',r.travel,'service_type','diagnostic');
      ASSERT credit @> jsonb_build_object('paid_amount',r.price,'earned_amount',r.master_due-r.travel,
        'company_share',r.company+r.manager_due,'rule_version','diagnostic-1');
    END IF;
    profit:=coalesce((receipt->>'amount')::numeric,0)-coalesce((credit->>'earned_amount')::numeric,0)-fee-trip;
    ASSERT profit=r.company AND fee=r.manager_due AND trip=r.travel;
    IF r.travel=1000 THEN
      refund_id:=gen_random_uuid();
      ASSERT NOT (public.rabota_payroll_refund_v3(oid,r.customer,'Fixture refund',refund_id,false)->>'replayed')::boolean;
      ASSERT (public.rabota_payroll_refund_v3(oid,r.customer,'Fixture refund',refund_id,false)->>'replayed')::boolean;
      ASSERT (public.rabota_payroll_snapshot_v3()->>'earned')::numeric=before_master;
      ASSERT (public.rabota_manager_payroll_v1(manager_id::uuid)->>'earned')::numeric=before_manager;
    END IF;
  END LOOP;
END $cases$;

DO $settings$
DECLARE
  manager_id constant text:='00000000-0000-4000-8000-000000000002';
  owner_id constant text:='00000000-0000-4000-8000-000000000001';
  master_id constant text:='00000000-0000-4000-8000-000000000003';
  other_id constant text:='00000000-0000-4000-8000-000000000004';
  existing uuid:=gen_random_uuid();
  changed uuid:=gen_random_uuid();
  wash uuid:=gen_random_uuid();
  payout_id uuid:=gen_random_uuid();
  before_payroll jsonb;
  snapshot jsonb;
  request uuid:=gen_random_uuid();
  taken boolean;
  trip uuid;
  amount numeric;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',manager_id,true);
  INSERT INTO public.rabota_orders(id,order_number,name,master,price,travel_amount,appointment_date,appointment_time,service_type)
    VALUES(existing,92901,'Before settings','Рауль',3000,0,current_date+950,'15:00','diagnostic');
  PERFORM set_config('request.jwt.claim.sub',owner_id,true);
  before_payroll:=public.rabota_payroll_snapshot_v3();
  ASSERT (public.rabota_business_settings_save_v1('diagnostic',1,
    '{"price":5000,"durationMinutes":45,"ratePercent":33.33,"managerFee":600}',request)->>'revision')::int=2;
  ASSERT public.rabota_payroll_snapshot_v3()=before_payroll;
  PERFORM set_config('request.jwt.claim.sub',manager_id,true);
  INSERT INTO public.rabota_orders(id,order_number,name,master,price,travel_amount,appointment_date,appointment_time,service_type)
    VALUES(changed,92902,'After settings','Рауль',5000,500,current_date+951,'15:00','diagnostic'),
      (wash,92903,'Original formula','Рауль',15000,0,current_date+952,'11:00','flush');
  UPDATE public.rabota_orders SET master='Другой' WHERE id=changed;
  PERFORM public.rabota_record_order_payment(existing,3000,'card');
  PERFORM public.rabota_record_order_payment(wash,15000,'card');
  PERFORM set_config('request.jwt.claim.sub',master_id,true);
  BEGIN
    PERFORM public.rabota_record_order_payment(changed,5500,'card');
    RAISE EXCEPTION 'Master collected another employee payment';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM='Заказ назначен другому мастеру'; END;
  PERFORM set_config('request.jwt.claim.sub',other_id,true);
  PERFORM public.rabota_master_action(changed,'accept');
  PERFORM public.rabota_record_order_payment(changed,5500,'cash');
  snapshot:=public.rabota_payroll_snapshot_v3();
  ASSERT snapshot->>'master_id'=other_id AND (snapshot->>'earned')::numeric=2166.50;
  ASSERT NOT snapshot ?| ARRAY['additional_masters','manager_payroll_costs'];
  ASSERT snapshot->'orders' @> jsonb_build_array(jsonb_build_object('order_id',changed,'earned_amount',1666.50,'rule_version','diagnostic-2'));
  ASSERT NOT EXISTS(SELECT FROM jsonb_array_elements(snapshot->'orders') x WHERE x->>'order_id'=existing::text);
  PERFORM set_config('request.jwt.claim.sub',owner_id,true);
  snapshot:=public.rabota_payroll_snapshot_v3();
  ASSERT snapshot->'orders' @> jsonb_build_array(jsonb_build_object('order_id',existing,'earned_amount',1500,'rule_version','diagnostic-1'));
  -- The existing fixture uses 25% plus 500 for washing.
  ASSERT snapshot->'orders' @> jsonb_build_array(jsonb_build_object('order_id',wash,'earned_amount',4250,'rule_version','fixture-future-rule'));
  ASSERT (SELECT sum((x->>'delta')::numeric) FROM jsonb_array_elements(snapshot->'travel_events') x WHERE x->>'order_id'=changed::text)=0;
  ASSERT snapshot->'additional_masters' @> jsonb_build_array(jsonb_build_object('master_id',other_id,'earned',2166.50,'travel_earned',500));
  ASSERT (public.rabota_staff_payroll_v1(other_id::uuid,true)->'terms'->>'diagnostic')::boolean;
  ASSERT public.rabota_manager_payroll_v1(manager_id::uuid)->'accruals' @> jsonb_build_array(
    jsonb_build_object('order_id',changed,'amount',600),jsonb_build_object('order_id',existing,'amount',250),
    jsonb_build_object('order_id',wash,'amount',500));
  ASSERT NOT (public.rabota_payroll_payout_v3(200,'cash','Fixture payout',payout_id,other_id::uuid)->>'replayed')::boolean;
  ASSERT (public.rabota_payroll_payout_v3(200,'cash','Fixture payout',payout_id,other_id::uuid)->>'replayed')::boolean;
  ASSERT (public.rabota_payroll_snapshot_v3()#>>'{additional_masters,0,due}')::numeric=1966.50;
  PERFORM public.rabota_payroll_refund_v3(changed,5500,'Fixture refund',gen_random_uuid(),true);
  ASSERT (public.rabota_payroll_snapshot_v3()#>>'{additional_masters,0,due}')::numeric=300;
  FOREACH taken IN ARRAY ARRAY[true,false] LOOP
    trip:=gen_random_uuid();
    INSERT INTO public.rabota_orders(id,order_number,name,master,price,travel_amount,appointment_date,appointment_time,service_type)
      VALUES(trip,CASE WHEN taken THEN 92904 ELSE 92905 END,'Cancel','Рауль',3000,500,current_date+955,'16:00','diagnostic');
    UPDATE public.rabota_orders SET status='Отменён',travel_taken=taken WHERE id=trip;
    snapshot:=public.rabota_payroll_snapshot_v3();
    SELECT sum((x->>'delta')::numeric) INTO amount FROM jsonb_array_elements(snapshot->'travel_events') x WHERE x->>'order_id'=trip::text;
    ASSERT amount=(CASE WHEN taken THEN 500 ELSE 0 END);
    ASSERT NOT EXISTS(SELECT FROM jsonb_array_elements(snapshot->'accounting_receipts') x WHERE x->>'order_id'=trip::text);
  END LOOP;
END $settings$;
ROLLBACK;

\echo 'PASS: diagnostics, travel-only and zero totals, refunds, role isolation, immutable rates, second master, commission and company profit'
