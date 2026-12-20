-- Only on a disposable local clone with access-seed, wallet, Raul and portraits installed.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6 OR NOT EXISTS(
   SELECT FROM public.rabota_members WHERE user_id='00000000-0000-4000-8000-000000000002' AND master_name='QA 2')
   OR EXISTS(SELECT FROM public.rabota_orders) OR EXISTS(SELECT FROM private.rabota_portraits) THEN
   RAISE EXCEPTION 'Isolated fixture required';
 END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS vault;
CREATE TABLE IF NOT EXISTS vault.decrypted_secrets(name text,decrypted_secret text,created_at timestamptz);
DO $$ BEGIN IF EXISTS(SELECT FROM vault.decrypted_secrets) THEN RAISE EXCEPTION 'Unexpected webhook settings'; END IF; END $$;

CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.job(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('70000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.login(n int,s int DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),
   'session_id',pg_temp.employee(coalesce(s,n)))::text,true);
END $$;
CREATE FUNCTION pg_temp.grant_to(n int,r jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_set_access_v1(pg_temp.employee(n),
   (public.rabota_access_v1(pg_temp.employee(n))->>'revision')::int,r,gen_random_uuid());
 PERFORM pg_temp.login(n);
END $$;
CREATE FUNCTION pg_temp.denied(q text,expected text DEFAULT '42501') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 EXECUTE q;
 RAISE EXCEPTION 'Missing access or input check' USING ERRCODE='PT500';
EXCEPTION WHEN OTHERS THEN IF SQLSTATE<>expected THEN RAISE; END IF;
END $$;
-- Synthetic JPEG markers only. Different bytes for each view detect cross-view disclosure.
CREATE FUNCTION pg_temp.photo(n int) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT jsonb_build_object(
   'avatar',encode(decode('ffd8ff'||repeat('01',13+n)||'ffd9','hex'),'base64'),
   'banner',encode(decode('ffd8ff'||repeat('02',13+n)||'ffd9','hex'),'base64'),
   'source',encode(decode('ffd8ff'||repeat('03',13+n)||'ffd9','hex'),'base64'),
   'crop','{"avatar":{"x":0.1,"y":0.25,"zoom":5},"banner":{"x":1,"y":0,"zoom":1}}'::jsonb)
$$;

-- Emulate the frozen set of orders present when the migration ran.
INSERT INTO public.rabota_orders(id,name,master,appointment_date,appointment_time,status,price,radiators,created_at)
  SELECT pg_temp.job(n),'Old '||n,'QA 2',date '2026-10-15'+n,time '11:00','В работе',9000,5,
    timestamptz '2026-11-08T03:15:44Z'+(n-22)*interval '1 second'
  FROM generate_series(1,26) n;
INSERT INTO private.rabota_portrait_legacy(order_id,member_id)
 SELECT id,pg_temp.employee(1) FROM public.rabota_orders
 WHERE created_by IS NULL AND created_at<timestamptz '2026-11-08 03:15:44+00';
-- A later import with an earlier timestamp never acquires the owner's photo.
INSERT INTO public.rabota_orders(id,name,master,appointment_date,appointment_time,status,price,radiators,created_at)
 VALUES(pg_temp.job(27),'Later import','QA 2','2026-11-23','11:00','В работе',9000,5,'2026-10-25');
DO $$ BEGIN
 PERFORM pg_temp.login(3);
 INSERT INTO public.rabota_orders(id,name,master,appointment_date,appointment_time,status,price,radiators,created_at,details)
 VALUES(pg_temp.job(30),'Active','QA 2','2027-01-20','11:00','Записан',10000,5,'2026-12-20','Private note'),
       (pg_temp.job(31),'Other','QA 6','2027-01-20','11:00','Записан',10000,5,'2026-12-20',''),
       (pg_temp.job(32),'Archive','QA 2','2026-12-10','11:00','Отменён',10000,5,'2026-12-07',''),
       (pg_temp.job(33),'Other archive','QA 6','2026-12-11','11:00','Отменён',10000,5,'2026-12-07','');
 UPDATE private.rabota_order_cancellations SET cancelled_at='2026-12-12 13:15+03'
   WHERE order_id IN (pg_temp.job(32),pg_temp.job(33));
 PERFORM pg_temp.login(1);
 INSERT INTO public.rabota_orders(id,name,master,appointment_date,appointment_time,status,price,radiators)
 VALUES(pg_temp.job(34),'Owner','QA 2','2027-01-21','11:00','Записан',10000,5);
 INSERT INTO public.rabota_orders(id,name,master,appointment_date,appointment_time,status,price,radiators,created_at)
 VALUES(pg_temp.job(35),'Owner archive','QA 2','2026-12-11','11:00','Отменён',10000,5,'2026-12-07');
 UPDATE private.rabota_order_cancellations SET cancelled_at='2026-12-12 13:15+03'
   WHERE order_id=pg_temp.job(35);
 PERFORM public.rabota_helper_assign_v1(pg_temp.job(34),0,'assign',pg_temp.employee(5));
 ASSERT NOT has_function_privilege('anon','public.rabota_portraits_v1(uuid[],text[])','execute');
 ASSERT NOT has_function_privilege('anon','public.rabota_portrait_edit_v1(uuid)','execute');
 ASSERT NOT has_function_privilege('anon','public.rabota_portrait_save_v1(uuid,uuid,uuid,jsonb)','execute');
 ASSERT NOT has_function_privilege('authenticated','private.rabota_portrait_check_member(uuid)','execute');
 ASSERT NOT has_table_privilege('authenticated','private.rabota_portraits','SELECT,INSERT,UPDATE,DELETE');
 ASSERT NOT has_table_privilege('authenticated','private.rabota_portrait_legacy','SELECT,INSERT,UPDATE,DELETE');
END $$;
CREATE TEMP TABLE baseline AS SELECT id,to_jsonb(o) AS data FROM public.rabota_orders o;
CREATE TEMP TABLE finance_baseline AS SELECT to_jsonb(f) AS data FROM public.rabota_finance_operations f;

SET LOCAL ROLE authenticated;
DO $$
DECLARE
 owner_id uuid:=pg_temp.employee(1);
 manager_id uuid:=pg_temp.employee(3);
 old_orders uuid[]:=ARRAY(SELECT pg_temp.job(n) FROM generate_series(1,27) n);
 jobs uuid[]:=ARRAY(SELECT pg_temp.job(n) FROM generate_series(30,34) n);
 nonce uuid:=gen_random_uuid();
 result jsonb;
 view_data jsonb;
 bad jsonb;
 original uuid;
 owner_token text;
 owner_banner text;
 first_token text;
BEGIN
 PERFORM pg_temp.login(1);
 ASSERT (public.rabota_access_v1()->>'portrait_api')::int=1;
 PERFORM pg_temp.denied('SELECT * FROM private.rabota_portraits');
 PERFORM pg_temp.denied('SELECT * FROM private.rabota_portrait_legacy');
 ASSERT public.rabota_portrait_edit_v1(manager_id)='{"version":null,"source":null,"crop":null}'::jsonb;
 ASSERT public.rabota_portraits_v1(jobs,'{}')='{"avatar":null,"orders":{},"photos":{}}'::jsonb;
 PERFORM pg_temp.denied('SELECT public.rabota_portraits_v1(array_fill(gen_random_uuid(),ARRAY[151]),''{}'')','22023');
 PERFORM pg_temp.denied($q$SELECT public.rabota_portrait_save_v1(auth.uid(),null,null,null)$q$,'22023');
 FOREACH bad IN ARRAY ARRAY[
   '{}'::jsonb,'[]'::jsonb,pg_temp.photo(3)-'banner',
   pg_temp.photo(3)||'{"external":"https://example.invalid"}'::jsonb,
   pg_temp.photo(3)||'{"source":"AA!A"}'::jsonb,
   pg_temp.photo(3)||'{"avatar":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}'::jsonb,
   pg_temp.photo(3)||jsonb_build_object('avatar',repeat('A',66000)),
   pg_temp.photo(3)||jsonb_build_object('banner',repeat('A',219000)),
   pg_temp.photo(3)||jsonb_build_object('source',repeat('A',548000)),
   jsonb_set(pg_temp.photo(3),'{crop,avatar,x}','1.1'),
   jsonb_set(pg_temp.photo(3),'{crop,avatar,zoom}','0'),
   jsonb_set(pg_temp.photo(3),'{crop,banner,zoom}','6'),
   jsonb_set(pg_temp.photo(3),'{crop,banner,y}','"0.3"'),
   jsonb_set(pg_temp.photo(3),'{crop,avatar,y}','null'),
   jsonb_set(pg_temp.photo(3),'{crop,banner,extra}','true')
 ] LOOP
   BEGIN
     PERFORM public.rabota_portrait_save_v1(owner_id,null,gen_random_uuid(),bad);
     RAISE EXCEPTION 'Bad photo accepted';
   EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 END LOOP;
 result:=public.rabota_portrait_save_v1(owner_id,null,nonce,pg_temp.photo(1));
 ASSERT result->'ok'='true' AND result=public.rabota_portrait_save_v1(owner_id,null,nonce,pg_temp.photo(1));
 PERFORM pg_temp.denied(format('SELECT public.rabota_portrait_save_v1(auth.uid(),null,%L,pg_temp.photo(2))',nonce),'23505');
 PERFORM pg_temp.denied('SELECT public.rabota_portrait_save_v1(auth.uid(),null,gen_random_uuid(),pg_temp.photo(2))','40001');
 view_data:=public.rabota_portraits_v1(old_orders,'{}');
 owner_token:=view_data->>'avatar';
 owner_banner:=view_data#>>ARRAY['orders',pg_temp.job(1)::text];
 ASSERT owner_token<>owner_banner;
 ASSERT view_data#>ARRAY['photos',owner_token,'avatar']=pg_temp.photo(1)->'avatar';
 ASSERT view_data#>ARRAY['photos',owner_token,'banner']='null'::jsonb;
 ASSERT view_data#>ARRAY['photos',owner_banner,'banner']=pg_temp.photo(1)->'banner';
 ASSERT view_data#>ARRAY['photos',owner_banner,'avatar']='null'::jsonb;
 ASSERT (SELECT count(*)=21 FROM jsonb_object_keys(view_data->'orders'));
 ASSERT (SELECT count(*)=2 FROM jsonb_object_keys(view_data->'photos'));
 ASSERT NOT (view_data->'orders') ?| ARRAY[pg_temp.job(22)::text,pg_temp.job(27)::text];
 ASSERT (public.rabota_portraits_v1(old_orders,ARRAY[owner_token,owner_banner])->'photos')='{}'::jsonb;
 ASSERT public.rabota_portraits_v1(old_orders,ARRAY[owner_token,owner_banner])->'orders'=view_data->'orders';
 ASSERT NOT (view_data::text LIKE '%'||owner_id::text||'%' OR view_data::text LIKE '%source%');
 result:=public.rabota_portrait_save_v1(manager_id,null,gen_random_uuid(),pg_temp.photo(3));
 original:=(result->>'version')::uuid;
 ASSERT public.rabota_portrait_edit_v1(manager_id)->'crop'=pg_temp.photo(3)->'crop';
 first_token:=public.rabota_portraits_v1(jobs,'{}')#>>ARRAY['orders',jobs[1]::text];
 PERFORM pg_temp.login(3);
 ASSERT public.rabota_portrait_edit_v1(manager_id)->'source'=pg_temp.photo(3)->'source';
 PERFORM pg_temp.denied('SELECT public.rabota_portrait_edit_v1(pg_temp.employee(1))');
 PERFORM pg_temp.denied('SELECT public.rabota_portrait_save_v1(pg_temp.employee(1),null,gen_random_uuid(),null)');
 view_data:=public.rabota_portraits_v1(jobs,'{}');
 ASSERT view_data->>'avatar'<>owner_token;
 ASSERT (view_data->'orders') ?& ARRAY(SELECT unnest(jobs)::text);
 ASSERT NOT (view_data->'photos') ? owner_token;
 ASSERT view_data#>>ARRAY['orders',jobs[1]::text]=first_token;
 PERFORM pg_temp.grant_to(3,'{"orders.scope":"own"}');
 ASSERT NOT (public.rabota_portraits_v1(jobs,'{}')->'orders') ? jobs[5]::text;
 ASSERT public.rabota_portraits_v1(old_orders,'{}')->'orders'='{}'::jsonb;
 PERFORM pg_temp.grant_to(3,'{"orders.enabled":false}');
 view_data:=public.rabota_portraits_v1(jobs,'{}');
 ASSERT view_data->'orders'='{}'::jsonb AND view_data->'photos' ? (view_data->>'avatar');
 result:=public.rabota_portrait_save_v1(manager_id,original,gen_random_uuid(),pg_temp.photo(4));
 ASSERT public.rabota_portrait_edit_v1(manager_id)->'source'=pg_temp.photo(4)->'source';
 PERFORM pg_temp.login(1);
 PERFORM pg_temp.denied(format('SELECT public.rabota_portrait_save_v1(pg_temp.employee(3),%L,gen_random_uuid(),null)',original),'40001');
 PERFORM pg_temp.login(2);
 view_data:=public.rabota_portraits_v1(jobs,ARRAY[first_token]);
 ASSERT (view_data->'orders') ?& ARRAY[jobs[1]::text,jobs[3]::text,jobs[5]::text];
 ASSERT NOT (view_data->'orders') ?| ARRAY[jobs[2]::text,jobs[4]::text];
 ASSERT view_data#>>ARRAY['orders',jobs[1]::text]<>first_token;
 ASSERT view_data#>>ARRAY['orders',jobs[1]::text]=view_data#>>ARRAY['orders',jobs[3]::text];
 ASSERT view_data->'avatar'='null'::jsonb AND NOT (view_data->'photos') ? owner_token;
 PERFORM pg_temp.grant_to(2,'{"orders.scope":"all","orders.full":true,"orders.enabled":true}');
 view_data:=public.rabota_portraits_v1(jobs,'{}');
 ASSERT (view_data->'orders') ? jobs[2]::text;
 ASSERT NOT (view_data->'orders') ? jobs[4]::text;
 PERFORM pg_temp.login(5);
 ASSERT public.rabota_portraits_v1(jobs,'{}')->'orders'='{}'::jsonb;
 PERFORM pg_temp.grant_to(5,'{"orders.full":true}');
 ASSERT public.rabota_portraits_v1(jobs,'{}')->'orders'=jsonb_build_object(jobs[5]::text,owner_banner);
 PERFORM pg_temp.login(3);
 original:=(result->>'version')::uuid;
 nonce:=gen_random_uuid();
 result:=public.rabota_portrait_save_v1(manager_id,original,nonce,null);
 ASSERT result=public.rabota_portrait_save_v1(manager_id,original,nonce,null);
 ASSERT public.rabota_portrait_edit_v1(manager_id)=jsonb_build_object('version',result->'version','source',null,'crop',null);
 PERFORM pg_temp.denied('SELECT public.rabota_portrait_save_v1(auth.uid(),null,gen_random_uuid(),pg_temp.photo(3))','40001');
 PERFORM pg_temp.login(1);
 ASSERT public.rabota_portraits_v1(jobs,'{}')->'orders'=jsonb_build_object(jobs[5]::text,owner_banner);
 PERFORM pg_temp.login(1,2);
 PERFORM pg_temp.denied('SELECT public.rabota_portraits_v1(''{}'',''{}'')');
 PERFORM pg_temp.denied('SELECT public.rabota_portrait_edit_v1(auth.uid())');
 PERFORM pg_temp.denied('SELECT public.rabota_portrait_save_v1(auth.uid(),null,gen_random_uuid(),null)');
END $$;
RESET ROLE;
DO $$ BEGIN
 -- A staff role change must not retain the master's private archive.
 PERFORM pg_temp.login(2);
 ASSERT public.rabota_portraits_v1(ARRAY[pg_temp.job(35)],'{}')->'orders' ? pg_temp.job(35)::text;
 PERFORM pg_temp.login(1);
 UPDATE public.rabota_members SET role='manager' WHERE user_id=pg_temp.employee(2);
 PERFORM pg_temp.login(2);
 ASSERT public.rabota_portraits_v1(ARRAY[pg_temp.job(35)],'{}')->'orders'='{}'::jsonb;
 PERFORM pg_temp.login(1);
 UPDATE public.rabota_members SET blocked_at=now() WHERE user_id=pg_temp.employee(3);
 PERFORM pg_temp.denied('SELECT public.rabota_portrait_edit_v1(pg_temp.employee(3))');
 PERFORM pg_temp.login(3);
 PERFORM pg_temp.denied('SELECT public.rabota_portraits_v1(''{}'',''{}'')');
 PERFORM pg_temp.denied('SELECT public.rabota_portrait_edit_v1(auth.uid())');
 PERFORM pg_temp.denied('SELECT public.rabota_portrait_save_v1(auth.uid(),null,gen_random_uuid(),null)');
 ASSERT (SELECT count(*)=4 AND bool_and(changes-ARRAY['version','previous_version']='{}'::jsonb)
         FROM private.rabota_staff_audit WHERE action IN ('portrait_saved','portrait_removed'));
 ASSERT NOT EXISTS(SELECT FROM baseline b FULL JOIN public.rabota_orders o ON b.id=o.id
                   WHERE b.data IS DISTINCT FROM to_jsonb(o));
 ASSERT (SELECT count(*) FROM finance_baseline)=(SELECT count(*) FROM public.rabota_finance_operations);
 ASSERT NOT EXISTS(SELECT data FROM finance_baseline EXCEPT ALL SELECT to_jsonb(f) FROM public.rabota_finance_operations f);
END $$;
ROLLBACK;
