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
 SELECT to_jsonb(m) INTO STRICT envelope FROM (
   SELECT user_id,role,active,master_name,full_name,blocked_at,archived_at,access_api
   FROM public.rabota_members WHERE user_id=auth.uid()) m;
 ASSERT envelope->'access_api'='1' AND envelope->'active'='true';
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
 SELECT to_jsonb(m) INTO STRICT envelope FROM (
   SELECT user_id,role,active,master_name,full_name,blocked_at,archived_at,access_api
   FROM public.rabota_members WHERE user_id=auth.uid()) m;
 ASSERT envelope->'access_api'='1' AND envelope->'active'='true';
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
 PERFORM pg_temp.grant_to(3,'{"reports.enabled":true,"reports.prospects":true,"reports.details":false}');
 result:=public.rabota_prospect_report();
 ASSERT result->'staff'='[]' AND jsonb_array_length(result->'inquiries')=1;
 ASSERT (result#>>'{inquiries,0,id}')<>(card->>'inquiry_id') AND (result#>>'{inquiries,0,prospect_id}')<>(card->>'id');
 ASSERT (result#>>'{inquiries,0,client}') IS NULL AND (result#>>'{inquiries,0,created_by}') IS NULL;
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

SAVEPOINT extra_actions;
DO $$
DECLARE
 order_id uuid;
 preview jsonb;
 assigned jsonb;
 rights jsonb:='{"ai.enabled":true,"ai.chat":true,"ai.create":true,"orders.edit":false}';
BEGIN
 PERFORM pg_temp.login(1);
 SELECT o.id INTO STRICT order_id FROM public.rabota_orders o WHERE o.assigned_user_id=pg_temp.employee(2);
 PERFORM public.rabota_helper_assign_v1(order_id,0,'assign',pg_temp.employee(5));
 PERFORM pg_temp.grant_to(5,'{}');
 assigned:=public.rabota_helper_orders_v1();
 ASSERT jsonb_array_length(assigned)=1 AND (assigned#>>'{0,id}')::uuid=order_id;
 ASSERT NOT (assigned->0 ?| ARRAY['name','phone','price','payment_amount']);
 ASSERT jsonb_array_length(public.rabota_helper_notices_v1())>0;
 PERFORM pg_temp.grant_to(5,'{"orders.scope":"own"}');
 ASSERT public.rabota_helper_orders_v1()='[]';
 ASSERT public.rabota_helper_notices_v1()='[]';
 PERFORM pg_temp.grant_to(5,'{"orders.full":true,"orders.confirm_helper":true,"settings.notifications":false}');
 ASSERT public.rabota_helper_notices_v1()='[]';
 PERFORM pg_temp.denied(format('SELECT public.rabota_helper_assign_v1(%L,1,''confirm'',NULL)',order_id));
 ASSERT (SELECT count(*)=1 FROM public.rabota_orders);
 PERFORM pg_temp.grant_to(3,rights);
 ASSERT public.rabota_ai_settings_snapshot(false)->>'instructions'='';
 PERFORM pg_temp.denied('SELECT public.rabota_ai_settings_snapshot(true)');
 preview:=public.rabota_ai_prepare_order_v3('create','QA AI',((now() AT TIME ZONE 'Europe/Moscow')::date+60)::text,
     '12:00','QA 2','80000000002','QA',10000,'QA',NULL,5,0,500);
 PERFORM pg_temp.denied(format('SELECT public.rabota_ai_confirm_order_v2(%L,false)',preview->>'draft_id'));
 PERFORM pg_temp.grant_to(3,rights||'{"ai.confirm":true}');
 PERFORM pg_temp.denied(format('SELECT public.rabota_ai_confirm_order_v2(%L,true)',preview->>'draft_id'));
 PERFORM public.rabota_ai_confirm_order_v2((preview->>'draft_id')::uuid,false);
 ASSERT (SELECT count(*)=1 FROM public.rabota_orders WHERE name='QA AI' AND travel_amount=500 AND created_by=auth.uid());
 PERFORM pg_temp.grant_to(3,'{"ai.enabled":false}');
 PERFORM pg_temp.denied(format('SELECT public.rabota_ai_confirm_order_v2(%L,false)',preview->>'draft_id'));
END $$;
ROLLBACK TO extra_actions;

-- A projected profit is an output from the existing receipt and payroll ledgers.
-- The details switch may expose a reference, never salaries or raw expenses.
RESET ROLE;
INSERT INTO private.rabota_manager_rules(member_id,revision,threshold1,threshold2,fee1,fee2,fee3,minimum,first_day,request_id)
VALUES(pg_temp.employee(3),1,15000,25000,250,500,700,15000,20,gen_random_uuid());
SET LOCAL ROLE authenticated;
DO $$
DECLARE
 order_id uuid;
 order_rev timestamptz;
 number integer;
 delegated jsonb:='{"reports.enabled":true,"reports.profit":true,"reports.details":false,"salary.enabled":false}';
 snapshot jsonb;
BEGIN
 IF to_regprocedure('private.rabota_order_money_projection()') IS NULL THEN RETURN; END IF;
 PERFORM pg_temp.grant_to(3,delegated);
 SELECT o.id,o.updated_at,o.order_number INTO STRICT order_id,order_rev,number
 FROM public.rabota_orders o WHERE o.created_by=auth.uid();
 PERFORM public.rabota_order_money_v1(order_id,order_rev,gen_random_uuid(),'pay',
   '{"service":1000000,"travel":0,"total":1000000,"cash":400000,"card":600000,"receiver":"master","radiators":5,"loops":null,"discount":0}');
 snapshot:=public.rabota_finance_access_v1();
 ASSERT snapshot->'profit'='[{"net_profit":3250,"pending":false}]'::jsonb,snapshot->'profit';
 BEGIN
   PERFORM pg_temp.grant_to(4,'{"salary.enabled":true,"salary.payout":true,"salary.cashboxes":["card"],
     "salary.staff":["00000000-0000-4000-8000-000000000003"]}');
   snapshot:=public.rabota_finance_access_v1();
   ASSERT jsonb_array_length(snapshot->'salaries')=1 AND snapshot#>>'{salaries,0,employee_name}'='QA 3';
   ASSERT (snapshot#>>'{salaries,0,due}')::numeric=250;
   PERFORM pg_temp.denied('SELECT public.rabota_manager_payroll_v1(pg_temp.employee(3))');
   PERFORM pg_temp.denied('SELECT public.rabota_staff_payroll_v1(pg_temp.employee(3),true)');
   PERFORM pg_temp.denied($q$SELECT public.rabota_manager_payroll_payout_v1(pg_temp.employee(3),250,'cash','QA',gen_random_uuid())$q$);
   PERFORM pg_temp.denied($q$SELECT public.rabota_helper_payout_v1(pg_temp.employee(5),1,'card','QA',gen_random_uuid())$q$);
   PERFORM pg_temp.denied($q$SELECT public.rabota_payroll_payout_v3(1,'card','QA',gen_random_uuid(),pg_temp.employee(2))$q$);
   snapshot:=public.rabota_manager_payroll_payout_v1(pg_temp.employee(3),250,'card','QA',gen_random_uuid());
   ASSERT (snapshot->>'due')::numeric=0;
   RAISE EXCEPTION 'Undo the isolated payout before testing refund' USING ERRCODE='PT401';
 EXCEPTION WHEN SQLSTATE 'PT401' THEN NULL; END;
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_record_expense_v1(1000.01,'[QA] QA · Заказ №'||number,gen_random_uuid());
 PERFORM pg_temp.login(3);
 snapshot:=public.rabota_finance_access_v1();
 ASSERT snapshot->'profit'='[{"net_profit":2249.99,"pending":false}]'::jsonb,snapshot->'profit';
 ASSERT snapshot->'salaries'='[]' AND snapshot->'receipts'='[]' AND snapshot->'expenses'='[]';
 PERFORM pg_temp.grant_to(3,delegated||'{"reports.details":true}');
 snapshot:=public.rabota_finance_access_v1();
 ASSERT snapshot->'profit'=jsonb_build_array(jsonb_build_object('order_id',order_id,
    'order_number',number,'net_profit',2249.99,'pending',false)),snapshot->'profit';
 PERFORM pg_temp.grant_to(3,delegated||'{"reports.staff":[]}');
 ASSERT public.rabota_finance_access_v1()->'profit'='[]';
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_order_money_v1(order_id,(SELECT updated_at FROM public.rabota_orders WHERE id=order_id),
     gen_random_uuid(),'refund','{"reason":"QA","total":1000000,"manager":"cancel","payer":"company","allocation":"original"}');
 PERFORM pg_temp.grant_to(3,delegated);
 snapshot:=public.rabota_finance_access_v1();
 ASSERT snapshot->'profit'='[{"net_profit":-1000.01,"pending":false}]'::jsonb,snapshot->'profit';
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
 PERFORM pg_temp.denied($q$SELECT public.rabota_delete_order(gen_random_uuid())$q$);
 PERFORM pg_temp.denied($q$SELECT public.rabota_access_v1()$q$);
 ASSERT NOT private.rabota_can('wallet.receive');
END $$;
ROLLBACK;
