-- Disposable CRM schema only, after access-seed, wallet-settings and the Raul migrations.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6 OR NOT EXISTS(
   SELECT FROM public.rabota_members WHERE user_id='00000000-0000-4000-8000-000000000002' AND master_name='QA 2')
   OR EXISTS(SELECT FROM public.rabota_orders) THEN RAISE EXCEPTION 'Isolated fixture required'; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS vault;
CREATE TABLE IF NOT EXISTS vault.decrypted_secrets(name text,decrypted_secret text,created_at timestamptz);
DO $$ BEGIN IF EXISTS(SELECT FROM vault.decrypted_secrets) THEN RAISE EXCEPTION 'Unexpected webhook settings'; END IF; END $$;
CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),'session_id',pg_temp.employee(n))::text,true);
END $$;
CREATE FUNCTION pg_temp.denied(q text,expected text DEFAULT '42501') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 EXECUTE q;
 RAISE EXCEPTION 'Missing access check' USING ERRCODE='PT500';
EXCEPTION WHEN OTHERS THEN IF SQLSTATE<>expected THEN RAISE; END IF;
END $$;
CREATE FUNCTION pg_temp.permissions(requested jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_set_access_v1(pg_temp.employee(2),
    (public.rabota_access_v1(pg_temp.employee(2))->>'revision')::int,requested,gen_random_uuid());
 PERFORM pg_temp.login(2);
END $$;
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  other uuid;
  job uuid;
  cancel_job uuid;
  old_visit uuid;
  old_request uuid:=gen_random_uuid();
  visit date:=(clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date + 14;
  booking uuid:=gen_random_uuid();
  request uuid:=gen_random_uuid();
  snapshot timestamptz;
  latest timestamptz;
  result jsonb;
  history jsonb;
  payload jsonb:='{"service":1000000,"travel":0,"total":1000000,"cash":1000000,"card":0,
                  "receiver":"master","radiators":5,"loops":null,"discount":0}';
  rights jsonb:='{"orders.create":true,"orders.edit":true,"orders.assign":false,"orders.cancel":true,
     "orders.reschedule":true,"orders.confirm_helper":false,"orders.helper":false,"orders.report_helper":false,
     "orders.scope":"assigned","wallet.enabled":true,"wallet.correct":true,"salary.enabled":false,"payments.enabled":false}';
BEGIN
  PERFORM pg_temp.login(1);
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,price)
    VALUES ('QA other','QA 6',visit,'12:00',10000) RETURNING id INTO other;
  INSERT INTO public.rabota_orders(name,phone,master,appointment_date,appointment_time,radiators,price,travel_amount,details)
    VALUES ('QA cancel','11','QA 2',visit+1,'13:00',5,10000,500,'') RETURNING id INTO cancel_job;
  INSERT INTO public.rabota_orders(name,phone,master,appointment_date,appointment_time,radiators,price,status)
    VALUES ('QA late','55','QA 2','2026-12-19','13:00',5,10000,'Выполнен') RETURNING id INTO old_visit;
  PERFORM pg_temp.permissions(rights);
  ASSERT NOT EXISTS(SELECT FROM public.rabota_orders WHERE id=other);
  PERFORM pg_temp.denied(format('SELECT public.rabota_cancel_own_order_v1(%L,now(),''QA'',null,gen_random_uuid())',other));
  PERFORM pg_temp.denied(format('INSERT INTO public.rabota_orders(name,phone,master,appointment_date,appointment_time) VALUES (''QA'',''11'',''QA 6'',%L,''11:00'')',visit));
  INSERT INTO public.rabota_orders(name,phone,master,appointment_date,appointment_time,radiators,price)
    VALUES ('QA own','22','QA 2',visit,'11:00',5,10000) RETURNING id,updated_at INTO job,snapshot;
  ASSERT (SELECT assigned_user_id=auth.uid() AND created_by=auth.uid() FROM public.rabota_orders WHERE id=job);
  PERFORM pg_temp.denied(format('INSERT INTO public.rabota_orders(name,phone,master,appointment_date,appointment_time,radiators) VALUES (''QA'',''11'',''QA 2'',%L,''11:50'',2)',visit),'23P01');
  PERFORM pg_temp.denied(format('UPDATE public.rabota_orders SET price=1 WHERE id=%L',job));
  PERFORM pg_temp.denied(format('UPDATE public.rabota_orders SET travel_amount=500 WHERE id=%L',job));
  PERFORM pg_temp.denied(format('UPDATE public.rabota_orders SET master=''QA 6'' WHERE id=%L',job));
  PERFORM pg_temp.denied(format('UPDATE public.rabota_orders SET client_source=''direct'' WHERE id=%L',job));
  PERFORM pg_temp.denied(format('UPDATE public.rabota_orders SET status=''Отменён'' WHERE id=%L',job));
  PERFORM pg_temp.denied(format('UPDATE public.rabota_orders SET status=''В работе'' WHERE id=%L',job));
  PERFORM pg_temp.denied(format('UPDATE public.rabota_orders SET appointment_date=%L WHERE id=%L',visit+2,job));
  PERFORM pg_temp.denied(format('UPDATE public.rabota_orders SET details=''overwritten'' WHERE id=%L',cancel_job));
  PERFORM pg_temp.denied(format('SELECT public.rabota_helper_order_v1(%L)',job));
  PERFORM pg_temp.denied(format('SELECT public.rabota_helper_assign_v1(%L,0,''assign'',pg_temp.employee(5))',job));
  PERFORM pg_temp.denied(format('SELECT public.rabota_helper_assign_v1(%L,0,''confirm'',null)',job));
  PERFORM pg_temp.denied('SELECT * FROM private.rabota_raul_order_actions');
  PERFORM pg_temp.denied(format('SELECT public.rabota_raul_order_actions_v1(%L)',job));

  result:=public.rabota_reschedule_order(job,booking,snapshot,visit+1,'12:00');
  ASSERT result->>'state'='occupied',result::text;
  result:=public.rabota_reschedule_order(job,booking,snapshot,visit+2,'14:00');
  ASSERT result->>'state'='saved',result::text;
  ASSERT public.rabota_reschedule_order(job,booking,snapshot,visit+2,'14:00')->'replayed'='true';
  ASSERT public.rabota_reschedule_order(job,gen_random_uuid(),snapshot,visit+3,'14:00')->>'state'='stale';
  ASSERT jsonb_array_length(public.rabota_order_reschedule_history(job))=1;
  ASSERT public.rabota_order_reschedule_history(job)#>>'{0,actor_name}'='QA 2';

  SELECT updated_at INTO snapshot FROM public.rabota_orders WHERE id=cancel_job;
  result:=public.rabota_edit_own_order_v1(cancel_job,snapshot,gen_random_uuid(),
     'QA edited','33','QA, 10.01, 20.02','visit');
  latest:=(result->>'version')::timestamptz;
  ASSERT latest>snapshot;
  PERFORM pg_temp.denied(format('SELECT public.rabota_edit_own_order_v1(%L,%L,gen_random_uuid(),''stale'',''33'','''','''')',cancel_job,snapshot),'40001');
  PERFORM pg_temp.denied(format('SELECT public.rabota_cancel_own_order_v1(%L,%L,''QA'',false,%L)',cancel_job,snapshot,request),'40001');
  PERFORM pg_temp.denied(format('SELECT public.rabota_cancel_own_order_v1(%L,%L,''   '',false,%L)',cancel_job,latest,request),'23514');
  PERFORM pg_temp.denied(format('SELECT public.rabota_cancel_own_order_v1(%L,%L,''QA'',null,%L)',cancel_job,latest,request),'23514');
  result:=public.rabota_cancel_own_order_v1(cancel_job,latest,'QA cancellation',false,request);
  ASSERT result->'ok'='true';
  ASSERT result=public.rabota_cancel_own_order_v1(cancel_job,latest,'QA cancellation',false,request);
  ASSERT (SELECT status='Отменён' AND travel_taken=false FROM public.rabota_orders WHERE id=cancel_job);
  PERFORM pg_temp.denied(format('SELECT public.rabota_cancel_own_order_v1(%L,%L,''QA cancellation'',true,%L)',cancel_job,latest,request),'23505');
  PERFORM pg_temp.denied(format('SELECT public.rabota_cancel_own_order_v1(%L,%L,''Other'',false,%L)',cancel_job,latest,request),'23505');
  PERFORM pg_temp.denied(format('UPDATE public.rabota_orders SET status=''Записан'',travel_taken=null WHERE id=%L',cancel_job));

  PERFORM pg_temp.login(1);
  history:=public.rabota_raul_order_actions_v1(cancel_job);
  ASSERT jsonb_array_length(history)=2;
  ASSERT history#>>'{0,action}'='cancel' AND history#>>'{0,reason}'='QA cancellation';
  ASSERT history#>>'{1,before,name}'='QA cancel' AND history#>>'{1,after,name}'='QA edited'
    AND history#>>'{1,after,phone}'='33' AND history#>>'{1,after,comment}'='visit'
    AND history#>>'{1,after,address}'='QA, 10.01, 20.02';
  ASSERT history#>>'{1,actor_name}'='QA 2';

  -- Last week's unpaid job is cancelled today. The archived appointment
  -- date must not cause an otherwise valid retry to be lost.
  PERFORM pg_temp.login(2);
  SELECT updated_at INTO STRICT latest FROM public.rabota_orders WHERE id=old_visit;
  result:=public.rabota_cancel_own_order_v1(old_visit,latest,'QA old visit',null,old_request);
  ASSERT result=public.rabota_cancel_own_order_v1(old_visit,latest,'QA old visit',null,old_request);

  PERFORM pg_temp.permissions(rights||'{"orders.edit":false,"orders.reschedule":false,"orders.cancel":false}');
  PERFORM pg_temp.denied(format('UPDATE public.rabota_orders SET phone=''44'' WHERE id=%L',job));
  PERFORM pg_temp.denied(format('SELECT public.rabota_reschedule_order(%L,gen_random_uuid(),now(),%L,''14:00'')',job,visit+3));
  PERFORM pg_temp.denied(format('SELECT public.rabota_cancel_own_order_v1(%L,%L,''QA cancellation'',false,%L)',cancel_job,latest,request));
  PERFORM pg_temp.permissions(rights);
  ASSERT public.rabota_master_action(job,'accept')='В работе';
  SELECT updated_at INTO latest FROM public.rabota_orders WHERE id=job;
  result:=public.rabota_order_money_v1(job,latest,gen_random_uuid(),'pay',payload);
  ASSERT (result->>'amount')::numeric=10000;
  PERFORM pg_temp.denied(format('UPDATE public.rabota_orders SET name=''tampered'' WHERE id=%L',job));
  SELECT updated_at INTO latest FROM public.rabota_orders WHERE id=job;
  PERFORM pg_temp.denied(format('SELECT public.rabota_cancel_own_order_v1(%L,%L,''QA'',null,gen_random_uuid())',job,latest),'23514');
  PERFORM pg_temp.denied(format('SELECT public.rabota_edit_own_order_v1(%L,%L,gen_random_uuid(),''tampered'',''77'','''','''')',job,latest),'23514');
  result:=public.rabota_order_money_v1(job,latest,gen_random_uuid(),'correct',
    payload||'{"reason":"QA correction","service":1100000,"total":1100000,"cash":1100000}');
  ASSERT (result->>'amount')::numeric=11000;
  ASSERT (SELECT name='QA own' AND paid AND price=11000 FROM public.rabota_orders WHERE id=job);
END $$;
RESET ROLE;
DO $$ BEGIN
  ASSERT (SELECT sum(delta)=0 FROM private.rabota_payroll_travel_events);
  ASSERT (SELECT count(*)=3 FROM private.rabota_raul_order_actions);
  ASSERT (SELECT count(*)=1 FROM private.rabota_order_reschedule_events);
END $$;
ROLLBACK;
