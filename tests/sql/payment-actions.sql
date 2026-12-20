-- Run only against the synthetic local access-seed / wallet-settings fixture.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$
BEGIN
 IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6
    OR (SELECT count(*) FROM public.rabota_members WHERE full_name LIKE 'QA _')<>6
    OR EXISTS(SELECT FROM public.rabota_orders WHERE paid OR assigned_user_id::text NOT LIKE '00000000-0000-4000-8000-00000000000_')
    OR EXISTS(SELECT FROM private.rabota_payment_sources) OR EXISTS(SELECT FROM private.rabota_payment_opening)
    OR EXISTS(SELECT FROM vault.decrypted_secrets) THEN RAISE EXCEPTION 'Isolated synthetic fixture required'; END IF;
 ASSERT NOT has_function_privilege('anon','public.rabota_payment_action_v1(text,uuid,jsonb)','EXECUTE');
 ASSERT NOT has_function_privilege('authenticated','private.rabota_payment_retire(uuid,text,uuid,text)','EXECUTE');
 ASSERT NOT has_table_privilege('authenticated','private.rabota_payment_commands','SELECT');
 ASSERT NOT has_table_privilege('authenticated','private.rabota_payment_actions','INSERT');
 ASSERT NOT has_table_privilege('service_role','private.rabota_payment_categories','UPDATE');
END $$;

CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int,s int DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),
   'session_id',pg_temp.employee(coalesce(s,n)))::text,true);
END $$;
CREATE FUNCTION pg_temp.parts(cash bigint,card bigint,days_back int DEFAULT 0) RETURNS jsonb
LANGUAGE sql AS $$
 SELECT jsonb_build_object('cash',cash,'card',card,'date',(clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date-days_back)
$$;
CREATE FUNCTION pg_temp.action(kind text,body jsonb,request uuid DEFAULT gen_random_uuid()) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE result jsonb;
BEGIN
 result:=public.rabota_payment_action_v1(kind,request,body);
 ASSERT result->'ok'='true' AND result->>'id' IS NOT NULL;
 RETURN (result->>'id')::uuid;
END $$;
CREATE FUNCTION pg_temp.refuse(kind text,body jsonb,code text,request uuid DEFAULT gen_random_uuid(),message text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM public.rabota_payment_action_v1(kind,request,body);
 SET CONSTRAINTS ALL IMMEDIATE;
 RAISE EXCEPTION 'Unexpected success: %',kind USING ERRCODE='PT500';
EXCEPTION WHEN OTHERS THEN
 IF SQLSTATE<>code OR (message IS NOT NULL AND SQLERRM NOT LIKE message) THEN RAISE; END IF;
END $$;
CREATE FUNCTION pg_temp.check_stock(cash bigint,card bigint,due bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE s jsonb;
BEGIN
 SET CONSTRAINTS ALL IMMEDIATE;
 SET CONSTRAINTS ALL DEFERRED;
 s:=public.rabota_payments_v1();
 ASSERT s @> jsonb_build_object('cash',cash,'card',card,'salary_due',due),
   format('Unexpected stock %s / %s / %s',s->>'cash',s->>'card',s->>'salary_due');
END $$;

SET LOCAL ROLE authenticated;
DO $$
BEGIN
 FOR n IN 2..6 LOOP
   PERFORM pg_temp.login(n);
   PERFORM pg_temp.refuse('check','{}','42501');
   PERFORM pg_temp.refuse('start','{}','42501');
 END LOOP;
 PERFORM pg_temp.login(1,2);
 PERFORM pg_temp.refuse('deposit',pg_temp.parts(1,2),'42501');
 PERFORM pg_temp.login(1);
 PERFORM pg_temp.refuse('deposit',pg_temp.parts(1,2),'23514');
END $$;
RESET ROLE;

-- Existing earnings are liabilities, not cash deposits at opening.
DO $$
DECLARE job uuid; req uuid:=gen_random_uuid(); data jsonb;
BEGIN
 data:=jsonb_build_object('cash',1000000,'card',200000,'version',public.rabota_payments_v1()->>'version');
 PERFORM pg_temp.login(3);
 INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,travel_amount,service_type,radiators)
 VALUES('QA actions','QA 2',date '2027-04-15'+(SELECT count(*)::int FROM public.rabota_orders),'10:00',
        'В работе',10000,1000,'flush',5) RETURNING id INTO job;
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_order_money_v1(job,(SELECT updated_at FROM public.rabota_orders WHERE id=job),gen_random_uuid(),
   'pay','{"service":1000000,"travel":100000,"total":1100000,"cash":900000,"card":200000,
     "receiver":"company","radiators":5,"loops":null,"discount":0}');
 PERFORM pg_temp.refuse('start',data,'PT409',req);
 data:=data||jsonb_build_object('version',public.rabota_payments_v1()->>'version');
 PERFORM pg_temp.refuse('start',data||'{"card":-1}','23514',req);
 ASSERT pg_temp.action('start',data,req)=req;
 ASSERT pg_temp.action('start',data,req)=req;
 PERFORM pg_temp.refuse('start',data||'{"card":2}','23505',req);
 PERFORM pg_temp.refuse('start',data,'23505');
 PERFORM pg_temp.check_stock(1000000,200000,775000);
 -- Move only the synthetic opening in this rollback-only fixture.
 UPDATE private.rabota_payment_opening SET started_at=started_at-interval '2 days';
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE d uuid; w uuid; t uuid; a uuid; req uuid:=gen_random_uuid(); data jsonb; same_time timestamptz;
BEGIN
 PERFORM pg_temp.refuse('deposit',pg_temp.parts(1,0,3),'23514');
 PERFORM pg_temp.refuse('deposit',pg_temp.parts(1,0,-1),'23514');
 PERFORM pg_temp.refuse('deposit',pg_temp.parts(0,0),'23514');
 PERFORM pg_temp.refuse('deposit',pg_temp.parts(1000000000,1),'23514');
 PERFORM pg_temp.refuse('deposit',pg_temp.parts(1,1)||'{"cash":0.001}','22023');
 PERFORM pg_temp.refuse('deposit',pg_temp.parts(1,1)||'{"cash":"1"}','22023');
 PERFORM pg_temp.refuse('deposit',pg_temp.parts(1,1)||'{"actor":"QA"}','22023');
 PERFORM pg_temp.refuse('deposit',pg_temp.parts(1,1)||'{"cash":null}','22023');
 PERFORM pg_temp.refuse('transfer',pg_temp.parts(1,1),'23514');
 ASSERT public.rabota_payment_action_v1('check',req,'{}')='{"ok":false}';
 d:=pg_temp.action('deposit',pg_temp.parts(301,2),req);
 ASSERT pg_temp.action('deposit',pg_temp.parts(301,2),req)=d;
 ASSERT public.rabota_payment_action_v1('check',req,'{}')=jsonb_build_object('id',d,'ok',true);
 PERFORM pg_temp.refuse('deposit',pg_temp.parts(302,2),'23505',req);
 PERFORM pg_temp.refuse('withdraw',pg_temp.parts(301,2),'23505',req);
 PERFORM pg_temp.login(3);
 PERFORM pg_temp.refuse('check','{}','42501',req);
 PERFORM pg_temp.refuse('withdraw',pg_temp.parts(1,0),'42501');
 PERFORM pg_temp.login(1);
 PERFORM pg_temp.check_stock(1000301,200002,775000);
 -- Even a positive current balance cannot cover a negative earlier day.
 PERFORM pg_temp.refuse('transfer',pg_temp.parts(-1000001,1000001,1),'23514');
 t:=pg_temp.action('transfer',pg_temp.parts(-200,200,1));
 PERFORM pg_temp.check_stock(1000101,200202,775000);
 t:=pg_temp.action('transfer',pg_temp.parts(50,-50,1)||jsonb_build_object('replace_id',t,'reason','QA'));
 PERFORM pg_temp.check_stock(1000351,199952,775000);
 PERFORM pg_temp.action('void',jsonb_build_object('id',t,'reason','QA'));
 PERFORM pg_temp.check_stock(1000301,200002,775000);
 data:=pg_temp.parts(425304,0);
 PERFORM pg_temp.refuse('withdraw',pg_temp.parts(1000302,0),'23514',gen_random_uuid(),'%недостаточно наличных%');
 PERFORM pg_temp.refuse('withdraw',data,'23514',gen_random_uuid(),'На зарплаты не хватит 0,01 ₽');
 PERFORM pg_temp.refuse('withdraw',data||'{"confirm":true,"expected_free":425304}','PT409');
 w:=pg_temp.action('withdraw',data||'{"confirm":true,"expected_free":425303}');
 PERFORM pg_temp.check_stock(574997,200002,775000);
 SELECT (r->>'at_time')::timestamptz INTO STRICT same_time
   FROM jsonb_array_elements(public.rabota_payments_v1()->'rows') r WHERE r->>'id'=w::text;
 w:=pg_temp.action('withdraw',data||jsonb_build_object('replace_id',w,'reason','QA','note','note only'));
 ASSERT (SELECT (r->>'at_time')::timestamptz=same_time
   FROM jsonb_array_elements(public.rabota_payments_v1()->'rows') r WHERE r->>'id'=w::text);
 data:=jsonb_build_object('id',d,'reason','QA');
 PERFORM pg_temp.refuse('void',data,'23514',gen_random_uuid(),'На зарплаты не хватит 3,04 ₽');
 PERFORM pg_temp.refuse('deposit',pg_temp.parts(1,1)||jsonb_build_object('replace_id',d,'reason','QA'),'23514');
 PERFORM pg_temp.action('void',data||'{"confirm":true,"expected_free":-1}');
 PERFORM pg_temp.check_stock(574696,200000,775000);
 PERFORM pg_temp.action('void',jsonb_build_object('id',w,'reason','QA'));
 PERFORM pg_temp.check_stock(1000000,200000,775000);
 -- Stale counts cannot silently replace a later movement.
 data:=pg_temp.parts(999901,200021)||'{"expected_cash":1000000,"expected_card":200000,"note":"QA"}';
 PERFORM pg_temp.refuse('adjust',data||'{"note":""}','23514');
 PERFORM pg_temp.refuse('adjust',data||'{"expected_cash":1000001}','PT409');
 a:=pg_temp.action('adjust',data);
 PERFORM pg_temp.check_stock(999901,200021,775000);
 PERFORM pg_temp.refuse('adjust',data||jsonb_build_object('replace_id',a,'reason','QA'),'22023');
 PERFORM pg_temp.action('void',jsonb_build_object('id',a,'reason','QA'));
 PERFORM pg_temp.check_stock(1000000,200000,775000);
END $$;
RESET ROLE;

DO $$ BEGIN
 ASSERT NOT EXISTS(SELECT FROM public.rabota_finance_operations);
 ASSERT NOT EXISTS(SELECT FROM public.rabota_cashbook_entries);
 ASSERT NOT EXISTS(SELECT FROM private.rabota_payment_commands WHERE actor<>pg_temp.employee(1));
END $$;

SAVEPOINT old_minimum;
DO $$
DECLARE payout uuid; manager uuid:=pg_temp.employee(3); body jsonb;
BEGIN
 -- A prior minimum is eligible for a real earlier payout. Today's
 -- commission may not be used to increase it by even a single kopeck.
 INSERT INTO private.rabota_manager_months(member_id,month,revision,minimum,earned,amount)
 SELECT member_id,date '2023-01-01',revision,200,0,200 FROM private.rabota_manager_rules
   WHERE member_id=manager ORDER BY revision DESC LIMIT 1;
 body:=pg_temp.parts(10001,9999,1)||jsonb_build_object('member_id',manager);
 PERFORM pg_temp.refuse('payout',body||'{"card":10000}','23514',gen_random_uuid(),'Выплата превышает долг%');
 payout:=pg_temp.action('payout',body);
 ASSERT (SELECT (at_time AT TIME ZONE 'Europe/Moscow')::date=
          (clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date-1
         FROM private.rabota_payment_actions WHERE id=payout);
 PERFORM pg_temp.check_stock(989999,190001,775000);
END $$;
ROLLBACK TO SAVEPOINT old_minimum;

DO $$
DECLARE
 req uuid:=gen_random_uuid(); job uuid; num int; cat uuid; expense uuid; replacement uuid; first_leg uuid;
 data jsonb; old_count int;
BEGIN
 SELECT id,order_number INTO STRICT job,num FROM public.rabota_orders WHERE name='QA actions';
 SELECT count(*) INTO old_count FROM private.rabota_business_settings_versions WHERE section='expenses';
 cat:=pg_temp.action('category','{"name":"QA","advertising":true}',req);
 ASSERT pg_temp.action('category','{"name":"QA","advertising":true}',req)=cat;
 ASSERT private.rabota_payment_categories_v1() @> '[{"name":"QA","advertising":true}]';
 PERFORM pg_temp.refuse('category','{"name":"qa"}','23514');
 PERFORM pg_temp.refuse('category','{"name":"[]"}','22023');
 PERFORM pg_temp.refuse('category',jsonb_build_object('id',cat,'name','QA2','expected_name','old'),'PT409');
 PERFORM pg_temp.refuse('expense',pg_temp.parts(1,0)||jsonb_build_object('category_id',cat),'23514');
 data:=pg_temp.parts(14001,25999,1)||jsonb_build_object('category_id',cat,'months',3,
        'source','avito','order_id',job,'note','QA');
 PERFORM pg_temp.refuse('expense',data||'{"source":"arbitrary"}','23514');
 PERFORM pg_temp.refuse('expense',data||'{"months":61}','23514');
 PERFORM pg_temp.refuse('expense',data||'{"months":2.5}','22023');
 PERFORM pg_temp.refuse('expense',data||jsonb_build_object('order_id',gen_random_uuid()),'23514');
 PERFORM pg_temp.refuse('expense',(data-'order_id')||'{"note":"QA · Заказ №5123"}','23514');
 PERFORM pg_temp.refuse('expense',(data-'order_id')||'{"note":"· Заказ №5123"}','23514');
 req:=gen_random_uuid();
 expense:=pg_temp.action('expense',data,req);
 ASSERT pg_temp.action('expense',data,req)=expense;
 PERFORM pg_temp.check_stock(985999,174001,775000);
 ASSERT (SELECT count(*)=1 FROM private.rabota_payment_flows WHERE kind='expense' AND status='active');
 ASSERT (SELECT data_block.data @> jsonb_build_object('order_id',job,'source','avito','months',3,
     'profit_expense',40000,'title','QA','category_id',cat) FROM private.rabota_payment_flows data_block WHERE id=expense);
 ASSERT (SELECT count(*)=2 AND sum(amount)=400 AND bool_and(note='[QA] QA · Заказ №'||num)
       AND bool_and((created_at AT TIME ZONE 'Europe/Moscow')::date=
         (clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date-1)
   FROM public.rabota_finance_operations WHERE kind='expense' AND voided_at IS NULL);
 SELECT finance_ids[1] INTO first_leg FROM private.rabota_payment_actions WHERE id=expense;
 BEGIN
   PERFORM public.rabota_finance_void(first_leg);
   RAISE EXCEPTION 'Voided only one leg from earlier client';
 EXCEPTION WHEN check_violation THEN NULL; END;
 ASSERT pg_temp.action('category',jsonb_build_object('id',cat,'name','QA2','expected_name','QA'))=cat;
 ASSERT private.rabota_payment_categories_v1() @> '[{"name":"QA2","advertising":true}]';
 ASSERT (SELECT title='QA' FROM private.rabota_payment_actions WHERE id=expense);
 ASSERT (SELECT count(*)=old_count+2 FROM private.rabota_business_settings_versions WHERE section='expenses');
 ASSERT (SELECT (settings->'categories')?'QA2' FROM private.rabota_business_settings_versions
         WHERE section='expenses' ORDER BY revision DESC LIMIT 1);
 PERFORM pg_temp.refuse('void',jsonb_build_object('id',expense,'reason','  '),'22023');
 PERFORM pg_temp.refuse('void',jsonb_build_object('id',first_leg,'reason','QA'),'PT409');
 PERFORM pg_temp.refuse('deposit',pg_temp.parts(1,0)||jsonb_build_object('replace_id',expense,'reason','QA'),'PT409');
 data:=data||jsonb_build_object('replace_id',expense,'reason','QA update');
 -- Failing after retiring a mixed operation restores both legs.
 PERFORM pg_temp.refuse('expense',data||'{"cash":1100000}','23514');
 PERFORM pg_temp.check_stock(985999,174001,775000);
 ASSERT (SELECT count(*)=2 FROM public.rabota_finance_operations WHERE kind='expense' AND voided_at IS NULL);
 req:=gen_random_uuid();
 replacement:=pg_temp.action('expense',data||'{"cash":0,"card":501}',req);
 PERFORM pg_temp.check_stock(1000000,199499,775000);
 ASSERT (SELECT (previous->>'id')::uuid=expense AND previous#>>'{input,source}'='avito'
    FROM private.rabota_payment_commands WHERE request_id=req);
 ASSERT (SELECT replaces=expense AND title='QA2' FROM private.rabota_payment_actions WHERE id=replacement);
 ASSERT (SELECT void_reason='QA update' AND voided_by=pg_temp.employee(1) AND void_request=req
    FROM private.rabota_payment_actions WHERE id=expense);
 ASSERT (SELECT sum(amount)=5.01 FROM public.rabota_finance_operations WHERE kind='expense' AND voided_at IS NULL);
 PERFORM pg_temp.refuse('expense',data,'PT409');
 PERFORM pg_temp.action('void',jsonb_build_object('id',replacement,'reason','QA'));
 PERFORM pg_temp.refuse('void',jsonb_build_object('id',replacement,'reason','QA'),'PT409');
 PERFORM pg_temp.check_stock(1000000,200000,775000);
 ASSERT NOT EXISTS(SELECT FROM public.rabota_finance_operations WHERE kind='expense' AND voided_at IS NULL);
END $$;

DO $$
DECLARE req uuid:=gen_random_uuid(); payout uuid; row_id uuid; data jsonb; master uuid:=pg_temp.employee(2);
 manager uuid:=pg_temp.employee(3); leg uuid; job uuid;
BEGIN
 data:=pg_temp.parts(5001,19999)||jsonb_build_object('member_id',manager);
 PERFORM pg_temp.refuse('payout',data||pg_temp.parts(1,0,1),'23514',gen_random_uuid(),'Выплата превышает долг%');
 PERFORM pg_temp.refuse('payout',data||jsonb_build_object('member_id',pg_temp.employee(1)),'23514');
 PERFORM pg_temp.refuse('payout',data||jsonb_build_object('member_id',pg_temp.employee(4)),'23514');
 PERFORM pg_temp.refuse('payout',data||'{"cash":5002}','23514');
 payout:=pg_temp.action('payout',data,req);
 ASSERT pg_temp.action('payout',data,req)=payout;
 PERFORM pg_temp.check_stock(994999,180001,750000);
 ASSERT (SELECT count(*)=1 FROM private.rabota_payment_flows WHERE kind='payout' AND status='active');
 ASSERT (SELECT paid=250 AND earned=250 FROM private.rabota_manager_totals(manager));
 ASSERT (SELECT count(*)=2 AND sum(amount)=250 FROM public.rabota_finance_operations
         WHERE kind='manager_payout' AND voided_at IS NULL);
 BEGIN
   UPDATE public.rabota_finance_operations SET voided_at=clock_timestamp(),voided_by=auth.uid() WHERE kind='manager_payout';
   RAISE EXCEPTION 'Direct payroll edit';
 EXCEPTION WHEN check_violation THEN NULL; END;
 data:=data||jsonb_build_object('replace_id',payout,'reason','QA');
 PERFORM pg_temp.refuse('payout',data||'{"cash":5002}','23514');
 PERFORM pg_temp.check_stock(994999,180001,750000);
 row_id:=pg_temp.action('payout',data||'{"cash":5000,"card":0}');
 PERFORM pg_temp.check_stock(995000,200000,770000);
 ASSERT (SELECT paid=50 AND earned=250 FROM private.rabota_manager_totals(manager));
 PERFORM pg_temp.action('void',jsonb_build_object('id',row_id,'reason','QA'));
 PERFORM pg_temp.check_stock(1000000,200000,775000);
 ASSERT (SELECT paid=0 AND earned=250 FROM private.rabota_manager_totals(manager));
 -- Earlier payments through legacy payroll retain their original protection.
 leg:=(public.rabota_manager_payroll_payout_v1(manager,100,'cash','QA',gen_random_uuid())->>'id')::uuid;
 PERFORM pg_temp.refuse('void',jsonb_build_object('id',leg,'reason','QA'),'PT409');
 BEGIN
   UPDATE public.rabota_finance_operations SET voided_at=clock_timestamp(),voided_by=auth.uid() WHERE id=leg;
   RAISE EXCEPTION 'Legacy salary edit';
 EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM pg_temp.check_stock(990000,200000,765000);
 -- Master wages pass through v3, including travel. A later refund seals
 -- the allocation and prevents editing the salary out from under it.
 data:=pg_temp.parts(700000,50000)||jsonb_build_object('member_id',master);
 PERFORM pg_temp.refuse('payout',data||pg_temp.parts(1,0,1),'23514',gen_random_uuid(),'Выплата превышает долг%');
 payout:=pg_temp.action('payout',data);
 PERFORM pg_temp.check_stock(290000,150000,15000);
 PERFORM pg_temp.action('void',jsonb_build_object('id',payout,'reason','QA'));
 PERFORM pg_temp.check_stock(990000,200000,765000);
 PERFORM pg_temp.action('deposit',pg_temp.parts(700000,50000));
 payout:=pg_temp.action('payout',data);
 SELECT id INTO STRICT job FROM public.rabota_orders WHERE name='QA actions';
 PERFORM public.rabota_order_money_v1(job,(SELECT updated_at FROM public.rabota_orders WHERE id=job),gen_random_uuid(),
   'refund','{"reason":"QA","total":1100000,"manager":"keep","payer":"company","allocation":"original","travel_taken":false}');
 PERFORM pg_temp.refuse('void',jsonb_build_object('id',payout,'reason','QA'),'23514');
 ASSERT (SELECT voided_at IS NULL FROM private.rabota_payment_actions WHERE id=payout);
 SET CONSTRAINTS ALL IMMEDIATE;
 SET CONSTRAINTS ALL DEFERRED;
END $$;

DO $$
DECLARE job uuid; helper uuid:=pg_temp.employee(5); payout uuid; req uuid:=gen_random_uuid(); body jsonb;
BEGIN
 PERFORM pg_temp.login(1);
 INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,travel_amount,service_type,radiators)
 VALUES('QA actions helper','QA 2',date '2027-05-15'+(SELECT count(*)::int FROM public.rabota_orders),'10:00',
        'В работе',10000,0,'flush',5) RETURNING id INTO job;
 PERFORM public.rabota_helper_assign_v1(job,0,'assign',helper);
 PERFORM pg_temp.login(5);
 PERFORM public.rabota_helper_report_v1(job);
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_helper_assign_v1(job,2,'confirm');
 PERFORM public.rabota_order_money_v1(job,(SELECT updated_at FROM public.rabota_orders WHERE id=job),gen_random_uuid(),
   'pay','{"service":1000000,"travel":0,"total":1000000,"cash":800000,"card":200000,
     "receiver":"company","radiators":5,"loops":null,"discount":0}');
 ASSERT (SELECT due=150000 FROM private.rabota_payment_staff_totals() WHERE id=helper);
 body:=pg_temp.parts(125001,24999)||jsonb_build_object('member_id',helper);
 PERFORM pg_temp.refuse('payout',body||pg_temp.parts(1,0,1),'23514',gen_random_uuid(),'Выплата превышает долг%');
 payout:=pg_temp.action('payout',body,req);
 ASSERT pg_temp.action('payout',body,req)=payout;
 ASSERT (SELECT count(*)=1 FROM private.rabota_helper_notices WHERE helper_id=helper AND kind='payout');
 ASSERT (SELECT due=0 FROM private.rabota_payment_staff_totals() WHERE id=helper);
 PERFORM pg_temp.action('void',jsonb_build_object('id',payout,'reason','QA'));
 ASSERT (SELECT due=150000 FROM private.rabota_payment_staff_totals() WHERE id=helper);
 SET CONSTRAINTS ALL IMMEDIATE;
END $$;
ROLLBACK;
