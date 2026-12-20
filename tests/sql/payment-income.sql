-- Disposable empty-money fixture after access-seed, wallet-settings and
-- migrations through 20261220220040. All data and actions roll back.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6 OR
    (SELECT count(*) FROM public.rabota_members WHERE full_name LIKE 'QA _')<>6 OR
    EXISTS(SELECT FROM public.rabota_orders WHERE paid OR assigned_user_id::text NOT LIKE '00000000-0000-4000-8000-00000000000_') OR
    EXISTS(SELECT FROM private.rabota_prospects) OR
    EXISTS(SELECT FROM private.rabota_payment_sources) OR
    EXISTS(SELECT FROM private.rabota_payment_opening) OR
    EXISTS(SELECT FROM vault.decrypted_secrets) THEN
   RAISE EXCEPTION 'Isolated synthetic fixture required';
 END IF;
 ASSERT NOT has_function_privilege('anon','public.rabota_payment_income_v1()','execute');
 ASSERT NOT has_function_privilege('anon','private.rabota_payment_income_v1()','execute');
 ASSERT NOT has_table_privilege('authenticated','private.rabota_payment_order_margins','select');
END $$;

CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int,session int DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),
   'session_id',pg_temp.employee(coalesce(session,n)))::text,true);
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE n int;
BEGIN
 FOR n IN 1..6 LOOP
   PERFORM pg_temp.login(n,CASE WHEN n=1 THEN 2 ELSE n END);
   BEGIN
     PERFORM public.rabota_payment_income_v1();
     RAISE EXCEPTION 'Exposed owner income';
   EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 END LOOP;
 PERFORM pg_temp.login(1);
 ASSERT public.rabota_payment_income_v1()->>'role'='owner';
END $$;
RESET ROLE;

CREATE FUNCTION pg_temp.job() RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE job_id uuid;
BEGIN
 INSERT INTO public.rabota_orders(name,phone,client_source,master,appointment_date,appointment_time,
     status,price,travel_amount,service_type,radiators)
 VALUES('QA','78000000001','vk','QA 2',date '2027-01-01'+(SELECT count(*)::int FROM public.rabota_orders),
     '11:00','В работе',10000,0,'flush',5)
 RETURNING id INTO job_id;
 RETURN job_id;
END $$;
CREATE FUNCTION pg_temp.submit(id uuid,action text,body jsonb) RETURNS jsonb LANGUAGE sql AS $$
 SELECT public.rabota_order_money_v1($1,(SELECT updated_at FROM public.rabota_orders WHERE rabota_orders.id=$1),
    gen_random_uuid(),$2,$3)
$$;

DO $$
DECLARE p_id uuid; i_id uuid; job uuid; job2 uuid; payload jsonb; row_data jsonb;
BEGIN
 PERFORM pg_temp.login(1);
 INSERT INTO private.rabota_prospects(name,phone,created_by) VALUES ('QA','78000000001',auth.uid()) RETURNING id INTO p_id;
 INSERT INTO private.rabota_prospect_inquiries(prospect_id,created_by,created_at,source,mode,next_date)
   VALUES(p_id,auth.uid(),now()-interval '10 days','avito','call',CURRENT_DATE+2) RETURNING id INTO i_id;
 job:=pg_temp.job();
 job2:=pg_temp.job();
 PERFORM pg_temp.submit(job,'pay','{"service":1000000,"travel":0,"total":1000000,"cash":400000,"card":600000,
      "receiver":"master","radiators":5,"loops":null,"discount":0}');
 PERFORM public.rabota_record_expense_v1(345.64,'[Материалы] QA',gen_random_uuid());
 payload:=public.rabota_payment_income_v1();
 ASSERT payload::text NOT LIKE '%78000000001%';
 ASSERT (SELECT count(*) FROM jsonb_array_elements(payload->'clients') c
    WHERE c->>'id'=i_id::text AND c->>'source'='avito')=1;
 ASSERT (SELECT count(*) FROM jsonb_array_elements(payload->'orders') o
    WHERE o->>'client'=i_id::text AND (o->>'id')::uuid IN (job,job2))=2;
 SELECT o INTO row_data FROM jsonb_array_elements(payload->'orders') o WHERE o->>'id'=job::text;
 ASSERT (row_data->>'paid_at')::timestamptz=(SELECT paid_at FROM public.rabota_orders WHERE id=job);
 ASSERT row_data->'revenue'='1000000' AND row_data->'profit'='350000' AND row_data->'verified'='true';
 ASSERT jsonb_array_length(payload->'expenses')=1;
 ASSERT payload#>>'{expenses,0,category}'='Материалы' AND payload#>>'{expenses,0,amount}'='34564';

 PERFORM pg_temp.submit(job,'correct','{"service":1200000,"travel":0,"total":1200000,"cash":400000,"card":800000,
      "receiver":"master","radiators":5,"loops":null,"discount":0,"reason":"QA"}');
 SELECT o INTO row_data FROM jsonb_array_elements(public.rabota_payment_income_v1()->'orders') o WHERE o->>'id'=job::text;
 ASSERT row_data->'revenue'='1200000' AND row_data->'profit'='450000';
 PERFORM pg_temp.submit(job,'refund','{"reason":"QA","total":1200000,"manager":"cancel","payer":"master","allocation":"original"}');
 SELECT o INTO row_data FROM jsonb_array_elements(public.rabota_payment_income_v1()->'orders') o WHERE o->>'id'=job::text;
 ASSERT row_data->'profit'='0' AND row_data->'original_profit'='450000';
 ASSERT row_data->'refunded_at' IS NOT NULL AND row_data->>'cancelled_at'=row_data->>'refunded_at';
 SET CONSTRAINTS ALL IMMEDIATE;
END $$;
DO $$
DECLARE category uuid; request uuid:=gen_random_uuid(); data jsonb; expense uuid; payload jsonb;
BEGIN
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_payment_action_v1('start',gen_random_uuid(),
    jsonb_build_object('cash',1000000,'card',1000000,'version',public.rabota_payments_v1()->>'version'));
 SELECT id INTO STRICT category FROM private.rabota_payment_categories WHERE advertising AND ordinal>0 LIMIT 1;
 data:=jsonb_build_object('cash',15555,'card',14446,'date',(now() AT TIME ZONE 'Europe/Moscow')::date);
 data:=data||jsonb_build_object('source','avito','months',3,'category_id',category);
 expense:=(public.rabota_payment_action_v1('expense',request,data)->>'id')::uuid;
 ASSERT (public.rabota_payment_action_v1('expense',request,data)->>'id')::uuid=expense;
 PERFORM public.rabota_payment_action_v1('withdraw',gen_random_uuid(),
    jsonb_build_object('cash',234567,'card',0,'date',(now() AT TIME ZONE 'Europe/Moscow')::date));
 payload:=public.rabota_payment_income_v1();
 ASSERT jsonb_array_length(payload->'expenses')=3;
 ASSERT (SELECT count(*) FROM jsonb_array_elements(payload->'expenses') e WHERE
   e @> '{"kind":"expense","amount":30001,"months":3,"source":"avito"}')=1;
 ASSERT (SELECT count(*) FROM jsonb_array_elements(payload->'expenses') e WHERE
   e @> '{"kind":"withdraw","amount":234567}')=1;
 PERFORM public.rabota_payment_action_v1('void',gen_random_uuid(),jsonb_build_object('id',expense,'reason','QA'));
 payload:=public.rabota_payment_income_v1();
 ASSERT jsonb_array_length(payload->'expenses')=2;
 ASSERT NOT EXISTS(SELECT FROM jsonb_array_elements(payload->'expenses') e WHERE e->>'source'='avito');
END $$;
ROLLBACK;
