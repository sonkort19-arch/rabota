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
  job uuid;
  another uuid;
  unassigned uuid;
  rev timestamptz;
  latest timestamptz;
  req uuid:=gen_random_uuid();
  result jsonb;
  history jsonb;
  note text:='[rabota-notes:1]{"m":"start","i":"  hidden  ","extra":"keep"}';
  submitted text:='[rabota-notes:1]{"i":"forged","m":"QA"}';
  address text:='QA · Геометка 10.01, 20.02';
  visit date:=(clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date + 14;
  visible jsonb;
BEGIN
  ASSERT NOT has_function_privilege('anon','public.rabota_edit_own_order_v1(uuid,timestamptz,uuid,text,text,text,text)','execute');
  ASSERT NOT has_function_privilege('authenticated','private.rabota_raul_notes(text)','execute');
  PERFORM pg_temp.login(1);
  INSERT INTO public.rabota_orders(name,phone,master,appointment_date,appointment_time,details,price)
    VALUES ('QA old','11','QA 2',visit,'11:00',note,10000) RETURNING id,updated_at INTO job,rev;
  INSERT INTO public.rabota_orders(name,phone,master,appointment_date,appointment_time,details,price)
    VALUES ('QA legacy','12','QA 2',visit+1,'11:00','legacy private',11000) RETURNING id INTO another;
  INSERT INTO public.rabota_orders(name,phone,master,appointment_date,appointment_time,price)
    VALUES ('QA other','13','QA 6',visit,'11:00',10000) RETURNING id INTO unassigned;
  PERFORM pg_temp.permissions('{"orders.full":true,"orders.edit":true,"orders.scope":"assigned"}');
  ASSERT NOT EXISTS(SELECT FROM public.rabota_orders WHERE id IN (job,another));
  SELECT to_jsonb(o) INTO STRICT visible FROM public.rabota_raul_orders_v1() o WHERE id=job;
  ASSERT visible::text NOT LIKE '%hidden%' AND visible::text NOT LIKE '%keep%'
    AND (visible->>'updated_at')::timestamptz=rev;
  ASSERT (SELECT details='' FROM public.rabota_raul_orders_v1() WHERE id=another);
  UPDATE public.rabota_orders SET details='overwritten' WHERE id=job;
  ASSERT NOT FOUND;
  PERFORM pg_temp.denied(format('SELECT public.rabota_edit_own_order_v1(%L,%L,%L,''A'',''10'','''','''')',unassigned,rev,req));
  PERFORM pg_temp.denied(format('SELECT public.rabota_edit_own_order_v1(%L,%L,%L,''A'',''10'','''',repeat(''1'',901))',job,rev,req),'23514');
  PERFORM pg_temp.denied(format('SELECT public.rabota_edit_own_order_v1(%L,%L,%L,''A'',''10'','''',repeat(''🔧'',500))',job,rev,req),'23514');
  result:=public.rabota_edit_own_order_v1(job,rev,req,'QA edited','22',address,submitted);
  latest:=(result->>'version')::timestamptz;
  ASSERT latest>rev AND result=jsonb_build_object('ok',true,'order_id',job,'request_id',req,'version',latest);
  ASSERT result=public.rabota_edit_own_order_v1(job,rev,req,'QA edited','22',address,submitted);
  PERFORM pg_temp.denied(format('SELECT public.rabota_edit_own_order_v1(%L,%L,%L,''QA edited'',''22'',%L,''different'')',job,rev,req,address),'23505');
  PERFORM pg_temp.denied(format('SELECT public.rabota_edit_own_order_v1(%L,%L,gen_random_uuid(),''stale'',''22'',%L,''stale'')',job,rev,address),'40001');
  ASSERT NOT EXISTS(SELECT FROM public.rabota_orders WHERE id=job);
  SELECT to_jsonb(o) INTO STRICT visible FROM public.rabota_raul_orders_v1() o WHERE id=job;
  ASSERT substr(visible->>'details',length('[rabota-notes:1]')+1)::jsonb=
    jsonb_build_object('m',submitted,'i','') AND (visible->>'updated_at')::timestamptz=latest;

  PERFORM pg_temp.login(1);
  history:=public.rabota_raul_order_actions_v1(job);
  ASSERT jsonb_array_length(history)=1 AND history#>>'{0,before,comment}'='start'
    AND history#>>'{0,after,comment}'=submitted AND history::text NOT LIKE '%hidden%';
  ASSERT (SELECT name='QA edited' AND phone='22' AND rabota_orders.address='QA · Геометка 10.01, 20.02'
      AND (substr(details,length('[rabota-notes:1]')+1)::jsonb)=
        jsonb_build_object('m',submitted,'i','  hidden  ','extra','keep')
      AND updated_at=latest AND price=10000 FROM public.rabota_orders WHERE id=job);
  UPDATE public.rabota_orders SET name='QA owner edit' WHERE id=job;
  ASSERT FOUND;

  -- Replay after an intervening owner edit returns only the previous receipt.
  PERFORM pg_temp.login(2);
  ASSERT result=public.rabota_edit_own_order_v1(job,rev,req,'QA edited','22',address,submitted);
  PERFORM pg_temp.permissions('{"orders.edit":false}');
  PERFORM pg_temp.denied(format('SELECT public.rabota_edit_own_order_v1(%L,%L,%L,''QA edited'',''22'',%L,%L)',job,rev,req,address,submitted));
  PERFORM pg_temp.login(3);
  PERFORM pg_temp.denied(format('SELECT public.rabota_edit_own_order_v1(%L,%L,%L,''QA edited'',''22'',%L,%L)',job,rev,req,address,submitted));
  PERFORM pg_temp.login(1);
  ASSERT (SELECT name='QA owner edit' FROM public.rabota_orders WHERE id=job);

  -- A legacy free-text comment remains byte-for-byte unchanged on contact-only
  -- edits. Moving it to the structured format preserves its full internal text.
  SELECT updated_at INTO rev FROM public.rabota_orders WHERE id=another;
  PERFORM pg_temp.permissions('{"orders.edit":true}');
  result:=public.rabota_edit_own_order_v1(another,rev,gen_random_uuid(),'QA name','12','','');
  PERFORM pg_temp.login(1);
  ASSERT (SELECT details='legacy private' FROM public.rabota_orders WHERE id=another);
  PERFORM pg_temp.login(2);
  PERFORM public.rabota_edit_own_order_v1(another,(result->>'version')::timestamptz,
      gen_random_uuid(),'QA name','12','','new comment');
  PERFORM pg_temp.login(1);
  ASSERT (SELECT substr(details,length('[rabota-notes:1]')+1)::jsonb=
      '{"m":"new comment","i":"legacy private"}'::jsonb FROM public.rabota_orders WHERE id=another);
END $$;
ROLLBACK;
