-- Only on the disposable local payments replica with access-seed and wallet-settings.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6 OR NOT EXISTS(
   SELECT FROM public.rabota_members WHERE user_id='00000000-0000-4000-8000-000000000002' AND master_name='QA 2')
   OR EXISTS(SELECT FROM vault.decrypted_secrets) THEN RAISE EXCEPTION 'Isolated fixture required'; END IF;
 ASSERT NOT has_function_privilege('anon','public.rabota_payment_staff_v1(uuid)','EXECUTE');
 ASSERT NOT has_function_privilege('authenticated','private.rabota_payment_holder_statement(uuid,boolean,date,date)','EXECUTE');
 ASSERT NOT has_function_privilege('authenticated','private.rabota_payment_staff_totals()','EXECUTE');
 ASSERT NOT has_function_privilege('authenticated','private.rabota_payment_salary_due()','EXECUTE');
END $$;

CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),'session_id',pg_temp.employee(n))::text,true);
END $$;
CREATE FUNCTION pg_temp.grant_access(n int,permissions jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE profile jsonb;
BEGIN
 PERFORM pg_temp.login(1);
 profile:=public.rabota_access_v1(pg_temp.employee(n));
 PERFORM public.rabota_set_access_v1(pg_temp.employee(n),(profile->>'revision')::int,
   profile->'overrides'||permissions,gen_random_uuid());
END $$;
CREATE FUNCTION pg_temp.denied(n int,subject int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_temp.login(n);
 PERFORM public.rabota_payment_staff_v1(pg_temp.employee(subject));
 RAISE EXCEPTION 'Unexpected statement access';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
CREATE FUNCTION pg_temp.book(recipient text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE job uuid;
BEGIN
 PERFORM pg_temp.login(3);
 INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,travel_amount,service_type,radiators)
 VALUES('QA staff','QA 2',date '2027-03-15'+(SELECT count(*)::int FROM public.rabota_orders),'11:00','В работе',
        10000,1000,'flush',5)
 RETURNING id INTO job;
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_order_money_v1(job,(SELECT updated_at FROM public.rabota_orders WHERE id=job),
   gen_random_uuid(),'pay',jsonb_build_object('service',1000000,'travel',100000,'total',1100000,'cash',900000,'card',200000,
     'receiver',recipient,'radiators',5,'loops',NULL,'discount',0));
 RETURN job;
END $$;

SET LOCAL ROLE authenticated;
DO $$ BEGIN
 PERFORM pg_temp.login(3);
 ASSERT public.rabota_payment_staff_v1() @> '{"role":"manager","due":0}';
 PERFORM pg_temp.denied(3,4);
 PERFORM pg_temp.denied(4,3);
 PERFORM pg_temp.denied(3,2);
 PERFORM pg_temp.denied(5,5);
 PERFORM pg_temp.denied(2,2);
 PERFORM pg_temp.login(1);
 ASSERT public.rabota_payment_staff_v1(pg_temp.employee(2)) @> '{"holder":true,"due":0}';
END $$;
RESET ROLE;

DO $$
DECLARE job uuid; s jsonb; m jsonb; p jsonb; balance bigint; movement uuid;
BEGIN
 PERFORM pg_temp.login(1);
 balance:=private.rabota_payment_salary_due();
 job:=pg_temp.book('master');
 ASSERT private.rabota_payment_salary_due()-balance=25000,'The order pays the master directly, only the manager is due';
 s:=public.rabota_payment_staff_v1(pg_temp.employee(2));
 ASSERT s @> '{"holder":true,"earned":750000,"paid":750000,"due":0}';
 ASSERT s->'history' @> '[{"kind":"held","amount":750000}]';
 PERFORM pg_temp.login(2);
 p:=public.rabota_raul_earnings_v1(date '2026-12-20',(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date);
 ASSERT p->'orders' @> (s->'statement') AND jsonb_array_length(s->'statement')=1 AND p @> '{"due":0,"received":750000}';
 PERFORM pg_temp.login(3);
 m:=public.rabota_payment_staff_v1();
 ASSERT m @> '{"earned":25000,"paid":0,"due":25000,"configured":true,"months":[{"minimum":1500000,"closed":false,"topup":1475000}]}';
 ASSERT m->'history'->0->>'order_id'=job::text AND m->'history'->0->>'amount'='25000';
 ASSERT m->'activity' @> '[{"booked":1,"paid":1}]';
 ASSERT NOT (m ?| ARRAY['staff','statement','name','salary_due']);
 PERFORM pg_temp.login(4);
 ASSERT public.rabota_payment_staff_v1() @> '{"configured":false,"due":0,"history":[]}';
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_manager_payroll_payout_v1(pg_temp.employee(3),100.01,'card','QA',gen_random_uuid());
 ASSERT private.rabota_payment_salary_due()-balance=14999;
 PERFORM pg_temp.login(3);
 m:=public.rabota_payment_staff_v1();
 ASSERT m @> '{"paid":10001,"due":14999,"history":[{"kind":"payout","amount":10001,"card":10001,"cash":0}]}';

 -- Both cash legs represent one payout. Salary totals, cash, and statement
 -- must agree after a mixed payment and after its symmetric void.
 PERFORM pg_temp.login(1);
 p:=public.rabota_payments_v1();
 PERFORM public.rabota_payment_action_v1('start',gen_random_uuid(),
   jsonb_build_object('cash',1000000,'card',1000000,'version',p->>'version'));
 movement:=(public.rabota_payment_action_v1('payout',gen_random_uuid(),
   jsonb_build_object('cash',5001,'card',9998,'date',m->>'today','member_id',pg_temp.employee(3)))->>'id')::uuid;
 ASSERT private.rabota_payment_salary_due()=balance;
 m:=public.rabota_payment_staff_v1(pg_temp.employee(3));
 ASSERT m @> '{"paid":25000,"due":0,"history":[{"kind":"payout","amount":14999,"card":9998,"cash":5001}]}';
 ASSERT jsonb_array_length(m->'history')=3;
 PERFORM pg_temp.grant_access(3,'{"salary.cashboxes":["cash"],"orders.scope":"assigned"}');
 PERFORM pg_temp.login(3);
 m:=public.rabota_payment_staff_v1();
 ASSERT jsonb_array_length(m->'history')=1 AND m @> '{"due":0,"restricted":true}';
 ASSERT m->'activity'='[]' AND NOT (m->'history'->0 ? 'order_id');
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_payment_action_v1('void',gen_random_uuid(),jsonb_build_object('id',movement,'reason','QA исправление'));
 ASSERT private.rabota_payment_salary_due()-balance=14999;
 PERFORM pg_temp.grant_access(3,'{"salary.cashboxes":["cash"],"orders.enabled":false}');
 PERFORM pg_temp.login(3);
 m:=public.rabota_payment_staff_v1();
 ASSERT m @> '{"restricted":true,"due":14999}' AND NOT m?'activity';
 ASSERT jsonb_array_length(m->'history')=1 AND NOT (m->'history'->0 ?| ARRAY['order_id','order_number','service_type']);
 PERFORM pg_temp.grant_access(3,'{"salary.enabled":false}');
 PERFORM pg_temp.denied(3,3);
 PERFORM pg_temp.login(1);
 ASSERT public.rabota_payment_staff_v1(pg_temp.employee(3)) @> '{"paid":10001,"due":14999}';
 ASSERT private.rabota_payment_salary_due()-balance=14999;

 PERFORM pg_temp.grant_access(3,'{"salary.enabled":true,"orders.enabled":true,"orders.scope":"all"}');
 job:=pg_temp.book('company');
 ASSERT private.rabota_payment_salary_due()-balance=789999;
 s:=public.rabota_payment_staff_v1(pg_temp.employee(2));
 ASSERT s @> '{"holder":true,"earned":1500000,"paid":750000,"due":750000}';
 ASSERT jsonb_array_length(s->'statement')=2;
 ASSERT (public.rabota_payments_v1()->>'salary_due')::bigint=balance+789999;
 -- Move the synthetic manager's two fees into the previous month. The
 -- minimum is payable only once the existing closing function posts it.
 UPDATE private.rabota_manager_rules SET effective_at=(date_trunc('month',now() AT TIME ZONE 'Europe/Moscow')-
   interval '1 month') AT TIME ZONE 'Europe/Moscow' WHERE member_id=pg_temp.employee(3);
 UPDATE private.rabota_manager_events SET occurred_at=(date_trunc('month',now() AT TIME ZONE 'Europe/Moscow')-
   interval '5 days') AT TIME ZONE 'Europe/Moscow' WHERE member_id=pg_temp.employee(3);
 ASSERT private.rabota_manager_close_months()=1;
 ASSERT private.rabota_manager_close_months()=0;
 PERFORM pg_temp.login(3);
 m:=public.rabota_payment_staff_v1();
 ASSERT m @> '{"earned":1500000,"paid":10001,"due":1489999,"months":[{"closed":true,"topup":1450000}]}';
 ASSERT m->'history' @> '[{"kind":"minimum","amount":1450000}]';
 PERFORM pg_temp.login(1);
 UPDATE public.rabota_members SET blocked_at=now() WHERE user_id=pg_temp.employee(3);
 PERFORM pg_temp.denied(3,3);
 PERFORM pg_temp.login(1);
 ASSERT public.rabota_payment_staff_v1(pg_temp.employee(3)) @> '{"active":false,"paid":10001,"due":1489999}';
 ASSERT private.rabota_payment_salary_due()-balance=2239999;
END $$;

DO $$
DECLARE job uuid; balance bigint; s jsonb;
BEGIN
 PERFORM pg_temp.login(1);
 balance:=private.rabota_payment_salary_due();
 INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,travel_amount,service_type,radiators)
 VALUES('QA staff helper','QA 2','2027-09-10','13:00','В работе',10000,1000,'flush',5) RETURNING id INTO job;
 PERFORM public.rabota_helper_assign_v1(job,0,'assign',pg_temp.employee(5));
 PERFORM pg_temp.login(5);
 PERFORM public.rabota_helper_report_v1(job);
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_helper_assign_v1(job,2,'confirm');
 PERFORM public.rabota_order_money_v1(job,(SELECT updated_at FROM public.rabota_orders WHERE id=job),gen_random_uuid(),
   'pay','{"service":1000000,"travel":100000,"total":1100000,"cash":1100000,"card":0,"receiver":"master","radiators":5,"loops":null,"discount":0}');
 s:=public.rabota_payment_staff_v1(pg_temp.employee(5));
 ASSERT s @> '{"earned":150000,"paid":0,"due":150000,"history":[{"kind":"assistance","amount":150000}]}';
 ASSERT private.rabota_payment_salary_due()-balance=150000;
 PERFORM public.rabota_payment_action_v1('payout',gen_random_uuid(),
   jsonb_build_object('cash',25000,'card',75000,'date',s->>'today','member_id',pg_temp.employee(5)));
 ASSERT private.rabota_payment_salary_due()-balance=50000;
 ASSERT public.rabota_payment_staff_v1(pg_temp.employee(5)) @> '{"paid":100000,"due":50000}';
END $$;
ROLLBACK;
