-- Only in an isolated replica with access-seed, wallet-settings and personal access.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$ BEGIN
 IF (SELECT count(*) FROM auth.users)<>6 OR NOT EXISTS(
   SELECT FROM public.rabota_members WHERE user_id='00000000-0000-4000-8000-000000000002' AND master_name='QA 2')
   OR EXISTS(SELECT FROM public.rabota_orders) THEN
   RAISE EXCEPTION 'Isolated fixture required';
 END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS vault;
CREATE TABLE IF NOT EXISTS vault.decrypted_secrets(name text,decrypted_secret text,created_at timestamptz);
DO $$ BEGIN IF EXISTS(SELECT FROM vault.decrypted_secrets) THEN RAISE EXCEPTION 'Unexpected webhook settings'; END IF; END $$;

CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int,session_number int DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),
   'session_id',pg_temp.employee(coalesce(session_number,n)))::text,true);
END $$;
CREATE FUNCTION pg_temp.grant_to(n int,r jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_set_access_v1(pg_temp.employee(n),(public.rabota_access_v1(pg_temp.employee(n))->>'revision')::int,r,gen_random_uuid());
 PERFORM pg_temp.login(n);
END $$;
CREATE FUNCTION pg_temp.denied(q text,expected text DEFAULT '42501') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 EXECUTE q;
 RAISE EXCEPTION 'Missing access check' USING ERRCODE='PT500';
EXCEPTION WHEN OTHERS THEN IF SQLSTATE<>expected THEN RAISE; END IF;
END $$;

-- Recover the sequence ACL omitted by the catalog-only fixture (migration 20261117).
GRANT USAGE ON SEQUENCE public.rabota_order_number_seq TO authenticated;
INSERT INTO public.rabota_module_visibility(user_id,hidden_modules) VALUES(pg_temp.employee(4),'{orders,prospects}');
SET LOCAL ROLE authenticated;

DO $$
DECLARE
 first_id uuid:=gen_random_uuid();
 request uuid:=gen_random_uuid();
 proposed jsonb:='{"wallet.enabled":true,"wallet.receive":true,"orders.edit":false,"orders.scope":"own"}';
 envelope jsonb;
BEGIN
 PERFORM pg_temp.login(1);
 ASSERT (public.rabota_access_v1()->'rights'->'wallet.enabled')='true';
 ASSERT (public.rabota_access_v1(pg_temp.employee(2))->'rights') @>
   '{"wallet.balance":true,"wallet.correct":true,"wallet.send":true,"wallet.receive":false,"wallet.reconcile":false}';
 ASSERT (public.rabota_access_v1(pg_temp.employee(6))->'rights'->'wallet.enabled')='false';
 ASSERT (public.rabota_access_v1(pg_temp.employee(4))->'rights') @>
   '{"orders.enabled":false,"orders.full":false,"orders.pay":false,"calendar.enabled":false,"prospects.enabled":false}';
 ASSERT (public.rabota_access_v1(pg_temp.employee(5))->'rights') @>
   '{"orders.full":false,"orders.report_helper":true,"wallet.enabled":false,"settings.notifications":true}';
 ASSERT (public.rabota_access_v1(pg_temp.employee(3))->'rights') @>
   '{"orders.edit":true,"wallet.enabled":false,"salary.payout":false,"refunds.create":false}';
 PERFORM pg_temp.denied($q$SELECT public.rabota_set_access_v1(pg_temp.employee(1),1,'{}',gen_random_uuid())$q$);
 PERFORM pg_temp.denied($q$SELECT public.rabota_set_access_v1(pg_temp.employee(3),1,'{"role":"owner"}',gen_random_uuid())$q$,'22023');
 PERFORM pg_temp.denied($q$SELECT public.rabota_set_access_v1(pg_temp.employee(3),1,'{"payments.cashboxes":["other"]}',gen_random_uuid())$q$,'22023');
 PERFORM pg_temp.denied($q$SELECT public.rabota_set_access_v1(pg_temp.employee(3),1,'{"salary.staff":["invalid"]}',gen_random_uuid())$q$,'22023');
 PERFORM pg_temp.denied($q$SELECT public.rabota_set_access_v1(pg_temp.employee(3),1,'{"orders.scope":"other"}',gen_random_uuid())$q$,'22023');
 INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,service_type,radiators)
 VALUES('QA owner','QA 6','2027-01-03','11:00','Записан',10000,'flush',5);

 PERFORM pg_temp.login(3);
 ASSERT (SELECT count(*)=2 FROM public.rabota_assignable_masters_v2());
 ASSERT NOT public.rabota_access_v1()?'staff';
 PERFORM pg_temp.denied($q$SELECT public.rabota_access_v1(pg_temp.employee(2))$q$);
 PERFORM pg_temp.denied($q$SELECT public.rabota_set_access_v1(pg_temp.employee(3),1,'{}',gen_random_uuid())$q$);
 PERFORM pg_temp.denied($q$SELECT public.rabota_set_access_v1(pg_temp.employee(4),1,'{}',gen_random_uuid())$q$);
 PERFORM pg_temp.denied($q$SELECT * FROM private.rabota_access_overrides$q$);
 PERFORM pg_temp.denied($q$SELECT private.rabota_payroll_snapshot_base_v3()$q$);
 INSERT INTO public.rabota_orders(id,name,master,appointment_date,appointment_time,status,price,service_type,radiators)
 VALUES(first_id,'QA manager','QA 2','2027-01-04','11:00','Записан',10000,'flush',5);
 ASSERT (SELECT count(*)=2 FROM public.rabota_orders);
 ASSERT (SELECT created_by=auth.uid() FROM public.rabota_orders WHERE id=first_id);
 ASSERT NOT (public.rabota_business_settings_v1(true)?'payroll');
 ASSERT NOT ((public.rabota_business_settings_v1(true)#>'{diagnostic,settings}')?'managerFee');
 PERFORM pg_temp.login(1);
 envelope:=public.rabota_set_access_v1(pg_temp.employee(3),1,proposed,request);
 ASSERT jsonb_array_length(envelope->'audit')=1 AND envelope->'revision'='2';
 ASSERT envelope->'rights' @> '{"wallet.receive":true,"wallet.reconcile":false,"wallet.balance":false,"orders.edit":false}';
 ASSERT envelope=public.rabota_set_access_v1(pg_temp.employee(3),1,proposed,request);
 BEGIN
   PERFORM public.rabota_set_access_v1(pg_temp.employee(3),1,'{}',request);
   RAISE EXCEPTION 'Wrong request fingerprint';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 PERFORM pg_temp.denied($q$SELECT public.rabota_set_access_v1(pg_temp.employee(3),1,'{}',gen_random_uuid())$q$,'40001');
 PERFORM pg_temp.denied($q$SELECT public.rabota_staff_update(pg_temp.employee(3),'permissions',2,gen_random_uuid())$q$,'40001');
 PERFORM pg_temp.login(3);
 ASSERT (SELECT count(*)=1 AND bool_and(id=first_id) FROM public.rabota_orders);
 PERFORM pg_temp.denied($q$UPDATE public.rabota_orders SET price=1$q$);
 PERFORM pg_temp.denied($q$UPDATE public.rabota_orders SET created_by=pg_temp.employee(1)$q$);
 PERFORM pg_temp.grant_to(3,'{"orders.enabled":false,"orders.edit":true,"wallet.enabled":false,"wallet.receive":true}');
 ASSERT NOT EXISTS(SELECT FROM public.rabota_orders);
 ASSERT NOT private.rabota_can('wallet.receive') AND NOT private.rabota_can('orders.edit');
 PERFORM pg_temp.denied($q$INSERT INTO public.rabota_orders(name) VALUES('QA denied')$q$);
 PERFORM pg_temp.login(4);
 ASSERT NOT EXISTS(SELECT FROM public.rabota_orders);
 PERFORM pg_temp.grant_to(4,'{"orders.enabled":true,"orders.full":true,"orders.edit":false,"orders.assign":false,"orders.reschedule":false}');
 ASSERT (SELECT count(*)=2 FROM public.rabota_orders);
 PERFORM pg_temp.denied($q$UPDATE public.rabota_orders SET master='QA 6' WHERE master='QA 2'$q$);
 PERFORM pg_temp.denied($q$UPDATE public.rabota_orders SET appointment_date='2027-01-05'$q$);
 PERFORM pg_temp.login(2);
 ASSERT (SELECT count(*)=1 AND bool_and(id=first_id) FROM public.rabota_orders);
 PERFORM pg_temp.denied($q$UPDATE public.rabota_orders SET status='Выполнен'$q$);
 ASSERT public.rabota_master_action(first_id,'accept')='В работе';
 PERFORM pg_temp.grant_to(2,'{"orders.complete":false,"wallet.enabled":false,"payments.enabled":false,"salary.enabled":false}');
 PERFORM pg_temp.denied($q$SELECT public.rabota_master_action(id,'complete') FROM public.rabota_orders$q$,'P0001');
 ASSERT NOT (public.rabota_payroll_snapshot_v3() ?| ARRAY['orders','accounting_receipts','wallet_payments','wallet_totals']);
 ASSERT NOT private.rabota_can('wallet.correct');
 PERFORM pg_temp.login(5);
 ASSERT NOT EXISTS(SELECT FROM public.rabota_orders);
 PERFORM pg_temp.grant_to(5,'{"orders.full":true,"orders.scope":"all","orders.edit":true,"orders.assign":false}');
 ASSERT (SELECT count(*)=2 FROM public.rabota_orders);
 UPDATE public.rabota_orders SET details='QA delegated edit' WHERE id=first_id;
 ASSERT EXISTS(SELECT FROM public.rabota_orders WHERE details='QA delegated edit');
 PERFORM pg_temp.denied($q$UPDATE public.rabota_orders SET master='QA 6' WHERE master='QA 2'$q$);
END $$;

DO $$
DECLARE
 expense_id uuid;
 income_id uuid;
 chat uuid;
 result jsonb;
 card jsonb;
 prospect jsonb:=jsonb_build_object('request_id',gen_random_uuid(),'source','avito','phone','80000000001',
      'next_date',(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date,'mode','call','action','create');
BEGIN
 PERFORM pg_temp.grant_to(3,'{"salary.enabled":false,"orders.enabled":false,"reminders.enabled":false}');
 PERFORM pg_temp.denied($q$SELECT public.rabota_finance_access_v1()$q$);
 PERFORM pg_temp.denied($q$SELECT public.rabota_record_expense_v1(129.15,'QA',gen_random_uuid())$q$);
 PERFORM pg_temp.denied($q$SELECT public.rabota_reminders()$q$);
 PERFORM pg_temp.denied($q$SELECT public.rabota_business_settings_history_v1('payroll',5)$q$);
 PERFORM pg_temp.denied($q$SELECT public.rabota_order_sources_v1()$q$);
 PERFORM pg_temp.denied($q$SELECT public.rabota_prospect_report()$q$);
 PERFORM pg_temp.grant_to(3,'{"expenses.enabled":true,"expenses.create":true,"expenses.void":true,
    "payments.enabled":true,"payments.create":true,"payments.income":true,"payments.cashboxes":["card"],
    "salary.enabled":false,"reports.enabled":true,"reports.sources":true,"reports.profit":true,"reports.review":true,
    "reports.details":false,"business.enabled":true,"business.payroll":true,"business.history":true}');
 ASSERT public.rabota_business_settings_v1(true)?'payroll';
 PERFORM public.rabota_business_settings_history_v1('payroll',5);
 PERFORM pg_temp.denied($q$SELECT public.rabota_business_settings_history_v1('pricing',5)$q$);
 PERFORM pg_temp.denied($q$SELECT public.rabota_business_settings_save_v1('payroll',1,'{}',gen_random_uuid(),NULL)$q$);
 ASSERT jsonb_array_length(public.rabota_order_sources_v1()->'orders')=1;
 PERFORM public.rabota_reminders();
 expense_id:=public.rabota_record_expense_v1(129.15,'QA',gen_random_uuid());
 income_id:=public.rabota_cashbook_record_v1('income',340.72,NULL,'card','QA',gen_random_uuid());
 PERFORM pg_temp.denied($q$SELECT public.rabota_cashbook_record_v1('income',123,NULL,'cash','QA',gen_random_uuid())$q$);
 result:=public.rabota_finance_access_v1();
 ASSERT result->'salaries'='[]' AND result->'profit'='[]' AND result->'review'='[]';
 ASSERT (result#>>'{expenses,0,id}')::uuid=expense_id AND (result#>>'{cashbook,0,id}')::uuid=income_id;
 ASSERT (SELECT count(*)=1 FROM public.rabota_finance_operations);
 PERFORM pg_temp.grant_to(4,'{"expenses.enabled":true,"expenses.void":true,"payments.enabled":true,
    "payments.income":true,"payments.cashboxes":["cash"],"payments.staff":["00000000-0000-4000-8000-000000000003"]}');
 ASSERT NOT EXISTS(SELECT FROM public.rabota_finance_operations);
 ASSERT NOT EXISTS(SELECT FROM public.rabota_cashbook_entries);
 ASSERT public.rabota_finance_access_v1()->'cashbook'='[]';
 PERFORM pg_temp.denied(format('SELECT public.rabota_finance_void(%L)',expense_id),'P0001');
 PERFORM pg_temp.login(3);
 ASSERT public.rabota_finance_void(expense_id);
 ASSERT public.rabota_finance_access_v1()->'expenses'='[]';
 card:=public.rabota_prospect_write(prospect)->'item';
 ASSERT card->>'name'='';
 PERFORM pg_temp.login(4);
 PERFORM pg_temp.denied($q$SELECT public.rabota_prospect_read('{"action":"count"}')$q$);
 PERFORM pg_temp.grant_to(4,'{"prospects.enabled":true,"prospects.scope":"own","prospects.create":false}');
 ASSERT public.rabota_prospect_read('{"action":"count"}')='{"count":0}';
 PERFORM pg_temp.denied(format('SELECT public.rabota_prospect_write(%L)',prospect||jsonb_build_object('request_id',gen_random_uuid())));
 PERFORM pg_temp.grant_to(4,'{"prospects.enabled":true,"prospects.scope":"all","prospects.edit":false,"prospects.archive":true}');
 ASSERT public.rabota_prospect_read('{"action":"count"}')='{"count":1}';
 PERFORM pg_temp.denied(format('SELECT public.rabota_prospect_write(%L)',jsonb_build_object(
   'id',card->>'id','version',1,'action','edit','request_id',gen_random_uuid())));
 PERFORM public.rabota_prospect_write(jsonb_build_object(
   'id',card->>'id','version',1,'action','archive','request_id',gen_random_uuid()));
 ASSERT public.rabota_prospect_read('{"action":"count"}')='{"count":0}';

 PERFORM pg_temp.grant_to(5,'{"ai.enabled":true,"ai.chat":true,"ai.confirm":true,"ai.create":true}');
 ASSERT private.rabota_can('ai.chat') AND NOT private.rabota_can('ai.create');
 INSERT INTO public.rabota_ai_chats(title) VALUES('QA') RETURNING id INTO chat;
 INSERT INTO public.rabota_ai_messages(chat_id,role,content) VALUES(chat,'user','QA');
 ASSERT EXISTS(SELECT FROM public.rabota_ai_messages);
 PERFORM pg_temp.grant_to(3,'{"ai.enabled":true,"ai.chat":true}');
 ASSERT NOT EXISTS(SELECT FROM public.rabota_ai_chats);
 ASSERT NOT EXISTS(SELECT FROM public.rabota_ai_messages);
 PERFORM pg_temp.denied(format('INSERT INTO public.rabota_ai_messages(chat_id,role,content) VALUES(%L,''user'',''QA'')',chat));
 PERFORM pg_temp.grant_to(5,'{"ai.enabled":false,"ai.chat":true}');
 ASSERT NOT EXISTS(SELECT FROM public.rabota_ai_chats);
 PERFORM pg_temp.denied($q$INSERT INTO public.rabota_ai_chats(title) VALUES('QA')$q$);
 PERFORM pg_temp.grant_to(5,'{"ai.enabled":true,"ai.chat":true}');
 ASSERT NOT EXISTS(SELECT FROM public.rabota_ai_chats);
 PERFORM pg_temp.login(1,2);
 PERFORM pg_temp.denied($q$SELECT public.rabota_access_v1()$q$);
 ASSERT NOT EXISTS(SELECT FROM public.rabota_orders);
END $$;

RESET ROLE;
UPDATE public.rabota_members SET active=false,blocked_at=now() WHERE user_id=pg_temp.employee(3);
UPDATE auth.sessions SET not_after=now()-interval '1 minute' WHERE user_id=pg_temp.employee(1);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 PERFORM pg_temp.login(3);
 ASSERT NOT private.rabota_can('ai.chat');
 ASSERT NOT EXISTS(SELECT FROM public.rabota_orders);
 PERFORM pg_temp.denied($q$SELECT public.rabota_access_v1()$q$);
 PERFORM pg_temp.login(1);
 PERFORM pg_temp.denied($q$SELECT public.rabota_access_v1()$q$);
 ASSERT NOT private.rabota_can('wallet.receive');
END $$;
ROLLBACK;
