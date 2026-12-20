-- Only in a synthetic CRM replica with the full holder profile.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6 OR
    (SELECT count(*) FROM public.rabota_members WHERE full_name LIKE 'QA _')<>6 OR
    EXISTS(SELECT FROM public.rabota_orders) OR EXISTS(SELECT FROM public.rabota_push_subscriptions) OR
    EXISTS(SELECT FROM private.rabota_prospect_devices) THEN RAISE EXCEPTION 'Isolated fixture required'; END IF;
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

DO $$
DECLARE
  job uuid;
  scheduled timestamp:=date_trunc('minute',statement_timestamp() AT TIME ZONE 'Europe/Moscow')+interval '30 minutes';
  envelope jsonb;
  task uuid;
  req uuid:=gen_random_uuid();
  action uuid:=gen_random_uuid();
  rev timestamptz;
  destination date:=scheduled::date+14;
  device text:='https://web.push.apple.com/synthetic';
BEGIN
  ASSERT NOT has_function_privilege('anon','public.rabota_raul_inbox_v1()','execute');
  ASSERT NOT has_function_privilege('anon','public.rabota_raul_inbox_read_v1(uuid)','execute');
  ASSERT NOT has_function_privilege('authenticated','private.rabota_raul_departure_tick()','execute');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_raul_coordinator','select');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_wallet_notices','update');
  ASSERT (SELECT member_id=pg_temp.employee(3) FROM private.rabota_raul_coordinator);
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_set_access_v1(pg_temp.employee(3),
    (public.rabota_access_v1(pg_temp.employee(3))->>'revision')::int,
    '{"orders.enabled":true,"orders.full":true,"settings.notifications":false}',gen_random_uuid());
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,radiators,price)
    VALUES ('QA assigned','QA 2',scheduled::date,scheduled::time,5,10000) RETURNING id INTO job;
  ASSERT (SELECT count(*)=1 FROM public.rabota_order_notifications WHERE order_id=job);
  ASSERT NOT EXISTS(SELECT FROM private.rabota_wallet_notices WHERE source_id=job);
  UPDATE public.rabota_orders SET phone='11' WHERE id=job RETURNING updated_at INTO rev;
  PERFORM pg_temp.login(2);
  ASSERT (public.rabota_access_v1()->'rights'->'reminders.enabled')='false';
  PERFORM private.rabota_raul_departure_tick();
  PERFORM private.rabota_raul_departure_tick();
  envelope:=public.rabota_raul_inbox_v1()->'notices';
  ASSERT jsonb_array_length(envelope)=2 AND envelope#>>'{0,event}'='departure'
    AND envelope#>>'{1,event}'='change' AND envelope#>>'{1,order_id}'=job::text,envelope::text;
  ASSERT NOT (envelope->0) ?| ARRAY['amount','name','phone','price','detail','profit'];
  task:=(envelope#>>'{0,id}')::uuid;
  ASSERT public.rabota_wallet_push_jobs_v1(1,task)='[]' AND public.rabota_raul_inbox_v1()->'notices'=envelope;
  PERFORM public.rabota_register_push_subscription(jsonb_build_object('endpoint',device,'keys',jsonb_build_object('auth','qa','p256dh','qa')));
  task:=(envelope#>>'{1,id}')::uuid;
  envelope:=public.rabota_wallet_push_jobs_v1(1,task);
  ASSERT envelope#>>'{0,work}'='change' AND envelope#>>'{0,subscriptions,0,endpoint}'=device,envelope::text;
  ASSERT NOT (envelope->0) ?| ARRAY['reason','source_id','order_id','amount','detail'];
  ASSERT public.rabota_wallet_push_jobs_v1(1,task)='[]';
  PERFORM public.rabota_wallet_push_done_v1(task,true);
  ASSERT public.rabota_reschedule_order(job,req,rev,destination,'14:00')->>'state'='saved';
  ASSERT public.rabota_reschedule_order(job,req,rev,destination,'14:00')->'replayed'='true';
  ASSERT jsonb_array_length(public.rabota_raul_inbox_v1()->'notices')=1,'Old departure must disappear';
  SELECT updated_at INTO rev FROM public.rabota_orders WHERE id=job;
  PERFORM public.rabota_cancel_own_order_v1(job,rev,'QA отмена',NULL,action);
  PERFORM public.rabota_cancel_own_order_v1(job,rev,'QA отмена',NULL,action);
  ASSERT (SELECT count(*)=4 FROM private.rabota_wallet_notices WHERE source_id=job AND detail->>'event' IN ('move','cancel'));
  PERFORM pg_temp.login(1);
  ASSERT public.rabota_wallet_v1()->'notices'='[]','Work events leaked to wallet';
  ASSERT jsonb_array_length(public.rabota_raul_inbox_v1()->'notices')=2;
  PERFORM pg_temp.login(3);
  envelope:=public.rabota_raul_inbox_v1()->'notices';
  ASSERT jsonb_array_length(envelope)=2 AND envelope#>>'{0,event}'='cancel'
    AND envelope#>>'{0,reason}'='QA отмена' AND envelope#>>'{1,event}'='move',envelope::text;
  task:=(envelope#>>'{0,id}')::uuid;
  ASSERT public.rabota_wallet_push_jobs_v1(1,task)='[]','No phone consent';
  FOR n IN 4..6 LOOP
    PERFORM pg_temp.login(n);
    ASSERT public.rabota_raul_inbox_read_v1(task)->'notices'='[]';
  END LOOP;
  PERFORM pg_temp.login(3);
  ASSERT public.rabota_raul_inbox_v1()->'notices'=envelope,'Foreign acknowledgement accepted';
  ASSERT jsonb_array_length(public.rabota_raul_inbox_read_v1(task)->'notices')=1;
  ASSERT jsonb_array_length(public.rabota_raul_inbox_read_v1(task)->'notices')=1;
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_set_access_v1(pg_temp.employee(3),(public.rabota_access_v1(pg_temp.employee(3))->>'revision')::int,
    '{"orders.scope":"own"}',gen_random_uuid());
  PERFORM pg_temp.login(3);
  ASSERT public.rabota_raul_inbox_v1()->'notices'='[]','Inactive scope still exposes notices';
  -- Even completed orders may still be awaiting payment and cancellable.
  PERFORM pg_temp.login(1);
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,radiators,price,status)
    VALUES ('QA completed','QA 2',destination+1,'13:00',5,10000,'Выполнен') RETURNING id INTO job;
  UPDATE public.rabota_orders SET phone='QA corrected' WHERE id=job RETURNING updated_at INTO rev;
  PERFORM pg_temp.login(2);
  ASSERT public.rabota_raul_inbox_v1()#>>'{notices,0,event}'='change';
  ASSERT public.rabota_raul_inbox_v1()#>>'{notices,0,order_id}'=job::text;
  PERFORM public.rabota_cancel_own_order_v1(job,rev,'QA late cancellation',NULL,gen_random_uuid());
  PERFORM pg_temp.login(1);
  ASSERT public.rabota_raul_inbox_v1()#>>'{notices,0,reason}'='QA late cancellation';

END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE
  job uuid;
  rev timestamptz;
  payload jsonb:='{"service":1000000,"travel":0,"total":1000000,"cash":1000000,"card":0,
                  "receiver":"master","radiators":5,"loops":null,"discount":0}';
  reply jsonb;
  req uuid:=gen_random_uuid();
BEGIN
  PERFORM pg_temp.login(1);
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,radiators,status,price)
    VALUES ('QA correction','QA 2',date '2027-01-03','12:00',5,'В работе',10000) RETURNING id,updated_at INTO job,rev;
  PERFORM pg_temp.login(2);
  PERFORM public.rabota_order_money_v1(job,rev,gen_random_uuid(),'pay',payload);
  SELECT updated_at INTO rev FROM public.rabota_orders WHERE id=job;
  PERFORM pg_temp.login(1);
  payload:=payload||'{"reason":"QA change","cash":500000,"card":500000}';
  PERFORM public.rabota_order_money_v1(job,rev,req,'correct',payload);
  PERFORM public.rabota_order_money_v1(job,rev,req,'correct',payload);
  PERFORM pg_temp.login(2);
  reply:=public.rabota_raul_inbox_v1()->'notices';
  ASSERT reply#>>'{0,event}'='correction' AND reply#>>'{0,order_id}'=job::text,reply::text;
  ASSERT (SELECT count(*)=1 FROM jsonb_array_elements(reply) i WHERE i->>'event'='correction');
  reply:=public.rabota_wallet_act_v1('send',jsonb_build_object('amount',350000,'revision',public.rabota_wallet_v1()->'revision'),gen_random_uuid());
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_wallet_act_v1('reject',reply||'{"amount":350000,"reason":"QA отказ"}',gen_random_uuid());
  PERFORM pg_temp.login(2);
  reply:=public.rabota_raul_inbox_v1()->'notices';
  ASSERT reply#>>'{0,event}'='transfer' AND reply#>>'{0,status}'='rejected',reply::text;
  reply:=public.rabota_wallet_act_v1('send',jsonb_build_object('amount',350000,'revision',public.rabota_wallet_v1()->'revision'),gen_random_uuid());
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_wallet_act_v1('receive',reply||'{"amount":350000,"cash":0}',gen_random_uuid());
  PERFORM pg_temp.login(2);
  ASSERT public.rabota_raul_inbox_v1()#>>'{notices,0,status}'='confirmed';
  reply:=public.rabota_wallet_act_v1('expense','{"amount":10000,"purpose":"QA"}',gen_random_uuid());
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_wallet_act_v1('expense_reject',reply||'{"amount":10000,"reason":"QA","revision":1}',gen_random_uuid());
  PERFORM pg_temp.login(2);
  ASSERT public.rabota_raul_inbox_v1()#>>'{notices,0,event}'='expense';
  ASSERT public.rabota_raul_inbox_v1()#>>'{notices,0,status}'='rejected';
  reply:=public.rabota_wallet_act_v1('expense','{"amount":10000,"purpose":"QA"}',gen_random_uuid());
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_wallet_act_v1('approve',reply||'{"amount":10000,"allocation":"half","revision":1}',gen_random_uuid());
  PERFORM pg_temp.login(2);
  ASSERT public.rabota_raul_inbox_v1()#>>'{notices,0,status}'='confirmed';
  PERFORM pg_temp.login(1);
  reply:=public.rabota_wallet_act_v1('reverse',jsonb_build_object('amount',5000,'cash',5000,
    'revision',public.rabota_wallet_v1()->'revision'),gen_random_uuid());
  PERFORM pg_temp.login(2);
  ASSERT public.rabota_raul_inbox_v1()#>>'{notices,0,status}'='pending';
  PERFORM public.rabota_raul_inbox_read_v1((public.rabota_raul_inbox_v1()#>>'{notices,0,id}')::uuid);
  ASSERT public.rabota_wallet_v1()->>'count'='1','Reading incorrectly settled the incoming transfer';
  ASSERT public.rabota_wallet_v1()->>'balance'='-5000';
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_set_access_v1(pg_temp.employee(2),(public.rabota_access_v1(pg_temp.employee(2))->>'revision')::int,
    '{"wallet.enabled":false,"settings.notifications":false}',gen_random_uuid());
  PERFORM pg_temp.login(2);
  ASSERT public.rabota_raul_inbox_v1()->'notices'='[]','Revocation failed';
  PERFORM set_config('request.jwt.claims','{}',true);
  BEGIN PERFORM public.rabota_raul_inbox_v1(); RAISE EXCEPTION 'Missing session accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;
