-- Run after access-seed, personal_access and wallet in an isolated database.
-- The ledger fixtures below stand in for the order payment handler, tested
-- separately. All writes, including the synthetic push device, are rolled back.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$
BEGIN
  IF (SELECT count(*) FROM public.rabota_members WHERE full_name LIKE 'QA _')<>6
    OR (SELECT count(*) FROM public.rabota_members)<>6
    OR EXISTS (SELECT FROM private.rabota_wallet_journal)
    OR EXISTS (SELECT FROM public.rabota_orders) THEN
    RAISE EXCEPTION 'Expected the isolated empty CRM fixture and synthetic members';
  END IF;
END $$;
CREATE FUNCTION pg_temp.actor(n int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE uid text:='00000000-0000-4000-8000-00000000000'||n;
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',uid,'session_id',uid)::text,true);
END $$;
CREATE FUNCTION pg_temp.grant_to(n int,r jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE target uuid:=('00000000-0000-4000-8000-00000000000'||n)::uuid;
BEGIN
  PERFORM pg_temp.actor(1);
  PERFORM public.rabota_set_access_v1(target,(public.rabota_access_v1(target)->>'revision')::int,r,gen_random_uuid());
END $$;
CREATE FUNCTION pg_temp.fails(a text,d jsonb,code text,req uuid DEFAULT gen_random_uuid())
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.rabota_wallet_act_v1(a,d,req);
  RAISE EXCEPTION 'Unexpected success of %',a;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE<>code THEN RAISE; END IF;
END $$;

DO $$
DECLARE i int;
BEGIN
  PERFORM pg_temp.actor(1);
  FOR i IN 1..5 LOOP
    INSERT INTO public.rabota_orders(id,name,master,assigned_user_id,order_number,status,created_at)
      VALUES(('10000000-0000-4000-8000-00000000000'||i)::uuid,'QA','QA 2',
        '00000000-0000-4000-8000-000000000002',10000+i,'Выполнен','2026-07-01 11:00:00+03');
  END LOOP;
  ASSERT NOT has_function_privilege('authenticated','private.rabota_wallet_append(text,uuid,uuid,bigint,jsonb,timestamptz,uuid)','execute');
  ASSERT NOT has_function_privilege('authenticated','public.rabota_wallet_push_jobs_v1(int,uuid)','execute');
  ASSERT NOT has_function_privilege('anon','public.rabota_wallet_v1(boolean)','execute');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_wallet_receipts','select');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_wallet_transfers','update');
  ASSERT NOT has_table_privilege('service_role','private.rabota_wallet_journal','insert');
  ASSERT NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='private'::regnamespace
    AND relname LIKE 'rabota_wallet_%' AND relkind='r' AND NOT relrowsecurity);
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE i int;
BEGIN
  FOR i IN 3..6 LOOP
    PERFORM pg_temp.actor(i);
    BEGIN PERFORM public.rabota_wallet_v1(); RAISE EXCEPTION 'Unexpected default access';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    PERFORM pg_temp.fails('send','{"amount":1,"revision":0}','42501');
  END LOOP;
  PERFORM pg_temp.actor(2);
  ASSERT public.rabota_wallet_v1()->'balance'='0'::jsonb;
  ASSERT NOT public.rabota_wallet_v1() ?| ARRAY['entries','profit','analytics','issues'];
  PERFORM pg_temp.fails('send','{"amount":0,"revision":0}','23514');
  PERFORM pg_temp.fails('send','{"amount":1,"revision":0}','40001');
  PERFORM pg_temp.fails('expense','{"amount":10,"purpose":"QA","allocation":"company"}','42501');
  PERFORM pg_temp.fails('expense','{"amount":10,"purpose":"QA","payer":"company","method":"cash"}','42501');
  PERFORM pg_temp.fails('expense','{"amount":10,"purpose":"QA","receipt":"data:text/html;base64,YQ=="}','23514');
END $$;

RESET ROLE;
DO $$
DECLARE
  target uuid:='10000000-0000-4000-8000-000000000001';
  source_id uuid:=gen_random_uuid();
  terms jsonb:='{"total":7300000,"service":7300000,"master":3800000,"manager":70000,"order_number":10001,
             "profit_delta":3430000,"discount":0,"before":{"manager":70000,"profit_delta":3430000}}';
  first_id bigint;
BEGIN
  BEGIN
    PERFORM private.rabota_wallet_append('payment',source_id,target,3500000,terms,'2026-12-19 23:59:59.999+03');
    RAISE EXCEPTION 'Accepted a pre-cutover payment';
  EXCEPTION WHEN check_violation THEN NULL; END;
  first_id:=private.rabota_wallet_append('payment',source_id,target,3500000,terms,'2026-12-20 00:00:00+03');
  ASSERT first_id=private.rabota_wallet_append('payment',source_id,target,3500000,terms,'2026-12-20 00:00:00+03');
  BEGIN
    PERFORM private.rabota_wallet_append('payment',source_id,target,3500001,terms);
    RAISE EXCEPTION 'Source accepted with another amount';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  ASSERT (SELECT count(*) FROM private.rabota_wallet_journal)=1;
  ASSERT private.rabota_wallet_order_status(target)='open';
END $$;
SAVEPOINT initial_balance;

-- Two managers of the same role see different projections, with fresh checks
-- for a recipient who has a previously opened transfer on screen.
SET LOCAL ROLE authenticated;
DO $$
DECLARE d jsonb; req uuid:=gen_random_uuid(); sent jsonb; snapshot jsonb;
BEGIN
  PERFORM pg_temp.grant_to(3,'{"wallet.enabled":true,"wallet.receive":true}');
  PERFORM pg_temp.grant_to(4,'{"wallet.enabled":true,"wallet.reconcile":true}');
  PERFORM pg_temp.actor(2);
  d:=jsonb_build_object('amount',3500000,'revision',public.rabota_wallet_v1()->'revision');
  PERFORM pg_temp.fails('send',d||'{"revision":0}','40001');
  sent:=public.rabota_wallet_act_v1('send',d,req);
  ASSERT sent->>'status'='pending';
  ASSERT public.rabota_wallet_act_v1('send',d,req)=sent;
  ASSERT public.rabota_wallet_request_v1(req)=sent;
  PERFORM pg_temp.fails('send',d||'{"amount":1}','23505',req);
  PERFORM pg_temp.fails('send',d,'23514');
  PERFORM pg_temp.fails('receive',sent||'{"amount":3500000,"cash":0}','42501');
  ASSERT public.rabota_wallet_v1(true)='{"count":0}';
  PERFORM pg_temp.actor(3);
  snapshot:=public.rabota_wallet_v1();
  ASSERT snapshot-ARRAY['master','pending','count','can_export']='{}';
  ASSERT snapshot#>>'{pending,amount}'='3500000' AND snapshot->>'count'='1';
  ASSERT NOT (snapshot->'pending')?'entries';
  ASSERT public.rabota_wallet_request_v1(req) IS NULL;
  BEGIN PERFORM public.rabota_wallet_audit_v1(); RAISE EXCEPTION 'Audit exposed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM pg_temp.fails('reject',sent||'{"amount":3500000,"reason":"QA"}','42501');
  PERFORM pg_temp.fails('receive',sent||'{"amount":3500000,"cash":3500001}','23514');
  PERFORM pg_temp.fails('receive',sent||'{"amount":3500000,"cash":-1}','23514');
  PERFORM pg_temp.fails('receive',sent||'{"amount":3500000,"cash":10,"card":20}','23514');
  PERFORM pg_temp.fails('receive',sent||'{"amount":1,"cash":1}','40001');
  PERFORM pg_temp.fails('receive',sent||jsonb_build_object('amount',3500000,'cash',1,'id',gen_random_uuid()),'42501');
  PERFORM pg_temp.actor(4);
  snapshot:=public.rabota_wallet_v1();
  ASSERT snapshot->>'count'='0' AND snapshot#>>'{entries,0,saldo}'='3500000';
  ASSERT snapshot#>>'{pending,entries,0,detail,order_number}'='10001';
  ASSERT NOT (snapshot#>'{pending,entries,0,detail}') ?| ARRAY['manager','master','profit_delta'];
  ASSERT NOT (snapshot#>'{entries,0,detail,before}') ?| ARRAY['manager','profit_delta'];
  PERFORM pg_temp.fails('receive',sent||'{"amount":3500000,"cash":0}','42501');
  PERFORM pg_temp.grant_to(3,'{"wallet.enabled":false,"wallet.receive":true}');
  PERFORM pg_temp.actor(3);
  PERFORM pg_temp.fails('receive',sent||'{"amount":3500000,"cash":0}','42501');
  PERFORM pg_temp.actor(1);
  ASSERT public.rabota_wallet_v1(true)='{"count":1}';
  ASSERT public.rabota_wallet_v1()#>>'{pending,id}'=sent->>'id';
END $$;
RESET ROLE;
DO $$
BEGIN
  ASSERT private.rabota_wallet_order_status('10000000-0000-4000-8000-000000000001')='pending';
  PERFORM private.rabota_wallet_append('payment',gen_random_uuid(),'10000000-0000-4000-8000-000000000002',
    350000,'{"service":1000000,"master":650000,"profit_delta":350000,"order_number":10002}','2027-01-01 00:00:00+03');
  ASSERT private.rabota_wallet_order_status('10000000-0000-4000-8000-000000000002')='open';
END $$;
SAVEPOINT new_money;
SET LOCAL ROLE authenticated;
DO $$
DECLARE d jsonb; s jsonb;
BEGIN
  PERFORM pg_temp.actor(1);
  d:=jsonb_build_object('id',public.rabota_wallet_v1()#>>'{pending,id}','amount',3500000);
  PERFORM pg_temp.fails('reject',d,'23514');
  PERFORM public.rabota_wallet_act_v1('reject',d||'{"reason":"QA"}',gen_random_uuid());
  PERFORM pg_temp.actor(2);
  s:=public.rabota_wallet_v1();
  ASSERT s->>'balance'='3850000' AND s->>'pending' IS NULL AND s#>>'{transfers,0,reason}'='QA';
  ASSERT s#>>'{notices,0,detail,reason}'='QA';
  PERFORM public.rabota_wallet_act_v1('send',jsonb_build_object('amount',3850000,'revision',s->'revision'),gen_random_uuid());
END $$;
RESET ROLE;
ROLLBACK TO new_money;
SET LOCAL ROLE authenticated;
DO $$
DECLARE req uuid:=gen_random_uuid(); d jsonb; result jsonb; s jsonb;
BEGIN
  PERFORM pg_temp.grant_to(3,'{"wallet.enabled":true,"wallet.receive":true}');
  PERFORM pg_temp.actor(3);
  d:=jsonb_build_object('id',public.rabota_wallet_v1()#>>'{pending,id}','amount',3500000,'cash',2000000);
  result:=public.rabota_wallet_act_v1('receive',d,req);
  ASSERT result->>'status'='confirmed' AND public.rabota_wallet_request_v1(req)=result;
  ASSERT public.rabota_wallet_act_v1('receive',d,req)=result;
  PERFORM pg_temp.fails('receive',d||'{"cash":0}','23505',req);
  ASSERT public.rabota_wallet_v1(true)='{"count":0}' AND public.rabota_wallet_v1()->>'pending' IS NULL;
  PERFORM pg_temp.actor(1);
  PERFORM pg_temp.fails('receive',d,'40001');
  s:=public.rabota_wallet_v1();
  ASSERT s->>'balance'='350000' AND s->>'profit'='3780000' AND s->>'orders'='1';
  ASSERT s#>>'{transfers,0,sender}'='QA 2' AND s#>>'{transfers,0,receiver}'='QA 3';
  ASSERT s#>>'{transfers,0,cash}'='2000000' AND s#>>'{transfers,0,card}'='1500000';
  ASSERT s#>>'{transfers,0,closing}'='3500000' AND jsonb_array_length(s#>'{transfers,0,entries}')=1;
  ASSERT s#>>'{notices,0,detail,status}'='confirmed';
  ASSERT public.rabota_wallet_audit_v1()#>>'{0,actor}'='QA 3';
END $$;
RESET ROLE;
DO $$
BEGIN
  ASSERT private.rabota_wallet_order_status('10000000-0000-4000-8000-000000000001')='confirmed';
  ASSERT private.rabota_wallet_order_status('10000000-0000-4000-8000-000000000002')='open';
  ASSERT private.rabota_wallet_totals()='{"cash":2000000,"card":1500000,"expenses":[]}';
  ASSERT (SELECT count(*) FROM private.rabota_wallet_journal WHERE kind='transfer')=1;
  ASSERT (SELECT count(*) FROM public.rabota_finance_operations)=0;
  ASSERT (SELECT count(*) FROM public.rabota_cashbook_entries)=0;
END $$;
ROLLBACK TO initial_balance;


-- Approval, independent allocation, closed receipts, physical payer and void.
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  photo text:='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+PHOsGQAAAABJRU5ErkJggg==';
  req uuid:=gen_random_uuid(); a jsonb; e jsonb; s jsonb; d jsonb; pair jsonb; id1 uuid;
BEGIN
  PERFORM pg_temp.actor(1);
  PERFORM public.rabota_wallet_act_v1('expense','{"payer":"master","amount":500000,"purpose":"QA","allocation":"company"}',gen_random_uuid());
  ASSERT public.rabota_wallet_v1()->>'balance'='3000000';
  PERFORM pg_temp.grant_to(3,'{"wallet.enabled":true,"wallet.approve":true}');
  PERFORM pg_temp.grant_to(4,'{"wallet.enabled":true,"wallet.allocate":true}');
  PERFORM pg_temp.grant_to(5,'{"wallet.enabled":true,"wallet.receipts":true}');
  PERFORM pg_temp.actor(2);
  a:=jsonb_build_object('amount',200000,'purpose','QA расходники','receipt',photo);
  e:=public.rabota_wallet_act_v1('expense',a,req);
  ASSERT e->>'status'='pending' AND public.rabota_wallet_act_v1('expense',a,req)=e;
  id1:=(e->>'id')::uuid;
  s:=public.rabota_wallet_v1();
  ASSERT s->>'count'='0' AND s->>'balance'='3000000' AND s->>'unreviewed'='1';
  PERFORM pg_temp.fails('send',jsonb_build_object('amount',3000000,'revision',s->'revision'),'23514');
  d:=e||'{"amount":200000,"allocation":"half","revision":1}';
  PERFORM pg_temp.fails('approve',d,'42501');
  BEGIN PERFORM public.rabota_wallet_receipt_v1(id1); RAISE EXCEPTION 'Photo access without grant';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM pg_temp.actor(5);
  ASSERT public.rabota_wallet_receipt_v1(id1)=photo;
  ASSERT NOT (public.rabota_wallet_v1()#>'{expenses,0}') ?| ARRAY['amount','purpose','author'];
  PERFORM pg_temp.actor(1);
  ASSERT public.rabota_wallet_receipt_v1(id1)=photo;
  ASSERT public.rabota_wallet_v1(true)='{"count":1}';
  PERFORM pg_temp.actor(3);
  ASSERT public.rabota_wallet_v1(true)='{"count":0}';
  PERFORM pg_temp.fails('approve',d,'42501');
  PERFORM pg_temp.actor(4);
  ASSERT public.rabota_wallet_v1(true)='{"count":1}';
  PERFORM public.rabota_wallet_act_v1('allocate',d,gen_random_uuid());
  ASSERT public.rabota_wallet_v1(true)='{"count":0}';
  PERFORM pg_temp.actor(3);
  ASSERT public.rabota_wallet_v1(true)='{"count":1}';
  PERFORM pg_temp.fails('approve',d,'40001');
  d:=d||'{"revision":2}';
  PERFORM pg_temp.fails('approve',d||'{"allocation":"company"}','42501');
  pair:=public.rabota_wallet_act_v1('approve',d,gen_random_uuid());
  ASSERT pair->>'status'='confirmed';
  PERFORM pg_temp.fails('approve',d,'40001');
  PERFORM pg_temp.actor(1);
  s:=public.rabota_wallet_v1();
  ASSERT s->>'balance'='2900000' AND s->>'count'='0' AND s#>>'{expenses,0,company}'='100000';
  ASSERT s#>>'{expenses,0,reviewer}'='QA 3' AND s#>>'{expenses,0,author}'='QA 2';
  ASSERT s->>'profit'='2830000';
  BEGIN
    PERFORM public.rabota_finance_void((s#>>'{expenses,0,operation_id}')::uuid);
    RAISE EXCEPTION 'Legacy void bypass';
  EXCEPTION WHEN check_violation OR insufficient_privilege THEN NULL; END;
  d:=d||'{"revision":3,"reason":"QA"}';
  PERFORM public.rabota_wallet_act_v1('void',d,gen_random_uuid());
  PERFORM pg_temp.fails('void',d,'40001');
  ASSERT public.rabota_wallet_v1()->>'balance'='3000000';
  d:='{"amount":200000,"payer":"company","method":"card","allocation":"half","purpose":"QA"}';
  PERFORM public.rabota_wallet_act_v1('expense',d,gen_random_uuid());
  s:=public.rabota_wallet_v1();
  ASSERT s->>'balance'='3100000' AND s->>'profit'='2830000';
END $$;
RESET ROLE;
DO $$
BEGIN
  ASSERT (SELECT sum(amount) FROM public.rabota_finance_operations WHERE voided_at IS NULL)=6000;
  ASSERT (SELECT count(*) FROM public.rabota_finance_operations WHERE voided_at IS NOT NULL)=1;
  ASSERT private.rabota_wallet_totals()->>'cash'='0' AND private.rabota_wallet_totals()->>'card'='-200000';
  ASSERT NOT EXISTS (SELECT FROM private.rabota_wallet_requests WHERE current_record::text LIKE '%base64%');
  ASSERT NOT EXISTS (SELECT FROM private.rabota_wallet_notices WHERE detail::text LIKE '%base64%');
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE d jsonb; e jsonb; s jsonb;
BEGIN
  PERFORM pg_temp.actor(1);
  d:='{"amount":101,"payer":"company","method":"cash","allocation":"half","purpose":"QA"}';
  PERFORM public.rabota_wallet_act_v1('expense',d,gen_random_uuid());
  s:=public.rabota_wallet_v1();
  ASSERT s#>>'{expenses,0,company}'='51' AND s#>>'{expenses,0,master}'='50';
  PERFORM public.rabota_wallet_act_v1('expense',d||'{"allocation":"company"}',gen_random_uuid());
  ASSERT public.rabota_wallet_v1()->>'balance'='3100050';
  PERFORM public.rabota_wallet_act_v1('expense',d||'{"allocation":"master"}',gen_random_uuid());
  ASSERT public.rabota_wallet_v1()->>'balance'='3100151';
  PERFORM pg_temp.grant_to(3,'{"wallet.enabled":true,"wallet.expense_add":true,"wallet.allocate":true,
    "wallet.approve":true,"wallet.expense_reject":true}');
  PERFORM pg_temp.actor(3);
  e:=public.rabota_wallet_act_v1('expense',d,gen_random_uuid());
  ASSERT e->>'status'='pending';
  PERFORM pg_temp.fails('approve',e||'{"amount":101,"revision":1,"allocation":"half"}','42501');
  PERFORM pg_temp.fails('expense_reject',e||'{"amount":101,"revision":1,"reason":"QA"}','42501');
  PERFORM pg_temp.actor(1);
  ASSERT public.rabota_wallet_v1()->>'balance'='3100151';
  PERFORM pg_temp.fails('expense_reject',e||'{"amount":101,"revision":1}','23514');
  PERFORM public.rabota_wallet_act_v1('expense_reject',e||'{"amount":101,"revision":1,"reason":"QA"}',gen_random_uuid());
  ASSERT public.rabota_wallet_v1()->>'balance'='3100151';
  PERFORM pg_temp.actor(3);
  ASSERT public.rabota_wallet_v1()#>>'{notices,0,detail,reason}'='QA';
  PERFORM pg_temp.grant_to(3,'{"wallet.enabled":true,"wallet.expense_add":true,"wallet.expense_post":true,"wallet.allocate":true}');
  PERFORM pg_temp.actor(3);
  e:=public.rabota_wallet_act_v1('expense',d,gen_random_uuid());
  ASSERT e->>'status'='confirmed';
END $$;
RESET ROLE;
ROLLBACK TO initial_balance;

-- Reverse transfer and late entries during a pending decision.
SET LOCAL ROLE authenticated;
DO $$
DECLARE d jsonb; s jsonb; t jsonb;
BEGIN
  PERFORM pg_temp.actor(1);
  PERFORM public.rabota_wallet_act_v1('expense',
    '{"amount":3850000,"payer":"master","allocation":"company","purpose":"QA"}',gen_random_uuid());
  s:=public.rabota_wallet_v1();
  ASSERT s->>'balance'='-350000';
  d:=jsonb_build_object('amount',350000,'cash',100000,'revision',s->'revision');
  t:=public.rabota_wallet_act_v1('reverse',d,gen_random_uuid());
  ASSERT public.rabota_wallet_v1(true)='{"count":0}';
  PERFORM pg_temp.fails('receive',t||'{"amount":350000}','42501');
  PERFORM pg_temp.actor(2);
  ASSERT public.rabota_wallet_v1(true)='{"count":1}';
  PERFORM pg_temp.fails('reject',t||'{"amount":350000}','23514');
  PERFORM public.rabota_wallet_act_v1('reject',t||'{"amount":350000,"reason":"QA"}',gen_random_uuid());
  ASSERT public.rabota_wallet_v1()->>'balance'='-350000';
  PERFORM pg_temp.actor(1);
  PERFORM public.rabota_wallet_act_v1('reverse',d,gen_random_uuid());
END $$;
RESET ROLE;
DO $$
BEGIN
  ASSERT private.rabota_wallet_totals()->>'cash'='0';
  PERFORM private.rabota_wallet_append('payment',gen_random_uuid(),'10000000-0000-4000-8000-000000000003',
    500000,'{"service":1300000,"profit_delta":500000}');
END $$;
SET LOCAL ROLE authenticated;
DO $$
DECLARE s jsonb; d jsonb;
BEGIN
  PERFORM pg_temp.actor(2);
  s:=public.rabota_wallet_v1();
  ASSERT s->>'balance'='150000' AND s#>>'{pending,amount}'='350000';
  d:=jsonb_build_object('id',s#>>'{pending,id}','amount',350000);
  PERFORM pg_temp.fails('receive',d||'{"cash":0}','23514');
  PERFORM public.rabota_wallet_act_v1('receive',d,gen_random_uuid());
  ASSERT public.rabota_wallet_v1()->>'balance'='500000';
  PERFORM pg_temp.actor(1);
END $$;
RESET ROLE;
DO $$
BEGIN
  ASSERT private.rabota_wallet_totals()->>'cash'='-100000';
  ASSERT private.rabota_wallet_totals()->>'card'='-250000';
  ASSERT (SELECT count(*) FROM public.rabota_finance_operations)=1;
END $$;
ROLLBACK TO initial_balance;

-- A private subscription is used by a service-role claim only. No HTTP or
-- provider integration is invoked by this test.
DO $$
DECLARE actor uuid:='00000000-0000-4000-8000-000000000003'; id2 uuid; s jsonb;
BEGIN
  PERFORM pg_temp.grant_to(3,'{"wallet.enabled":true,"wallet.receive":true}');
  PERFORM pg_temp.grant_to(4,'{"wallet.enabled":true,"wallet.receive":true,"settings.notifications":false}');
  INSERT INTO private.rabota_prospect_devices(endpoint,subscription,user_id,session_id)
    SELECT 'https://fcm.googleapis.com/qa/disabled','{"endpoint":"https://fcm.googleapis.com/qa/disabled"}',user_id,user_id
    FROM public.rabota_members WHERE full_name='QA 4';
  INSERT INTO private.rabota_prospect_devices(endpoint,subscription,user_id,session_id)
  VALUES('https://fcm.googleapis.com/qa/unused','{"endpoint":"https://fcm.googleapis.com/qa/unused"}',actor,actor);
  PERFORM pg_temp.actor(2);
  PERFORM public.rabota_wallet_act_v1('send',
    jsonb_build_object('revision',public.rabota_wallet_v1()->'revision','amount',3500000),gen_random_uuid());
  SELECT id INTO STRICT id2 FROM private.rabota_wallet_notices WHERE recipient='00000000-0000-4000-8000-000000000004';
  ASSERT public.rabota_wallet_push_jobs_v1(1,id2)='[]','Notification permission revoked';
  SELECT id INTO STRICT id2 FROM private.rabota_wallet_notices WHERE recipient=actor;
  s:=public.rabota_wallet_push_jobs_v1(1,id2);
  ASSERT s#>>'{0,recipient}'=actor::text AND NOT (s->0) ?| ARRAY['amount','detail','reason'];
  ASSERT public.rabota_wallet_push_jobs_v1(1,id2)='[]';
  PERFORM public.rabota_wallet_push_done_v1(id2,true);
  ASSERT public.rabota_wallet_v1()#>>'{pending,status}'='pending';
  UPDATE public.rabota_members SET active=false,blocked_at=now() WHERE user_id=actor;
  PERFORM pg_temp.actor(3);
  BEGIN PERFORM public.rabota_wallet_v1(); RAISE EXCEPTION 'Blocked member saw pending transfer';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM pg_temp.fails('receive','{"amount":3500000,"cash":0}','42501');
  PERFORM pg_temp.actor(1);
  ASSERT public.rabota_wallet_v1(true)='{"count":1}';
END $$;
ROLLBACK;
