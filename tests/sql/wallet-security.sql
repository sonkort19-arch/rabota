-- After wallet_cutover, on the CRM-only synthetic fixture. No HTTP, no push.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$
BEGIN
  IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6
    OR (SELECT count(*) FROM public.rabota_members WHERE full_name LIKE 'QA _')<>6
    OR EXISTS (SELECT FROM private.rabota_wallet_journal)
    OR EXISTS (SELECT FROM public.rabota_orders) THEN
    RAISE EXCEPTION 'Isolated local CRM fixture required';
  END IF;
  ASSERT NOT EXISTS (
    SELECT FROM pg_class c WHERE c.relnamespace='private'::regnamespace
     AND c.relname LIKE 'rabota_wallet_%' AND c.relkind='r' AND
       (NOT c.relrowsecurity OR has_table_privilege('authenticated',c.oid,'select,insert,update,delete')
        OR has_table_privilege('anon',c.oid,'select,insert,update,delete')
        OR has_table_privilege('service_role',c.oid,'select,insert,update,delete'))
  );
  ASSERT NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace,'private'::regnamespace)
     AND p.proname LIKE 'rabota_wallet_%' AND (
      has_function_privilege('anon',p.oid,'execute')
      OR (has_function_privilege('authenticated',p.oid,'execute') AND p.proname NOT IN
        ('rabota_wallet_v1','rabota_wallet_act_v1','rabota_wallet_request_v1','rabota_wallet_audit_v1',
         'rabota_wallet_receipt_v1','rabota_wallet_resolve_v1','rabota_wallet_resolution_v1'))
      OR (p.prosecdef AND p.pronamespace='public'::regnamespace)
      OR (p.prosecdef AND NOT 'search_path=""'=ANY(p.proconfig)))
  );
  ASSERT NOT has_function_privilege('authenticated','public.rabota_finance_record(text,numeric,uuid,text)','execute');
  ASSERT NOT has_function_privilege('authenticated','public.rabota_salary_payout_v2(text,numeric,text,text,uuid,uuid)','execute');
END $$;

CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),
      'session_id',pg_temp.employee(n))::text,true);
END $$;
CREATE FUNCTION pg_temp.allow(keys text[]) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  key text;
  requested jsonb:='{"wallet.enabled":true,"orders.enabled":false,"salary.enabled":false,
    "payments.enabled":false,"refunds.enabled":false,"expenses.enabled":false}';
BEGIN
  FOREACH key IN ARRAY keys LOOP
    requested:=requested||jsonb_build_object('wallet.'||key,true);
  END LOOP;
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_set_access_v1(pg_temp.employee(3),
    (public.rabota_access_v1(pg_temp.employee(3))->>'revision')::int,requested,gen_random_uuid());
  PERFORM pg_temp.login(3);
  RETURN public.rabota_wallet_v1()-ARRAY['count','master','can_export'];
END $$;

-- Distinct marker values detect accidental exposure in any nested fields.
DO $$
DECLARE
  job uuid:='10000000-0000-4000-8000-000000000001';
  original jsonb:='{"service":1300000,"travel":0,"total":1300000,"discount":11000,"discount_reason":"regular",
    "order_number":10001,"master":810001,"manager":72613,"helper":14151,"profit_delta":333997,
    "paid_by":"hidden-staff","comment":"discount-only","unpaid_reversal":95119}';
  updated jsonb:=original||'{"master":750002,"total":1200000,"discount":111000,"reason":"correction-only"}';
  refund jsonb:=updated||'{"allocation":"company","refund_master":0,"refund_company":1200000,"payer":"company"}';
BEGIN
  PERFORM pg_temp.login(1);
  INSERT INTO public.rabota_orders(id,name,master,assigned_user_id,order_number,status)
    VALUES(job,'QA','QA 2',pg_temp.employee(2),10001,'Выполнен');
  PERFORM private.rabota_wallet_append('payment',gen_random_uuid(),job,500000,
    original||jsonb_build_object('before',original,'after',original));
  PERFORM private.rabota_wallet_append('correction',gen_random_uuid(),job,-50000,
    updated||jsonb_build_object('before',original,'after',updated));
  PERFORM private.rabota_wallet_append('refund',gen_random_uuid(),job,0,
    refund||jsonb_build_object('before',updated,'after',refund));
  INSERT INTO private.rabota_prospect_devices(endpoint,subscription,user_id,session_id)
    VALUES('https://fcm.googleapis.com/qa/unused','{"endpoint":"https://fcm.googleapis.com/qa/unused"}',
      pg_temp.employee(3),pg_temp.employee(3));
  INSERT INTO private.rabota_wallet_issues(id,kind,reason,amount,order_number,version)
    VALUES(gen_random_uuid(),'legacy_receiver','owner-only',1000000,10002,now());
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE
  job uuid:='10000000-0000-4000-8000-000000000001';
  s jsonb;
  key text;
BEGIN
  PERFORM pg_temp.login(1);
  ASSERT public.rabota_wallet_v1()#>>'{issues,0,reason}'='owner-only';
  PERFORM pg_temp.login(2);
  s:=public.rabota_wallet_v1();
  ASSERT s->'blocked'='true' AND NOT s?'issues';
  BEGIN
    PERFORM public.rabota_wallet_act_v1('send',
      jsonb_build_object('amount',s->'balance','revision',s->'revision'),gen_random_uuid());
    RAISE EXCEPTION 'Unresolved balance submitted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  s:=pg_temp.allow(ARRAY['receive']);
  ASSERT s='{}' AND public.rabota_wallet_v1(true)='{"count":0}';
  ASSERT public.rabota_payroll_snapshot_v3()-ARRAY['version','state','accounting_version']='{}';
  ASSERT NOT EXISTS(SELECT FROM public.rabota_orders WHERE id=job);
  ASSERT NOT EXISTS(SELECT FROM public.rabota_finance_operations);
  BEGIN PERFORM public.rabota_wallet_resolution_v1(gen_random_uuid()); RAISE EXCEPTION 'Resolution history exposed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.rabota_finance_access_v1(); RAISE EXCEPTION 'Finance projection exposed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.rabota_wallet_receipt_v1(job); RAISE EXCEPTION 'Receipt exposed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.rabota_record_order_payment(job,1,'card','flush',1); RAISE EXCEPTION 'Old payment accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.rabota_payroll_refund_v3(job,1,'QA',gen_random_uuid()); RAISE EXCEPTION 'Old refund accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.rabota_cashbook_record_v1('income',1,NULL,'cash','QA',gen_random_uuid());
    RAISE EXCEPTION 'Cashbook bypass';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.rabota_record_expense_v1(1,'QA',gen_random_uuid()); RAISE EXCEPTION 'Legacy expense accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.rabota_payroll_payout_v3(1,'cash','QA',gen_random_uuid(),pg_temp.employee(2));
    RAISE EXCEPTION 'Payout accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.rabota_staff_payroll_v1(pg_temp.employee(2),true); RAISE EXCEPTION 'Staff payroll exposed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.rabota_wallet_push_jobs_v1(); RAISE EXCEPTION 'Push subscriptions exposed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  FOREACH key IN ARRAY ARRAY['balance','reconcile','transfers','expenses','discounts','corrections','analytics',
    'profit','accruals','export','receive','reject','expense_add','receipts','allocate','approve','expense_reject',
    'expense_post','expense_void','reverse','correct','correct_closed','refund','refund_decide','send','confirm_reverse']
  LOOP
    s:=pg_temp.allow(ARRAY[key]);
    ASSERT s::text !~ 'owner-only|hidden-staff|: (72613|14151|95119)[,}]|profit_delta|manager_cancelled|actor_name',key||' exposed private fields';
    IF key<>'accruals' THEN ASSERT s::text !~ ': (810001|750002)[,}]',key||' exposed payroll'; END IF;
    ASSERT NOT s?'notices' OR s->'notices'='[]',key||' exposed old notifications';
    ASSERT NOT s?'issues' AND NOT s?'revision',key||' exposed administration';
    ASSERT (s?'profit')=(key='profit') AND (s?'entries')=(key='reconcile')
       AND (s?'accruals')=(key='accruals') AND (s?'analytics')=(key='analytics');
    ASSERT (s?'discounts')=(key='discounts') AND (s?'corrections')=(key='corrections');
    ASSERT (s?'balance')=(key IN ('balance','reconcile')),key||' exposed running balance';
    IF key='accruals' THEN
      ASSERT s#>>'{accruals,0,detail,master}'='810001';
      ASSERT s#>>'{accruals,1,detail,master}'='-59999';
      ASSERT s#>>'{accruals,2,detail,master}'='-750002';
    ELSIF key='reconcile' THEN
      ASSERT s#>>'{entries,2,saldo}'='450000';
      ASSERT NOT s::text ~ 'discount-only|correction-only';
    END IF;
  END LOOP;
END $$;
RESET ROLE;

DO $$
BEGIN
  UPDATE private.rabota_wallet_issues SET resolved_at=clock_timestamp();
END $$;
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  photo text:='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+PHOsGQAAAABJRU5ErkJggg==';
  s jsonb; e jsonb; t jsonb; receipt_id uuid; req uuid:=gen_random_uuid();
BEGIN
  PERFORM pg_temp.allow(ARRAY['receive']);
  PERFORM pg_temp.login(2);
  s:=public.rabota_wallet_v1();
  t:=public.rabota_wallet_act_v1('send',
    jsonb_build_object('amount',s->'balance','revision',s->'revision'),gen_random_uuid());
  -- A later expense cannot change the pending snapshot.
  e:=public.rabota_wallet_act_v1('expense',
    jsonb_build_object('amount',501,'purpose','private-cost','receipt',photo),req);
  receipt_id:=(e->>'id')::uuid;
  PERFORM pg_temp.login(3);
  s:=public.rabota_wallet_v1();
  ASSERT s#>>'{pending,amount}'='450000' AND s#>>'{pending,event_id}' IS NOT NULL;
  ASSERT NOT s?'expenses' AND NOT s?'entries' AND NOT s?'notices' AND NOT s?'balance';
  s:=pg_temp.allow(ARRAY['balance']);
  ASSERT NOT (s->'pending') ?| ARRAY['cash','card','sender','receiver','entries','id'];
  s:=pg_temp.allow(ARRAY['receipts']);
  ASSERT public.rabota_wallet_receipt_v1(receipt_id)=photo;
  ASSERT s#>>'{expenses,0,receipt}'='true' AND NOT s::text ~ 'private-cost|501,|base64';
  s:=pg_temp.allow(ARRAY['receive','reconcile']);
  ASSERT s#>>'{pending,entries,2,saldo}'='450000' AND s::text !~ 'private-cost|: (72613|14151|810001|750002)[,}]';
  BEGIN PERFORM public.rabota_wallet_receipt_v1(receipt_id); RAISE EXCEPTION 'Receipt still accessible';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_wallet_act_v1('approve',e||'{"amount":501,"revision":1,"allocation":"half"}',gen_random_uuid());
  s:=public.rabota_wallet_v1();
  ASSERT s->>'balance'='449749' AND s#>>'{pending,closing}'='450000';
  ASSERT jsonb_array_length(s#>'{pending,entries}')=3;
  s:=pg_temp.allow('{}');
  ASSERT s='{}' AND public.rabota_wallet_v1(true)='{"count":0}';
  BEGIN PERFORM public.rabota_wallet_act_v1('receive',t||'{"amount":450000,"cash":0}',gen_random_uuid());
    RAISE EXCEPTION 'Receipt permission still active';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_wallet_act_v1('receive',t||'{"amount":450000,"cash":0}',gen_random_uuid());
  ASSERT public.rabota_wallet_v1()->>'balance'='-251';
  PERFORM public.rabota_wallet_act_v1('reverse',
    jsonb_build_object('amount',251,'cash',1,'revision',public.rabota_wallet_v1()->'revision'),gen_random_uuid());
  s:=pg_temp.allow(ARRAY['receive']);
  ASSERT s='{}' AND public.rabota_wallet_v1(true)='{"count":0}';
  PERFORM pg_temp.login(2);
  ASSERT public.rabota_wallet_v1(true)='{"count":1}';
  PERFORM public.rabota_wallet_act_v1('receive',
      jsonb_build_object('id',public.rabota_wallet_v1()#>>'{pending,id}','amount',251),gen_random_uuid());
  ASSERT public.rabota_wallet_v1()->>'balance'='0';
END $$;
RESET ROLE;
-- Distinguish a free-form wallet purpose from an authorized order link.
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  d jsonb:='{"amount":30,"purpose":"[QA] QA · Заказ №10001"}';
  e jsonb;
BEGIN
  PERFORM pg_temp.login(2);
  e:=public.rabota_wallet_act_v1('expense',d,gen_random_uuid());
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_wallet_act_v1('approve',e||'{"amount":30,"revision":1,"allocation":"half"}',gen_random_uuid());
  ASSERT EXISTS(SELECT FROM public.rabota_finance_operations WHERE amount=0.15 AND note='[QA] QA — Заказ №10001');
  d:=d||jsonb_build_object('purpose','[QA] QA · Заказ №'||(SELECT order_number FROM public.rabota_orders));
  e:=public.rabota_wallet_act_v1('expense',d||'{"amount":100,"payer":"company","method":"cash"}',gen_random_uuid());
  ASSERT EXISTS(SELECT FROM public.rabota_finance_operations WHERE amount=0.5 AND note=d->>'purpose');
  PERFORM pg_temp.allow(ARRAY['expenses','expense_add','allocate','expense_post']);
  BEGIN
    PERFORM public.rabota_wallet_act_v1('void',e||'{"amount":100,"revision":2,"reason":"QA"}',gen_random_uuid());
    RAISE EXCEPTION 'Posting implied void permission';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM pg_temp.allow(ARRAY['expenses','expense_void']);
  PERFORM public.rabota_wallet_act_v1('void',e||'{"amount":100,"revision":2,"reason":"QA"}',gen_random_uuid());
  PERFORM pg_temp.allow('{}');
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$ BEGIN
  ASSERT public.rabota_wallet_push_jobs_v1(40)='[]','Revoked or stale recipient was scheduled for delivery';
END $$;
ROLLBACK;
