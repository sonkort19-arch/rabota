-- Only on the disposable local payments replica with access-seed and wallet-settings.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6
   OR (SELECT count(*) FROM public.rabota_members WHERE full_name LIKE 'QA _')<>6
   OR EXISTS(SELECT FROM public.rabota_orders WHERE paid OR assigned_user_id::text NOT LIKE '00000000-0000-4000-8000-00000000000_')
   OR EXISTS(SELECT FROM private.rabota_payment_sources)
   OR EXISTS(SELECT FROM vault.decrypted_secrets) OR EXISTS(SELECT FROM private.rabota_payroll_baseline)
   OR EXISTS(SELECT FROM private.rabota_payment_opening) THEN RAISE EXCEPTION 'Isolated fixture required'; END IF;
 ASSERT NOT has_table_privilege('authenticated','private.rabota_manager_classified_postings','SELECT');
 ASSERT NOT has_table_privilege('authenticated','private.rabota_manager_payable_postings','SELECT');
 ASSERT NOT has_table_privilege('anon','private.rabota_manager_payable_postings','SELECT');
END $$;

CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),'session_id',pg_temp.employee(n))::text,true);
END $$;
CREATE FUNCTION pg_temp.qa_order(day date,price numeric) RETURNS TABLE(id uuid,order_number int) LANGUAGE sql AS $$
 INSERT INTO public.rabota_orders AS o(name,master,appointment_date,appointment_time,status,price,travel_amount,service_type,radiators)
 VALUES('QA fixed','QA 2',$1,'11:00','В работе',$2,0,'flush',4)
 RETURNING o.id,o.order_number
$$;

-- A real order RPC in the first, still open month must keep its author,
-- commission and profitability facts without creating another payable.
SAVEPOINT active_month;
DO $$
DECLARE manager uuid:=pg_temp.employee(3); job uuid; s jsonb;
 today date:=(now() AT TIME ZONE 'Europe/Moscow')::date;
 started timestamptz; credit uuid; raw_earned bigint;
BEGIN
 PERFORM pg_temp.login(3);
 SELECT id INTO STRICT job FROM pg_temp.qa_order('2028-07-12',8654.31);
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_order_money_v1(job,(SELECT updated_at FROM public.rabota_orders WHERE id=job),
   gen_random_uuid(),'pay',jsonb_build_object('service',865431,'travel',0,'total',865431,'cash',865431,'card',0,
     'receiver','master','radiators',4,'loops',NULL,'discount',0));
 SELECT earned INTO STRICT raw_earned FROM private.rabota_payment_staff_totals() WHERE id=manager;
 ASSERT raw_earned>0;
 PERFORM public.rabota_payment_action_v1('start',gen_random_uuid(),
   jsonb_build_object('cash',330000,'card',430000,'version',public.rabota_payments_v1()->>'version'));
 SELECT started_at INTO STRICT started FROM private.rabota_payment_opening;
 credit:=private.rabota_reconcile_opening(auth.uid(),manager,started,today,93431,raw_earned,0,'QA open period',today,147219);
 ASSERT EXISTS(SELECT FROM private.rabota_manager_classified_postings WHERE order_id=job AND fixed_id=credit);
 PERFORM pg_temp.login(3);
 SELECT id INTO STRICT job FROM pg_temp.qa_order('2028-07-14',8654.31);
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_order_money_v1(job,(SELECT updated_at FROM public.rabota_orders WHERE id=job),
   gen_random_uuid(),'pay',jsonb_build_object('service',865431,'travel',0,'total',865431,'cash',865431,'card',0,
     'receiver','master','radiators',4,'loops',NULL,'discount',0));
 ASSERT EXISTS(SELECT FROM private.rabota_manager_events WHERE order_id=job AND member_id=manager AND amount>0);
 ASSERT EXISTS(SELECT FROM private.rabota_manager_classified_postings WHERE order_id=job AND fixed_id=credit);
 ASSERT private.rabota_reconcile_opening(auth.uid(),manager,started,today,93431,raw_earned,0,'QA open period',today,147219)=credit;
 s:=public.rabota_manager_payroll_v1(manager);
 ASSERT s @> '{"earned":1472.19,"paid":934.31,"due":537.88,"months":[{"fixed":1472.19,"topup":0,"closed":false}]}';
 ASSERT jsonb_array_length(s->'accruals')=1 AND jsonb_array_length(s->'payouts')=0;
 ASSERT (SELECT sum((c->>'amount')::bigint)=147219 FROM jsonb_array_elements(public.rabota_payment_income_v1()->'manager') c);
 ASSERT private.rabota_payments_stock() @> '{"cash":330000,"card":430000}';
 s:=public.rabota_payment_staff_v1(manager);
 ASSERT s @> '{"earned":147219,"paid":93431,"due":53788,"months":[{"fixed":147219,"topup":0,"closed":false}],
   "history":[{"kind":"fixed","amount":147219},{"kind":"opening","amount":93431}]}';
 ASSERT jsonb_array_length(s->'history')=2 AND (s->'months'->0->>'work_from')::date=today;
 ASSERT NOT EXISTS (SELECT FROM jsonb_array_elements(s->'history') r WHERE r ?| ARRAY['cash','card','order_id','method']);

 -- The ordinary cancellation option is not a deduction from an agreed
 -- fixed month, even if part of the fixed amount has not yet been paid.
 PERFORM public.rabota_order_money_v1(job,(SELECT updated_at FROM public.rabota_orders WHERE id=job),gen_random_uuid(),
   'refund','{"reason":"QA","total":865431,"manager":"cancel","payer":"master","allocation":"original"}');
 ASSERT EXISTS(SELECT FROM private.rabota_order_money_events WHERE order_id=job AND action='refund'
   AND facts @> '{"manager_decision":"cancel","manager_cancelled":0}' AND facts->'manager'=prior->'manager');
 ASSERT NOT EXISTS(SELECT FROM private.rabota_manager_events WHERE order_id=job AND kind='refund');
 ASSERT (SELECT sum((c->>'amount')::bigint)=147219 FROM jsonb_array_elements(public.rabota_payment_income_v1()->'manager') c);
 PERFORM pg_temp.login(3);
 ASSERT public.rabota_manager_payroll_v1() @> '{"earned":1472.19,"paid":934.31,"due":537.88}';
 ASSERT public.rabota_payment_staff_v1()->'history'=s->'history';
END $$;
ROLLBACK TO active_month;

DO $$
DECLARE manager uuid:=pg_temp.employee(3); other uuid:=pg_temp.employee(4);
 this_month date:=date_trunc('month',now() AT TIME ZONE 'Europe/Moscow')::date;
 prev date:=(this_month-interval '1 month')::date;
 day_zero timestamptz:=this_month::timestamp AT TIME ZONE 'Europe/Moscow';
 s jsonb; first_job record; second_job record; third_job record; stock jsonb;
BEGIN
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_payment_action_v1('start',gen_random_uuid(),
   jsonb_build_object('cash',3000000,'card',3400000,'version',public.rabota_payments_v1()->>'version'));
 stock:=private.rabota_payments_stock();
 UPDATE private.rabota_manager_rules SET effective_at=prev::timestamp AT TIME ZONE 'Europe/Moscow',minimum=18765
 WHERE member_id=manager AND revision=1;
 INSERT INTO private.rabota_manager_rules(member_id,revision,effective_at,threshold1,threshold2,fee1,fee2,fee3,minimum,first_day,request_id)
 VALUES(other,1,prev::timestamp AT TIME ZONE 'Europe/Moscow',17500,26000,225,475,675,14678,18,gen_random_uuid());

 PERFORM pg_temp.login(3);
 SELECT * INTO STRICT first_job FROM pg_temp.qa_order('2028-07-15',9700);
 SELECT * INTO STRICT second_job FROM pg_temp.qa_order('2028-07-16',30700);
 SELECT * INTO STRICT third_job FROM pg_temp.qa_order('2028-07-17',9700);
 PERFORM pg_temp.login(1);
 INSERT INTO private.rabota_manager_events(order_id,kind,member_id,revision,order_number,gross,amount,occurred_at) VALUES
   (first_job.id,'order',manager,1,first_job.order_number,9700,225,(prev+8)::timestamp AT TIME ZONE 'Europe/Moscow'),
   (second_job.id,'order',manager,1,second_job.order_number,30700,675,day_zero-interval '1 microsecond');
 ASSERT public.rabota_manager_payroll_v1(manager) @> '{"earned":900,"due":900,"opening_paid":0,"opening_day":null}';
 INSERT INTO private.rabota_payroll_baseline(member_id,role,cutoff,settled_on,settled,work_from,fixed,month,approved_by,basis,prior_earned,prior_paid)
 SELECT manager,'manager',started_at,prev+17,341025,prev+3,982057,prev,pg_temp.employee(1),'QA prior settlement',90000,0
 FROM private.rabota_payment_opening;
 s:=public.rabota_manager_payroll_v1(manager);
 ASSERT s @> '{"earned":9820.57,"paid":3410.25,"opening_paid":3410.25,"due":6410.32,"overpaid":0,
   "accruals":[{"kind":"minimum","fixed":true,"amount":9820.57}],"payouts":[],"terms":{"minimum":18765}}';
 ASSERT (s->>'opening_day')::date=prev+17 AND jsonb_array_length(s->'payouts')=0 AND jsonb_array_length(s->'accruals')=1;
 ASSERT s->'months'->1 @> '{"earned":9820.57,"fixed":9820.57,"minimum":9820.57,"topup":0,"closed":true}';
 ASSERT (s->'months'->1->>'work_from')::date=prev+3;
 ASSERT s->'months'->0 @> '{"earned":0,"minimum":18765,"fixed":null,"topup":18765,"closed":false}';
 ASSERT (SELECT earned=982057 AND paid=341025 AND due=641032 FROM private.rabota_payment_staff_totals() WHERE id=manager);
 ASSERT (SELECT count(*)=2 AND sum(amount)=900 FROM private.rabota_manager_postings WHERE member_id=manager);
 ASSERT (private.rabota_payments_stock()-'salary_due')=(stock-'salary_due');
 ASSERT NOT EXISTS(SELECT FROM public.rabota_finance_operations WHERE master_user_id=manager AND kind='manager_payout');
 ASSERT private.rabota_payment_later_earnings(manager,'manager',(prev+16)::timestamp AT TIME ZONE 'Europe/Moscow')=641032;
 ASSERT private.rabota_payment_later_earnings(manager,'manager',(prev+17)::timestamp AT TIME ZONE 'Europe/Moscow')=0;

 -- A new month's commission is payable; a delayed reversal of the prior
 -- included commission must neither reduce it nor increase the top-up.
 INSERT INTO private.rabota_manager_events(order_id,kind,member_id,revision,order_number,gross,amount,occurred_at) VALUES
   (first_job.id,'refund',manager,1,first_job.order_number,9700,-225,day_zero),
   (third_job.id,'order',manager,1,third_job.order_number,9700,225,day_zero);
 ASSERT private.rabota_manager_month_earned(manager,prev)=9820.57;
 ASSERT private.rabota_manager_month_earned(manager,this_month)=225;
 ASSERT private.rabota_payment_later_earnings(manager,'manager',day_zero-interval '1 microsecond')=22500;
 ASSERT (SELECT sum((c->>'amount')::numeric)=10045.57 AND count(*) FILTER(WHERE c->>'order_id' IS NOT NULL)=4
   FROM jsonb_array_elements(private.rabota_manager_costs()) c);
 ASSERT private.rabota_manager_close_months()=1;
 ASSERT private.rabota_manager_close_months()=0;
 ASSERT NOT EXISTS(SELECT FROM private.rabota_manager_months WHERE member_id=manager AND month=prev);
 ASSERT public.rabota_manager_payroll_v1(other) @> '{"earned":14678,"due":14678,"opening_paid":0,"opening_day":null}';
 ASSERT public.rabota_manager_payroll_v1(manager) @> '{"earned":10045.57,"paid":3410.25,"due":6635.32,
   "months":[{"earned":225,"minimum":18765,"topup":18540,"closed":false}]}';
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE manager uuid:=pg_temp.employee(3); req uuid:=gen_random_uuid(); s jsonb;
BEGIN
 PERFORM pg_temp.login(4);
 BEGIN
   PERFORM public.rabota_manager_payroll_v1(manager);
   RAISE EXCEPTION 'Another manager must not see the agreement';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM pg_temp.login(3);
 ASSERT public.rabota_manager_payroll_v1() @> '{"earned":10045.57,"opening_paid":3410.25,"due":6635.32}';
 PERFORM pg_temp.login(1);
 BEGIN
   PERFORM public.rabota_manager_payroll_payout_v1(manager,6635.33,'card','QA',gen_random_uuid());
   RAISE EXCEPTION 'Payout must be limited to the remaining balance';
 EXCEPTION WHEN check_violation THEN NULL; END;
 s:=public.rabota_manager_payroll_payout_v1(manager,6635.32,'card','QA',req);
 ASSERT s->>'due' IS NOT NULL AND (s->>'due')::numeric=0;
 ASSERT public.rabota_manager_payroll_payout_v1(manager,6635.32,'card','QA',req)=s;
 s:=public.rabota_manager_payroll_v1(manager);
 ASSERT s @> '{"earned":10045.57,"paid":10045.57,"opening_paid":3410.25,"due":0,"payouts":[{"amount":6635.32,"method":"card"}]}';
 ASSERT jsonb_array_length(s->'payouts')=1;

 -- Only the employee's history is filtered. Totals and the opening
 -- credit remain authoritative even when a later card payout is hidden.
 s:=public.rabota_access_v1(manager);
 PERFORM public.rabota_set_access_v1(manager,(s->>'revision')::int,
   s->'overrides'||'{"salary.cashboxes":["cash"]}'::jsonb,gen_random_uuid());
 PERFORM pg_temp.login(3);
 s:=public.rabota_manager_payroll_v1();
 ASSERT s @> '{"restricted":true,"paid":10045.57,"opening_paid":3410.25,"due":0}';
 ASSERT s->'payouts'='[]'::jsonb;
 ASSERT public.rabota_payment_staff_v1() @> '{"restricted":true,"paid":1004557,"due":0}';
 PERFORM pg_temp.login(1);
 s:=public.rabota_manager_payroll_v1(manager);
 ASSERT s @> '{"restricted":false,"paid":10045.57,"opening_paid":3410.25,"due":0,
   "payouts":[{"amount":6635.32,"method":"card"}]}';
 ASSERT jsonb_array_length(s->'payouts')=1;
END $$;
RESET ROLE;

DO $$ BEGIN
 ASSERT private.rabota_payments_stock() @> '{"cash":3000000,"card":2736468}';
 ASSERT (SELECT paid=1004557 AND due=0 FROM private.rabota_payment_staff_totals() WHERE id=pg_temp.employee(3));
END $$;
ROLLBACK;
