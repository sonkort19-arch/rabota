-- Disposable DB only: access-seed, wallet settings and all payment migrations.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6 OR NOT EXISTS(
   SELECT FROM public.rabota_members WHERE user_id='00000000-0000-4000-8000-000000000002' AND master_name='QA 2')
   OR EXISTS(SELECT FROM vault.decrypted_secrets) OR EXISTS(SELECT FROM private.rabota_payment_opening)
   OR EXISTS(SELECT FROM private.rabota_payment_sources)
   THEN RAISE EXCEPTION 'Isolated fixture required'; END IF;
 ASSERT NOT has_table_privilege('authenticated','private.rabota_payment_order_margins','SELECT');
 ASSERT NOT has_function_privilege('authenticated','private.rabota_payment_order_detail(public.rabota_orders)','EXECUTE');
 ASSERT NOT has_function_privilege('authenticated','private.rabota_payment_legacy_refund(public.rabota_orders,jsonb,uuid,jsonb)','EXECUTE');
END $$;

CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),'session_id',pg_temp.employee(n))::text,true);
END $$;

INSERT INTO private.rabota_manager_rules(member_id,revision,threshold1,threshold2,fee1,fee2,fee3,minimum,first_day,request_id)
SELECT pg_temp.employee(3),1,15000,25000,250,500,700,15000,20,gen_random_uuid()
WHERE NOT EXISTS (SELECT FROM private.rabota_manager_rules WHERE member_id=pg_temp.employee(3));

CREATE FUNCTION pg_temp.job(price numeric,trip numeric DEFAULT 0,service text DEFAULT 'flush',master_no int DEFAULT 2)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE job_id uuid;
BEGIN
 PERFORM pg_temp.login(3);
 INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,travel_amount,service_type,radiators)
 VALUES('QA','QA '||master_no,date '2028-01-01'+(SELECT count(*)::int FROM public.rabota_orders),'11:00','В работе',
        price,trip,service,CASE WHEN service='flush' THEN 5 END)
 RETURNING id INTO job_id;
 RETURN job_id;
END $$;
CREATE FUNCTION pg_temp.form(s int,d int DEFAULT 0,c int DEFAULT NULL,receiver text DEFAULT 'master',r int DEFAULT 5)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT jsonb_build_object('service',s,'travel',d,'total',s+d,'cash',coalesce(c,s+d),'card',s+d-coalesce(c,s+d),
                            'receiver',receiver,'radiators',r,'loops',NULL,'discount',0)
$$;
CREATE FUNCTION pg_temp.submit(id uuid,action text,body jsonb,request_id uuid DEFAULT gen_random_uuid())
RETURNS jsonb LANGUAGE sql AS $$
 SELECT public.rabota_order_money_v1($1,(SELECT updated_at FROM public.rabota_orders WHERE rabota_orders.id=$1),$4,$2,$3)
$$;

DO $$
DECLARE
  job uuid;
  due bigint;
  prior_revision bigint;
  transfer jsonb;
  income jsonb;
  op jsonb;
  request_id uuid:=gen_random_uuid();
  rev timestamptz;
BEGIN
  -- No paid work can be completed through a legacy button or a direct update.
  job:=pg_temp.job(10000,1000);
  BEGIN
    UPDATE public.rabota_orders SET status='Выполнен' WHERE id=job;
    RAISE EXCEPTION 'Unpaid completion accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM pg_temp.login(2);
  BEGIN
    PERFORM public.rabota_master_action(job,'complete');
    RAISE EXCEPTION 'Master completed a paid job without a receipt';
  EXCEPTION WHEN check_violation OR insufficient_privilege THEN NULL; END;
  ASSERT (SELECT NOT paid AND status='В работе' FROM public.rabota_orders WHERE id=job);
  PERFORM pg_temp.submit(job,'pay',pg_temp.form(1000000,100000));
  ASSERT (SELECT paid AND status='Выполнен' FROM public.rabota_orders WHERE id=job);
  ASSERT NOT public.rabota_order_money_info_v1(job)?'income';
  PERFORM pg_temp.login(3);
  ASSERT NOT public.rabota_order_money_info_v1(job)?'income';
  PERFORM pg_temp.login(1);
  income:=public.rabota_order_money_info_v1(job)->'income';
  ASSERT income @> '{"verified":true,"receiver":"master","revenue":1100000,"master":750000,"helper":0,"manager":25000,
      "expense":0,"profit":325000,"settlement":{"open":350000}}',income::text;
  PERFORM pg_temp.login(2);
  SELECT sum(delta),max(id) INTO due,prior_revision FROM private.rabota_wallet_journal;
  transfer:=public.rabota_wallet_act_v1('send',jsonb_build_object('amount',due,'revision',prior_revision),gen_random_uuid());
  PERFORM pg_temp.login(1);
  income:=public.rabota_order_money_info_v1(job)->'income';
  ASSERT income#>>'{settlement,pending}'='350000' AND income#>>'{settlement,open}'='0',income::text;
  PERFORM public.rabota_wallet_act_v1('receive',transfer||jsonb_build_object('amount',due,'cash',due),gen_random_uuid());
  income:=public.rabota_order_money_info_v1(job)->'income';
  ASSERT income#>>'{settlement,confirmed_at}' IS NOT NULL AND
    income#>>'{settlement,transfer_ids,0}'=transfer->>'id' AND income->>'profit'='325000',income::text;
  PERFORM pg_temp.submit(job,'correct',pg_temp.form(1200000,100000)||'{"reason":"QA"}');
  income:=public.rabota_order_money_info_v1(job)->'income';
  ASSERT income#>>'{settlement,open}'='100000' AND income#>>'{settlement,transfer_ids,0}'=transfer->>'id'
    AND income->>'profit'='425000',income::text;
  SELECT jsonb_build_object('payer','master','allocation','half','amount',101,
    'purpose','[QA] QA · Заказ №'||order_number) INTO op FROM public.rabota_orders WHERE id=job;
  PERFORM public.rabota_wallet_act_v1('expense',op,gen_random_uuid());
  income:=public.rabota_order_money_info_v1(job)->'income';
  ASSERT income->>'expense'='51' AND income->>'profit'='424949',income::text;

  -- A full refund can be from different boxes. Issuing it twice, changing the
  -- split on retry or omitting even one kopeck is not an allowed write.
  SELECT updated_at INTO rev FROM public.rabota_orders WHERE id=job;
  op:='{"total":1300000,"payer":"master","allocation":"original","manager":"keep","travel_taken":false,
       "reason":"QA","refund_cash":499999,"refund_card":800001}';
  BEGIN
    PERFORM pg_temp.submit(job,'refund',op||'{"refund_card":800000}',request_id);
    RAISE EXCEPTION 'Partial refund accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.submit(job,'refund',op-'refund_card',request_id);
    RAISE EXCEPTION 'Missing refund field accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM pg_temp.submit(job,'refund',op,request_id);
  ASSERT (public.rabota_order_money_v1(job,rev,request_id,'check','{"action":"refund"}')->>'replayed')::boolean;
  BEGIN
    PERFORM public.rabota_order_money_v1(job,rev,request_id,'refund',op||'{"refund_card":800002,"refund_cash":499998}');
    RAISE EXCEPTION 'Mismatched retry accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  ASSERT (SELECT count(*)=1 FROM private.rabota_payroll_refunds_v3 WHERE order_id=job);
  ASSERT (SELECT profit=-25000 AND original_profit=425000 FROM private.rabota_payment_order_margins WHERE order_id=job);
  ASSERT EXISTS(SELECT FROM jsonb_array_elements(private.rabota_order_money_projection()) p
    WHERE p->>'order_id'=job::text AND p @> '{"cash":1300000,"card":0,"refund_cash":499999,"refund_card":800001}');
  ASSERT (SELECT cash=0 AND card=0 AND data->>'customer_cash'='-499999' FROM private.rabota_payment_sources
    WHERE kind='refund' AND id=job);

  -- Diagnostic without charge; travel alone still requires one receipt.
  job:=pg_temp.job(0,0,'diagnostic');
  UPDATE public.rabota_orders SET status='Выполнен' WHERE id=job;
  ASSERT NOT EXISTS(SELECT FROM private.rabota_order_money_events WHERE order_id=job);
  job:=pg_temp.job(0,1000,'diagnostic');
  BEGIN
    UPDATE public.rabota_orders SET status='Выполнен' WHERE id=job;
    RAISE EXCEPTION 'Travel alone was not paid';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM pg_temp.submit(job,'pay',pg_temp.form(0,100000,NULL,'master',NULL));
  ASSERT (SELECT profit=0 AND master=100000 FROM private.rabota_payment_order_margins WHERE order_id=job);

  -- The confirmed helper comes out of the master's original accrual once.
  job:=pg_temp.job(10000,1000);
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_helper_assign_v1(job,0,'assign',pg_temp.employee(5));
  PERFORM pg_temp.login(5);
  PERFORM public.rabota_helper_report_v1(job);
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_helper_assign_v1(job,2,'confirm');
  PERFORM pg_temp.submit(job,'pay',pg_temp.form(1000000,100000));
  income:=public.rabota_order_money_info_v1(job)->'income';
  ASSERT income @> '{"master":600000,"helper":150000,"manager":25000,"profit":325000,
    "settlement":{"open":500000}}',income::text;

  -- An unrelated master uses the pre-existing reversal, still only once.
  PERFORM pg_temp.login(1);
  PERFORM private.rabota_payments_begin_v1(0,300000,gen_random_uuid(),public.rabota_payments_v1()->>'version');
  job:=pg_temp.job(13000,0,'flush',6);
  PERFORM pg_temp.login(1);
  PERFORM pg_temp.submit(job,'pay',pg_temp.form(1300000,0,500000,'company'));
  income:=public.rabota_order_money_info_v1(job)->'income';
  ASSERT income->>'receiver'='company' AND income->>'settlement' IS NULL,income::text;
  BEGIN
    PERFORM pg_temp.submit(job,'refund','{"total":1300000,"payer":"company","reason":"QA",
      "refund_cash":199999,"refund_card":1100001}');
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'Refund overdrew the card';
  EXCEPTION WHEN check_violation THEN NULL; END;
  ASSERT (SELECT paid AND status='Выполнен' FROM public.rabota_orders WHERE id=job);
  ASSERT NOT EXISTS(SELECT FROM private.rabota_payroll_refunds_v3 WHERE order_id=job);
  PERFORM pg_temp.submit(job,'refund','{"total":1300000,"payer":"company","reason":"QA",
    "refund_cash":200000,"refund_card":1100000}');
  ASSERT (SELECT count(*)=1 FROM private.rabota_payroll_refunds_v3 WHERE order_id=job);
  ASSERT (SELECT cash=-200000 AND card=-1100000 FROM private.rabota_payment_sources WHERE kind='refund' AND id=job);
  ASSERT (SELECT count(*)=0 FROM private.rabota_wallet_journal WHERE order_id=job);
  SET CONSTRAINTS ALL IMMEDIATE;
  ASSERT public.rabota_payments_v1() @> '{"cash":300000,"card":0,"verified":true}';
END $$;
ROLLBACK;
