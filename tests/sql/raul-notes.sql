-- Only in the isolated six-user fixture after the complete profile migration.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6 OR NOT EXISTS(
   SELECT FROM public.rabota_members WHERE user_id='00000000-0000-4000-8000-000000000002' AND master_name='QA 2')
   OR EXISTS(SELECT FROM public.rabota_orders) THEN RAISE EXCEPTION 'Isolated fixture required'; END IF;
 ASSERT NOT has_function_privilege('anon','public.rabota_raul_orders_v1()','execute');
 ASSERT NOT has_function_privilege('anon','private.rabota_raul_orders_v1()','execute');
END $$;
CREATE SCHEMA IF NOT EXISTS vault;
CREATE TABLE IF NOT EXISTS vault.decrypted_secrets(name text,decrypted_secret text,created_at timestamptz);
DO $$ BEGIN IF EXISTS(SELECT FROM vault.decrypted_secrets) THEN RAISE EXCEPTION 'Unexpected webhook settings'; END IF; END $$;

CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int,s int DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),
   'session_id',pg_temp.employee(coalesce(s,n)))::text,true);
END $$;
CREATE FUNCTION pg_temp.scope(changes jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE target uuid:=pg_temp.employee(2); current_profile jsonb;
BEGIN
 PERFORM pg_temp.login(1);
 current_profile:=public.rabota_access_v1(target);
 PERFORM public.rabota_set_access_v1(target,(current_profile->>'revision')::int,
   (current_profile->'overrides')||changes,gen_random_uuid());
 PERFORM pg_temp.login(2);
END $$;
CREATE FUNCTION pg_temp.deny_notes() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM * FROM public.rabota_raul_orders_v1();
 RAISE EXCEPTION 'Unexpectedly readable master orders';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;

-- As in master-notification-permissions.sql, restore the historical column ACL
-- missing from the catalog-only fixture for this transaction.
GRANT UPDATE(read_at) ON public.rabota_order_notifications TO authenticated;
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  day date:=(clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date + 30;
  job uuid;
  job_version timestamptz;
  result jsonb;
  n integer;
  note text;
BEGIN
  PERFORM pg_temp.login(1);
  INSERT INTO public.rabota_orders(name,phone,master,appointment_date,appointment_time,price,radiators,details)
    VALUES('Both','55','QA 2',day,'11:00',10000,5,'[rabota-notes:1]{"m":"outside","i":"internal"}')
    RETURNING id,updated_at INTO job,job_version;
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,price,radiators,details)
    VALUES('Legacy','QA 2',day+1,'11:00',10000,5,'legacy internal'),
          ('Malformed','QA 2',day+2,'11:00',10000,5,'[rabota-notes:1]{not JSON internal'),
          ('Extra','QA 2',day+3,'11:00',10000,5,'[rabota-notes:1]{"m":"safe","i":"","x":"internal"}'),
          ('Duplicate','QA 2',day+4,'11:00',10000,5,'[rabota-notes:1]{"m":"safe","i":"internal","i":""}'),
          ('Other','QA 6',day+5,'11:00',10000,5,'other internal');
  FOR n IN 1..6 LOOP
    IF n=2 THEN CONTINUE; END IF;
    PERFORM pg_temp.login(n);
    PERFORM pg_temp.deny_notes();
    -- Other users retain their original notification path. Its CASE must
    -- not invoke the holder-only read function.
    ASSERT NOT EXISTS(SELECT FROM public.rabota_order_notifications WHERE order_id=job);
  END LOOP;
  ASSERT (SELECT details='other internal' FROM public.rabota_orders WHERE name='Other');
  ASSERT (SELECT count(*)=1 FROM public.rabota_order_notifications WHERE client_name='Other');

  PERFORM pg_temp.login(2);
  INSERT INTO public.rabota_orders(name,phone,master,appointment_date,appointment_time,price,radiators,details)
    VALUES('Own','22','QA 2',day+6,'11:00',10000,5,'[rabota-notes:1]{"m":"public","i":""}')
    RETURNING details INTO note;
  ASSERT note LIKE '%public%';
  ASSERT (SELECT count(*)=1 AND bool_and(name='Own') FROM public.rabota_orders);
  ASSERT NOT EXISTS(SELECT id,updated_at FROM public.rabota_orders WHERE id=job);
  ASSERT (SELECT count(*)=6 AND bool_and(assigned_user_id=auth.uid()) AND bool_and(details NOT LIKE '%internal%')
    FROM public.rabota_raul_orders_v1());
  ASSERT (SELECT count(*)=2 FROM (SELECT id,updated_at FROM public.rabota_raul_orders_v1()
    ORDER BY created_at DESC,id DESC LIMIT 4 OFFSET 4) p);
  ASSERT (SELECT updated_at=job_version AND details LIKE '%outside%' FROM public.rabota_raul_orders_v1() WHERE id=job);
  ASSERT (SELECT details LIKE '%safe%' FROM public.rabota_raul_orders_v1() WHERE name='Extra');
  ASSERT (SELECT bool_and(details='') FROM public.rabota_raul_orders_v1() WHERE name IN ('Malformed','Duplicate','Legacy'));

  -- The bell and legacy financial RPCs still work on the original order.
  ASSERT (SELECT count(*)=1 FROM public.rabota_order_notifications WHERE order_id=job);
  UPDATE public.rabota_order_notifications SET read_at=statement_timestamp() WHERE order_id=job;
  ASSERT FOUND;
  result:=public.rabota_reschedule_order(job,gen_random_uuid(),job_version,day+7,'12:00');
  ASSERT result->>'state'='saved' AND result::text NOT LIKE '%internal%';
  ASSERT public.rabota_master_action(job,'accept')='В работе';
  ASSERT public.rabota_order_money_info_v1(job)::text NOT LIKE '%internal%';
  ASSERT public.rabota_order_reschedule_history(job)::text NOT LIKE '%internal%';
  BEGIN
    PERFORM public.rabota_record_order_payment(job,10000,'cash','flush',9999);
    RAISE EXCEPTION 'Mismatched legacy terms accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  ASSERT (SELECT paid=false FROM public.rabota_raul_orders_v1() WHERE id=job);
  result:=public.rabota_record_order_payment(job,10000,'cash','flush',10000);
  ASSERT result::text NOT LIKE '%internal%';
  ASSERT (SELECT paid=true AND payment_amount=10000 FROM public.rabota_raul_orders_v1() WHERE id=job);
  ASSERT NOT EXISTS(SELECT FROM public.rabota_orders WHERE id=job);

  PERFORM pg_temp.scope('{"orders.scope":"own"}');
  ASSERT (SELECT count(*)=1 AND bool_and(name='Own') FROM public.rabota_raul_orders_v1());
  ASSERT NOT EXISTS(SELECT FROM public.rabota_order_notifications WHERE order_id=job);
  PERFORM pg_temp.scope('{"orders.scope":"all"}');
  ASSERT (SELECT count(*)=7 AND bool_and(details NOT LIKE '%internal%') FROM public.rabota_raul_orders_v1());
  PERFORM pg_temp.scope('{"orders.full":false}');
  PERFORM pg_temp.deny_notes();
  ASSERT NOT EXISTS(SELECT FROM public.rabota_order_notifications WHERE order_id=job);
  PERFORM pg_temp.scope('{"orders.full":true,"orders.scope":"assigned"}');
  PERFORM pg_temp.login(2,3);
  PERFORM pg_temp.deny_notes();
  PERFORM pg_temp.login(1);
  ASSERT (SELECT details='[rabota-notes:1]{"m":"outside","i":"internal"}' FROM public.rabota_orders WHERE id=job);
END $$;
ROLLBACK;
