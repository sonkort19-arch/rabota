-- Disposable empty-money fixture after access-seed, wallet-settings and
-- migrations through 20261220220010. Accepts pre-existing unpaid test orders.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$
BEGIN
 IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6 OR
    (SELECT count(*) FROM public.rabota_members WHERE full_name LIKE 'QA _')<>6 OR
    EXISTS(SELECT FROM public.rabota_orders WHERE paid OR assigned_user_id::text NOT LIKE '00000000-0000-4000-8000-00000000000_') OR
    EXISTS(SELECT FROM private.rabota_payment_sources) OR
    EXISTS(SELECT FROM private.rabota_payment_opening) OR
    EXISTS(SELECT FROM vault.decrypted_secrets) THEN
   RAISE EXCEPTION 'Isolated synthetic fixture required';
 END IF;
 ASSERT NOT has_function_privilege('anon','public.rabota_payments_v1()','execute');
 ASSERT NOT has_function_privilege('authenticated','private.rabota_payments_begin_v1(bigint,bigint,uuid,text)','execute');
 ASSERT NOT has_table_privilege('authenticated','private.rabota_payment_sources','select');
 ASSERT NOT has_table_privilege('service_role','private.rabota_payment_opening','update');
 ASSERT NOT has_table_privilege('authenticated','private.rabota_payment_existing','insert');
END $$;

CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),'session_id',pg_temp.employee(n))::text,true);
END $$;

CREATE FUNCTION pg_temp.job(price numeric) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE job_id uuid;
BEGIN
 PERFORM pg_temp.login(1);
 INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,travel_amount,service_type,radiators)
 VALUES('QA','QA 2',date '2027-01-01'+(SELECT count(*)::int FROM public.rabota_orders),'11:00','В работе',
        price,0,'flush',5)
 RETURNING id INTO job_id;
 RETURN job_id;
END $$;
CREATE FUNCTION pg_temp.terms(total int,cash int,receiver text DEFAULT 'company') RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
 SELECT jsonb_build_object('service',total,'travel',0,'total',total,'cash',cash,'card',total-cash,
                            'receiver',receiver,'radiators',5,'loops',NULL,'discount',0)
$$;
CREATE FUNCTION pg_temp.submit(id uuid,action text,body jsonb) RETURNS jsonb LANGUAGE sql AS $$
 SELECT public.rabota_order_money_v1($1,(SELECT updated_at FROM public.rabota_orders WHERE rabota_orders.id=$1),
    gen_random_uuid(),$2,$3)
$$;

CREATE FUNCTION pg_temp.check_stock(cash bigint,card bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE s jsonb;
BEGIN
 SET CONSTRAINTS ALL IMMEDIATE;
 SET CONSTRAINTS ALL DEFERRED;
 s:=public.rabota_payments_v1();
 ASSERT s->'verified'='true' AND (s->>'cash')::bigint IS NOT DISTINCT FROM cash
    AND (s->>'card')::bigint IS NOT DISTINCT FROM card,format('Stock %s / %s',s->>'cash',s->>'card');
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE n int;
BEGIN
 FOR n IN 2..6 LOOP
   PERFORM pg_temp.login(n);
   BEGIN
     PERFORM public.rabota_payments_v1();
     RAISE EXCEPTION 'Exposed owner ledger';
   EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 END LOOP;
END $$;
RESET ROLE;

DO $$
DECLARE request_id uuid:=gen_random_uuid(); s jsonb; rev text; job uuid;
BEGIN
 PERFORM pg_temp.login(1);
 PERFORM pg_temp.check_stock(NULL,NULL);
 rev:=public.rabota_payments_v1()->>'version';
 PERFORM public.rabota_cashbook_record_v1('income',340.72,NULL,'card','QA',gen_random_uuid());
 PERFORM public.rabota_record_expense_v1(345.64,'QA',gen_random_uuid());
 job:=pg_temp.job(10000);
 PERFORM pg_temp.submit(job,'pay',pg_temp.terms(1000000,400000));
 -- Simulate an unresolved receiver from a pre-cutover client. Resolving
 -- custody after the opening must never credit the old receipt a second time.
 INSERT INTO private.rabota_wallet_issues(id,kind,reason) VALUES(job,'legacy_receiver','QA');
 s:=public.rabota_payments_v1();
 ASSERT s->'wallet_balance'='null' AND s->>'wallet_issues'='1';
 ASSERT EXISTS(SELECT FROM jsonb_array_elements(s->'rows') v WHERE v#>>'{data,order_id}'=job::text
    AND v#>>'{data,review}'='true' AND v#>>'{data,cash_effect}'='false' AND v#>>'{data,receiver}' IS NULL);
 BEGIN
   PERFORM private.rabota_payments_begin_v1(1200000,2100000,request_id,rev);
   RAISE EXCEPTION 'Stale initial inventory';
 EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
 rev:=public.rabota_payments_v1()->>'version';
 PERFORM private.rabota_payments_begin_v1(1200000,2100000,request_id,rev);
 ASSERT private.rabota_payments_begin_v1(1200000,2100000,request_id,rev)->'replayed'='true';
 BEGIN
   PERFORM private.rabota_payments_begin_v1(1200001,2100000,request_id,rev);
   RAISE EXCEPTION 'Repeated opening changed the amount';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 PERFORM pg_temp.check_stock(1200000,2100000);
 s:=public.rabota_payments_v1();
 ASSERT jsonb_array_length(s->'rows')=3;
 ASSERT NOT EXISTS(SELECT FROM jsonb_array_elements(s->'rows') e WHERE e#>>'{data,before_start}' IS DISTINCT FROM 'true');
 UPDATE private.rabota_wallet_issues SET resolved_at=clock_timestamp() WHERE id=job;
 PERFORM pg_temp.check_stock(1200000,2100000);
 -- A late change to an already counted payment adds only the signed delta.
 PERFORM pg_temp.submit(job,'correct',pg_temp.terms(1200000,350000)||'{"reason":"QA"}');
 PERFORM pg_temp.check_stock(1150000,2350000);
 PERFORM pg_temp.submit(job,'refund','{"reason":"QA","total":1200000,"manager":"cancel","payer":"company","allocation":"original"}');
 PERFORM pg_temp.check_stock(800000,1500000);
END $$;

SAVEPOINT after_start;
DO $$
DECLARE job uuid; t jsonb; s jsonb; req uuid:=gen_random_uuid();
BEGIN
 job:=pg_temp.job(13000);
 PERFORM pg_temp.submit(job,'pay',pg_temp.terms(1300000,500000));
 PERFORM pg_temp.check_stock(1300000,2300000);
 PERFORM pg_temp.submit(job,'correct',pg_temp.terms(1000000,600000)||'{"reason":"QA"}');
 PERFORM pg_temp.check_stock(1400000,1900000);
 PERFORM pg_temp.submit(job,'refund','{"reason":"QA","total":1000000,"manager":"cancel","payer":"company","allocation":"original"}');
 PERFORM pg_temp.check_stock(800000,1500000);

 job:=pg_temp.job(10000);
 PERFORM pg_temp.submit(job,'pay',pg_temp.terms(1000000,600000,'master'));
 PERFORM pg_temp.check_stock(800000,1500000);
 s:=public.rabota_payments_v1();
 ASSERT s->>'wallet_balance'='350000',s->>'wallet_balance';
 ASSERT EXISTS(SELECT FROM jsonb_array_elements(s->'rows') r WHERE r#>>'{data,order_id}'=job::text
    AND r#>>'{data,cash_effect}'='false' AND r#>>'{data,customer_amount}'='1000000');
 PERFORM pg_temp.login(2);
 t:=public.rabota_wallet_act_v1('send',
   jsonb_build_object('amount',350000,'revision',public.rabota_wallet_v1()->'revision'),gen_random_uuid());
 PERFORM pg_temp.login(1);
 PERFORM pg_temp.check_stock(800000,1500000);
 s:=public.rabota_payments_v1();
 ASSERT s->>'wallet_pending'='350000' AND s->>'wallet_count'='1';
 PERFORM public.rabota_wallet_act_v1('receive',t||'{"amount":350000,"cash":200000}',req);
 PERFORM public.rabota_wallet_act_v1('receive',t||'{"amount":350000,"cash":200000}',req);
 PERFORM pg_temp.check_stock(1000000,1650000);
 s:=public.rabota_payments_v1();
 ASSERT s->>'wallet_balance'='0' AND s->>'wallet_count'='0';
 ASSERT (SELECT count(*)=1 FROM jsonb_array_elements(s->'rows') x WHERE x->>'kind'='wallet_in');
 PERFORM pg_temp.submit(job,'refund','{"reason":"QA","total":1000000,"manager":"cancel","payer":"master","allocation":"original"}');
 PERFORM pg_temp.check_stock(1000000,1650000);
 s:=public.rabota_payments_v1();
 ASSERT s->>'wallet_balance'='-350000';
 t:=public.rabota_wallet_act_v1('reverse',
   jsonb_build_object('amount',350000,'cash',200000,'revision',public.rabota_wallet_v1()->'revision'),gen_random_uuid());
 PERFORM pg_temp.check_stock(1000000,1650000);
 PERFORM pg_temp.login(2);
 PERFORM public.rabota_wallet_act_v1('receive',t||'{"amount":350000}',gen_random_uuid());
 PERFORM pg_temp.login(1);
 PERFORM pg_temp.check_stock(800000,1500000);
END $$;
ROLLBACK TO after_start;

DO $$
DECLARE s jsonb; e jsonb; rev int;
BEGIN
 PERFORM pg_temp.login(1);
 e:=public.rabota_wallet_act_v1('expense',
   '{"amount":20101,"payer":"company","method":"cash","allocation":"half","purpose":"QA"}',gen_random_uuid());
 PERFORM pg_temp.check_stock(779899,1500000);
 s:=public.rabota_payments_v1();
 ASSERT s->>'wallet_balance'='10050';
 ASSERT (SELECT count(*)=1 AND sum((v#>>'{data,profit_expense}')::int)=10051
   FROM jsonb_array_elements(s->'rows') v WHERE v->>'kind'='expense' AND v#>>'{data,before_start}'='false');
 SELECT revision INTO rev FROM private.rabota_wallet_expenses WHERE id=(e->>'id')::uuid;
 PERFORM public.rabota_wallet_act_v1('void',e||jsonb_build_object('amount',20101,'revision',rev,'reason','QA'),gen_random_uuid());
 PERFORM pg_temp.check_stock(800000,1500000);
 PERFORM public.rabota_wallet_act_v1('expense',
   '{"amount":20000,"payer":"master","allocation":"half","purpose":"QA"}',gen_random_uuid());
 PERFORM pg_temp.check_stock(800000,1500000);
 ASSERT public.rabota_payments_v1()->>'wallet_balance'='-10000';
END $$;
ROLLBACK TO after_start;

SET LOCAL ROLE authenticated;
DO $$
DECLARE expense uuid; req uuid:=gen_random_uuid();
BEGIN
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_set_access_v1(pg_temp.employee(3),(public.rabota_access_v1(pg_temp.employee(3))->>'revision')::int,
   '{"expenses.enabled":true,"expenses.create":true,"expenses.cashboxes":["card"]}',gen_random_uuid());
 PERFORM pg_temp.login(3);
 BEGIN
   PERFORM public.rabota_record_expense_v2(100,'QA',req,'cash');
   RAISE EXCEPTION 'Delegate used a forbidden box';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 expense:=public.rabota_record_expense_v2(100.01,'QA',req,'card');
 ASSERT expense=public.rabota_record_expense_v2(100.01,'QA',req,'card');
 BEGIN
   PERFORM public.rabota_record_expense_v2(100.02,'QA',req,'card');
   RAISE EXCEPTION 'Repeated request mutated amount';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN
   PERFORM public.rabota_record_expense_v2(15000,'QA',gen_random_uuid(),'card');
   SET CONSTRAINTS ALL IMMEDIATE;
   RAISE EXCEPTION 'Overdraft allowed';
 EXCEPTION WHEN check_violation THEN
   ASSERT SQLERRM='Проверьте кассу с владельцем. Операция не проведена',SQLERRM;
 END;
 PERFORM pg_temp.login(1);
 PERFORM pg_temp.check_stock(800000,1489999);
 PERFORM public.rabota_set_access_v1(pg_temp.employee(3),(public.rabota_access_v1(pg_temp.employee(3))->>'revision')::int,
   '{"expenses.enabled":false}',gen_random_uuid());
 PERFORM pg_temp.login(3);
 BEGIN
   PERFORM public.rabota_record_expense_v2(120,'QA',gen_random_uuid(),'card');
   RAISE EXCEPTION 'Delegate retained revoked permission';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_finance_void(expense);
 PERFORM pg_temp.check_stock(800000,1500000);
 BEGIN
   PERFORM public.rabota_record_expense_v1(345.64,'QA',gen_random_uuid());
   SET CONSTRAINTS ALL IMMEDIATE;
   RAISE EXCEPTION 'Missing method after opening';
 EXCEPTION WHEN check_violation THEN ASSERT SQLERRM LIKE 'Не удалось определить кассу%',SQLERRM; END;
 BEGIN
   PERFORM public.rabota_record_expense_v2(8000.01,'QA',gen_random_uuid(),'cash');
   SET CONSTRAINTS ALL IMMEDIATE;
   RAISE EXCEPTION 'Overdraft allowed';
 EXCEPTION WHEN check_violation THEN ASSERT SQLERRM LIKE '%недостаточно наличных. Не хватает 0,01 ₽',SQLERRM; END;
 PERFORM pg_temp.check_stock(800000,1500000);
END $$;
RESET ROLE;
ROLLBACK TO after_start;

-- A morning deposit may be edited in place if sufficient. Voiding it after
-- another deposit that evening cannot hide an overdraft around lunchtime.
DO $$
DECLARE entry jsonb; params jsonb; first_at timestamptz;
BEGIN
 IF to_regprocedure('public.rabota_payment_action_v1(text,uuid,jsonb)') IS NULL THEN RETURN; END IF;
 PERFORM pg_temp.login(1);
 params:=jsonb_build_object('date',(clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date,'card',0);
 entry:=public.rabota_payment_action_v1('deposit',gen_random_uuid(),params||'{"cash":500000}');
 SELECT at_time INTO first_at FROM private.rabota_payment_flows WHERE id=(entry->>'id')::uuid;
 PERFORM public.rabota_payment_action_v1('withdraw',gen_random_uuid(),params||'{"cash":900000}');
 PERFORM public.rabota_payment_action_v1('deposit',gen_random_uuid(),params||'{"cash":300000}');
 PERFORM pg_temp.check_stock(700000,1500000);
 entry:=public.rabota_payment_action_v1('deposit',gen_random_uuid(),
     params||jsonb_build_object('cash',400000,'reason','QA','replace_id',entry->>'id'));
 ASSERT first_at=(SELECT at_time FROM private.rabota_payment_flows WHERE id=(entry->>'id')::uuid);
 PERFORM pg_temp.check_stock(600000,1500000);
 BEGIN
   PERFORM public.rabota_payment_action_v1('void',gen_random_uuid(),jsonb_build_object('id',entry->>'id','reason','QA'));
   SET CONSTRAINTS ALL IMMEDIATE;
   RAISE EXCEPTION 'A positive closing balance hid an earlier overdraft';
 EXCEPTION WHEN check_violation THEN ASSERT SQLERRM LIKE '%недостаточно наличных%',SQLERRM; END;
 PERFORM pg_temp.check_stock(600000,1500000);
END $$;
ROLLBACK TO after_start;

-- A later receipt cannot fund a backdated payment. No dates are changed
-- outside this rolled-back fixture, which emulates two consecutive days.
DO $$
DECLARE earlier timestamptz:=clock_timestamp()-interval '2 days';
BEGIN
 PERFORM pg_temp.login(1);
 UPDATE private.rabota_payment_opening SET started_at=earlier;
 PERFORM public.rabota_cashbook_record_v1('income',3000,NULL,'card','QA',gen_random_uuid());
 BEGIN
   INSERT INTO public.rabota_finance_operations(kind,amount,note,created_by,request_id,payment_method,created_at)
     VALUES('expense',21500,'QA',pg_temp.employee(1),gen_random_uuid(),'card',earlier+interval '1 hour');
   SET CONSTRAINTS ALL IMMEDIATE;
   RAISE EXCEPTION 'Yesterday negative, today positive';
 EXCEPTION WHEN check_violation THEN ASSERT SQLERRM LIKE '%недостаточно денег на карте%',SQLERRM; END;
 PERFORM pg_temp.check_stock(800000,1800000);
END $$;
ROLLBACK;
