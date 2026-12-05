-- Isolated PostgreSQL 17 only. All identities and orders are synthetic.
\set ON_ERROR_STOP on
\ir ../../sql/20261205194000_rabota_manager_payroll.sql
BEGIN;
DO $$ BEGIN
  ASSERT NOT has_function_privilege('anon','public.rabota_manager_payroll_v1(uuid)','EXECUTE');
  ASSERT NOT has_function_privilege('service_role','public.rabota_manager_payroll_payout_v1(uuid,numeric,text,text,uuid)','EXECUTE');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_manager_events','SELECT');
END $$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
DO $$ DECLARE report jsonb; BEGIN
  report:=public.rabota_manager_payroll_v1();
  ASSERT (report->>'configured')::boolean;
  ASSERT (report->>'due')::numeric=0;
  ASSERT (report->'terms'->>'minimum')::numeric=15000;
  BEGIN
    PERFORM public.rabota_manager_payroll_v1('00000000-0000-4000-8000-000000000003');
    RAISE EXCEPTION 'Manager read another employee';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.rabota_manager_payroll_payout_v1('00000000-0000-4000-8000-000000000002',1,'cash','Forbidden',gen_random_uuid());
    RAISE EXCEPTION 'Manager recorded own payout';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.rabota_manager_payroll_save_v1('00000000-0000-4000-8000-000000000002',1,'{}',gen_random_uuid());
    RAISE EXCEPTION 'Manager changed rules';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
-- Insert four unpaid orders. The creator is set by the authenticated actor.
INSERT INTO public.rabota_orders(id,name,master,assigned_user_id,status,price,order_number)
VALUES ('90000000-0000-4000-8000-000000000001','Fixture fee one','Рауль','00000000-0000-4000-8000-000000000003','В работе',14999.99,90001),
 ('90000000-0000-4000-8000-000000000002','Fixture fee boundary','Рауль','00000000-0000-4000-8000-000000000003','В работе',15000,90002),
 ('90000000-0000-4000-8000-000000000003','Fixture fee two','Рауль','00000000-0000-4000-8000-000000000003','В работе',24999.99,90003),
 ('90000000-0000-4000-8000-000000000004','Fixture fee three','Рауль','00000000-0000-4000-8000-000000000003','В работе',25000,90004);
DO $$ BEGIN
  ASSERT (public.rabota_manager_payroll_v1()->>'earned')::numeric=0;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
SELECT public.rabota_record_order_payment('90000000-0000-4000-8000-000000000001',14999.99,'card');
SELECT public.rabota_record_order_payment('90000000-0000-4000-8000-000000000002',15000,'card');
SELECT public.rabota_record_order_payment('90000000-0000-4000-8000-000000000003',24999.99,'cash');
SELECT public.rabota_record_order_payment('90000000-0000-4000-8000-000000000004',25000,'cash');
DO $$ DECLARE r jsonb; p jsonb; duplicate jsonb; BEGIN
  r:=public.rabota_manager_payroll_v1('00000000-0000-4000-8000-000000000002');
  ASSERT (r->>'earned')::numeric=1950;
  ASSERT (r->>'due')::numeric=1950;
  ASSERT jsonb_array_length(r->'accruals')=4;
  ASSERT (r->'months'->0->>'topup')::numeric=13050;
  r:=public.rabota_manager_payroll_save_v1('00000000-0000-4000-8000-000000000002',1,
    '{"threshold1":15000,"threshold2":25000,"fee1":300,"fee2":500,"fee3":700,"minimum":16000,"first_day":20}',
    '91000000-0000-4000-8000-000000000001');
  ASSERT (r->'terms'->>'revision')::int=2 AND (r->>'earned')::numeric=1950;
  duplicate:=public.rabota_manager_payroll_save_v1('00000000-0000-4000-8000-000000000002',1,
    '{"threshold1":15000,"threshold2":25000,"fee1":300,"fee2":500,"fee3":700,"minimum":16000,"first_day":20}',
    '91000000-0000-4000-8000-000000000001');
  ASSERT (duplicate->'terms'->>'revision')::int=2;
  p:=public.rabota_manager_payroll_payout_v1('00000000-0000-4000-8000-000000000002',500,'card','Fixture payout','91000000-0000-4000-8000-000000000002');
  duplicate:=public.rabota_manager_payroll_payout_v1('00000000-0000-4000-8000-000000000002',500,'card','Fixture payout','91000000-0000-4000-8000-000000000002');
  ASSERT p->>'id'=duplicate->>'id' AND (duplicate->>'due')::numeric=1450;
  BEGIN
    PERFORM public.rabota_manager_payroll_payout_v1('00000000-0000-4000-8000-000000000002',1450.01,'cash','Too much',gen_random_uuid());
    RAISE EXCEPTION 'Overpayment accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  ASSERT EXISTS(SELECT 1 FROM jsonb_array_elements(public.rabota_payroll_snapshot_v3()->'accounting_payouts') x WHERE x->>'id'=p->>'id');
  ASSERT (SELECT sum((x->>'amount')::numeric) FROM jsonb_array_elements(public.rabota_payroll_snapshot_v3()->'manager_payroll_costs') x)=1950;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
INSERT INTO public.rabota_orders(id,name,master,assigned_user_id,status,price,order_number)
VALUES('90000000-0000-4000-8000-000000000005','Fixture revised fee','Рауль','00000000-0000-4000-8000-000000000003','В работе',12000,90005);
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
SELECT public.rabota_record_order_payment('90000000-0000-4000-8000-000000000005',12000,'card');
DO $$ BEGIN
 ASSERT (public.rabota_manager_payroll_v1('00000000-0000-4000-8000-000000000002')->>'earned')::numeric=2250;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
DO $$ BEGIN
  BEGIN
    PERFORM public.rabota_manager_payroll_v1('00000000-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'Master received manager data';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  ASSERT NOT (public.rabota_payroll_snapshot_v3() ? 'manager_payroll_costs');
END $$;
RESET ROLE;
-- Shift synthetic facts into the previous month to test month-close without manipulating real time.
UPDATE private.rabota_manager_rules SET effective_at=(date_trunc('month',now() AT TIME ZONE 'Europe/Moscow')-interval '1 month') AT TIME ZONE 'Europe/Moscow'
 WHERE revision=1 AND member_id='00000000-0000-4000-8000-000000000002';
UPDATE private.rabota_manager_events SET occurred_at=(date_trunc('month',now() AT TIME ZONE 'Europe/Moscow')-interval '10 days') AT TIME ZONE 'Europe/Moscow'
 WHERE revision=1 AND member_id='00000000-0000-4000-8000-000000000002';
DO $$ BEGIN
  ASSERT private.rabota_manager_close_months()=1;
  ASSERT private.rabota_manager_close_months()=0;
  ASSERT (SELECT amount FROM private.rabota_manager_months WHERE member_id='00000000-0000-4000-8000-000000000002')=13050;
  ASSERT (SELECT count(*) FROM public.rabota_finance_operations WHERE kind='manager_payout')=1;
  ASSERT (SELECT sum(amount) FROM private.rabota_manager_events)=2250;
END $$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
DO $$ BEGIN
  ASSERT (public.rabota_manager_payroll_v1()->>'earned')::numeric=15300;
  ASSERT (public.rabota_manager_payroll_v1()->>'due')::numeric=14800;
END $$;
-- Owner refunds a fully paid order after its commission's month was closed.
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
SELECT public.rabota_payroll_refund_v3('90000000-0000-4000-8000-000000000001',14999.99,'Synthetic refund','91000000-0000-4000-8000-000000000004',NULL::boolean);
SELECT public.rabota_payroll_refund_v3('90000000-0000-4000-8000-000000000001',14999.99,'Synthetic refund','91000000-0000-4000-8000-000000000004',NULL::boolean);
DO $$ DECLARE r jsonb; p uuid; BEGIN
  r:=public.rabota_manager_payroll_v1('00000000-0000-4000-8000-000000000002');
  ASSERT (r->>'earned')::numeric=15050;
  ASSERT (r->>'due')::numeric=14550;
  ASSERT (SELECT count(*) FROM jsonb_array_elements(r->'accruals') x WHERE x->>'kind'='refund')=1;
  SELECT id INTO p FROM public.rabota_finance_operations WHERE request_id='91000000-0000-4000-8000-000000000002';
  ASSERT p IS NOT NULL;
  BEGIN
    PERFORM public.rabota_finance_void(p);
    RAISE EXCEPTION 'Generic void accepted for manager salary';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
  ASSERT (SELECT amount FROM private.rabota_manager_months WHERE member_id='00000000-0000-4000-8000-000000000002')=13050;
END $$;
ROLLBACK;
\echo 'PASS: manager payroll scope, tier boundaries, immutable rules, retry-safe payment and month close'
