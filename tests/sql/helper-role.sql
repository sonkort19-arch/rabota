-- Synthetic order and employee IDs; rollback all test activity.
\set ON_ERROR_STOP on
\ir ../../sql/rabota_client_source_20261118.sql
\ir ../../sql/20261205213000_rabota_helper_role.sql
\ir ../../sql/20261214160000_rabota_helper_client_source.sql
BEGIN;
UPDATE private.rabota_payroll_policy_v3 SET rate=0.50,bonus=1500;
INSERT INTO auth.users(id,email,email_confirmed_at,raw_user_meta_data)
 VALUES ('a5000000-0000-4000-8000-000000000001','helper1@example.invalid',now(),'{}'),
 ('a5000000-0000-4000-8000-000000000002','helper2@example.invalid',now(),'{}');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
DO $$ BEGIN
 ASSERT public.rabota_helper_ready_v1();
 ASSERT NOT has_function_privilege('anon','private.rabota_helper_orders()','EXECUTE');
 ASSERT NOT has_function_privilege('anon','public.rabota_helper_payroll_v1(uuid)','EXECUTE');
 ASSERT NOT has_table_privilege('authenticated','private.rabota_helper_assignments','SELECT');
 ASSERT NOT has_table_privilege('authenticated','private.rabota_helper_notices','SELECT');
 PERFORM public.rabota_staff_invite('a5000000-0000-4000-8000-000000000011',encode(sha256(convert_to(repeat('a',64),'UTF8')),'hex'),
  'Помощник QA 1','+79990000001','helper1@example.invalid','helper',ARRAY[]::text[],ARRAY[]::text[]);
 PERFORM public.rabota_staff_invite('a5000000-0000-4000-8000-000000000012',encode(sha256(convert_to(repeat('b',64),'UTF8')),'hex'),
  'Помощник QA 2','+79990000002','helper2@example.invalid','helper',ARRAY[]::text[],ARRAY[]::text[]);
 BEGIN
  PERFORM public.rabota_staff_invite(gen_random_uuid(),encode(sha256(convert_to(repeat('c',64),'UTF8')),'hex'),
   'Недопустимый модуль','+79990000003','helper3@example.invalid','helper',ARRAY[]::text[],ARRAY['clients']);
  RAISE EXCEPTION 'Helper gained clients';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','a5000000-0000-4000-8000-000000000001',true);
DO $$ BEGIN
 ASSERT public.rabota_staff_accept_invite(repeat('a',64))->>'role'='helper';
 ASSERT public.rabota_helper_access_v1()->>'employee_id'=auth.uid()::text;
 ASSERT private.rabota_my_role() IS NULL;
 ASSERT EXISTS(SELECT 1 FROM public.rabota_members WHERE user_id=auth.uid());
 ASSERT NOT EXISTS(SELECT 1 FROM public.rabota_orders);
 ASSERT NOT EXISTS(SELECT 1 FROM public.rabota_finance_operations);
 ASSERT jsonb_array_length(public.rabota_helper_orders_v1())=0;
 BEGIN PERFORM public.rabota_staff_list(); RAISE EXCEPTION 'Helper read staff'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.rabota_helper_payroll_v1('a5000000-0000-4000-8000-000000000002'); RAISE EXCEPTION 'Helper read other salary'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','a5000000-0000-4000-8000-000000000002',true);
SELECT public.rabota_staff_accept_invite(repeat('b',64));
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
INSERT INTO public.rabota_orders(id,order_number,name,master,assigned_user_id,status,price,travel_amount,appointment_date,appointment_time)
VALUES ('a5000000-0000-4000-8000-000000000021',19501,'Fixture helper','Рауль','00000000-0000-4000-8000-000000000003','В работе',20000,1000,current_date,'10:00'),
 ('a5000000-0000-4000-8000-000000000022',19502,'Fixture solo','Рауль','00000000-0000-4000-8000-000000000003','В работе',20000,0,current_date,'14:00');
DO $$ BEGIN
 ASSERT (public.rabota_helper_assign_v1('a5000000-0000-4000-8000-000000000021',0,'assign','a5000000-0000-4000-8000-000000000001')->>'revision')::int=1;
 BEGIN PERFORM public.rabota_record_order_payment('a5000000-0000-4000-8000-000000000021',21000,'card'); RAISE EXCEPTION 'Unconfirmed participation paid'; EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','a5000000-0000-4000-8000-000000000001',true);
DO $$ DECLARE source text; BEGIN
 ASSERT jsonb_array_length(public.rabota_helper_orders_v1())=1;
 ASSERT (public.rabota_helper_orders_v1()->0->>'number')::int=19501;
 ASSERT public.rabota_helper_orders_v1()->0->>'client_source'='';
 FOREACH source IN ARRAY ARRAY['telegram','unknown','arbitrary fixture text','2gis'] LOOP
  PERFORM set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
  UPDATE public.rabota_orders SET client_source=source WHERE id='a5000000-0000-4000-8000-000000000021';
  PERFORM set_config('request.jwt.claim.sub','a5000000-0000-4000-8000-000000000001',true);
  ASSERT public.rabota_helper_orders_v1()->0->>'client_source'=
    CASE WHEN source IN ('telegram','2gis') THEN source ELSE '' END;
 END LOOP;
 ASSERT NOT (public.rabota_helper_orders_v1()->0 ? 'price');
 ASSERT public.rabota_helper_report_v1('a5000000-0000-4000-8000-000000000021');
 ASSERT public.rabota_helper_report_v1('a5000000-0000-4000-8000-000000000021');
 BEGIN PERFORM public.rabota_helper_report_v1('a5000000-0000-4000-8000-000000000022'); RAISE EXCEPTION 'Helper reported unassigned order'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.rabota_helper_assign_v1('a5000000-0000-4000-8000-000000000021',2,'confirm'); RAISE EXCEPTION 'Helper confirmed own participation'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.rabota_helper_payout_v1(auth.uid(),1,'cash','Forbidden',gen_random_uuid()); RAISE EXCEPTION 'Helper paid self'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 ASSERT (public.rabota_helper_payroll_v1()->>'earned')::numeric=0;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
DO $$ BEGIN
 ASSERT (public.rabota_helper_assign_v1('a5000000-0000-4000-8000-000000000021',2,'confirm')->>'confirmed')::boolean;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
SELECT public.rabota_record_order_payment('a5000000-0000-4000-8000-000000000021',21000,'card');
SELECT public.rabota_record_order_payment('a5000000-0000-4000-8000-000000000022',20000,'card');
DO $$ DECLARE h constant uuid:='a5000000-0000-4000-8000-000000000001'; p jsonb; q jsonb; k uuid:=gen_random_uuid(); BEGIN
 ASSERT (public.rabota_helper_payroll_v1(h)->>'due')::numeric=1500;
 p:=public.rabota_helper_payout_v1(h,1000,'card','Fixture payout',k);
 q:=public.rabota_helper_payout_v1(h,1000,'card','Fixture payout',k);
 ASSERT p->>'id'=q->>'id';
 ASSERT (q->>'due')::numeric=500;
 BEGIN PERFORM public.rabota_helper_payout_v1(h,501,'card','Too much',gen_random_uuid()); RAISE EXCEPTION 'Excessive payout'; EXCEPTION WHEN check_violation THEN NULL; END;
 ASSERT EXISTS(SELECT FROM jsonb_array_elements(public.rabota_payroll_snapshot_v3()->'accounting_payouts') x WHERE x->>'id'=p->>'id');
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 PERFORM public.rabota_payroll_refund_v3('a5000000-0000-4000-8000-000000000021',21000,'Fixture refund',gen_random_uuid(),false);
 ASSERT (public.rabota_helper_payroll_v1(h)->>'overpaid')::numeric=1000;
END $$;
RESET ROLE;
DO $$ BEGIN
 ASSERT EXISTS(SELECT 1 FROM private.rabota_payroll_earnings_v3 WHERE order_id='a5000000-0000-4000-8000-000000000021'
  AND earned_amount=10000 AND helper_amount=1500 AND company_share=8500);
 ASSERT EXISTS(SELECT 1 FROM private.rabota_payroll_earnings_v3 WHERE order_id='a5000000-0000-4000-8000-000000000022'
  AND earned_amount=11500 AND helper_amount=0 AND company_share=8500);
 ASSERT (SELECT count(*) FROM public.rabota_finance_operations WHERE master_user_id='a5000000-0000-4000-8000-000000000001' AND kind='helper_payout')=1;
END $$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','a5000000-0000-4000-8000-000000000002',true);
DO $$ BEGIN
 ASSERT jsonb_array_length(public.rabota_helper_orders_v1())=0;
 ASSERT (public.rabota_helper_payroll_v1()->>'earned')::numeric=0;
 ASSERT jsonb_array_length(public.rabota_helper_notices_v1())=0;
END $$;
RESET ROLE;
UPDATE public.rabota_members SET active=false,blocked_at=clock_timestamp() WHERE user_id='a5000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','a5000000-0000-4000-8000-000000000001',true);
DO $$ BEGIN
 ASSERT NOT EXISTS(SELECT 1 FROM public.rabota_orders);
 BEGIN PERFORM public.rabota_helper_orders_v1(); RAISE EXCEPTION 'Blocked helper read schedule'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.rabota_helper_access_v1(); RAISE EXCEPTION 'Blocked helper accessed workspace'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.rabota_helper_payroll_v1(); RAISE EXCEPTION 'Blocked helper accessed payroll'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;
\echo 'PASS: helper invites, isolated access, assigned order sources, participation, bonus split, refund and idempotent payout'
