-- tests/prospects-local.sh only. No external credentials or network.
BEGIN;
SET LOCAL TIME ZONE 'America/Los_Angeles';
DO $$
BEGIN
  ASSERT NOT EXISTS (SELECT FROM private.rabota_prospects);
  ASSERT NOT has_any_column_privilege('authenticated','public.rabota_leads','UPDATE');
  ASSERT NOT has_table_privilege('authenticated','public.rabota_leads','INSERT,DELETE');
  ASSERT NOT EXISTS (SELECT FROM private.rabota_prospect_events);
  ASSERT NOT has_function_privilege('anon','public.rabota_prospect_read(jsonb)','EXECUTE');
  ASSERT NOT has_function_privilege('service_role','public.rabota_prospect_write(jsonb)','EXECUTE');
  ASSERT NOT has_function_privilege('authenticated','private.rabota_prospect_order_status()','EXECUTE');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_prospect_events','SELECT,INSERT,UPDATE,DELETE');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_prospects','SELECT,INSERT,UPDATE,DELETE');
  ASSERT private.rabota_prospect_phone('8 (900) 000-00-01')='79000000001';
  ASSERT private.rabota_prospect_phone('9000000001')='79000000001';
  ASSERT private.rabota_prospect_phone('+1 202 555 0001')='12025550001';
  ASSERT private.rabota_prospect_phone('1234') IS NULL;
  ASSERT private.rabota_prospect_due('call','2026-12-31','18:00')='2026-12-30 21:00Z'::timestamptz;
  ASSERT private.rabota_prospect_due('client','2026-12-31',NULL)='2026-12-31 21:00Z'::timestamptz;
  ASSERT private.rabota_prospect_due('client','2026-12-31','15:00')='2026-12-31 12:00Z'::timestamptz;
  ASSERT private.rabota_prospect_due('whatsapp','2027-01-01',NULL)='2026-12-31 21:00Z'::timestamptz;
  ASSERT private.rabota_prospect_due('whatsapp','2027-01-01','06:15')='2027-01-01 03:15Z'::timestamptz;
  ASSERT private.rabota_prospect_overdue('2026-12-31',NULL)='2026-12-31 21:00Z'::timestamptz;
  ASSERT private.rabota_prospect_overdue('2026-12-31','18:00')='2026-12-31 15:00Z'::timestamptz;
END;
$$;

CREATE FUNCTION pg_temp.mutate(card jsonb,op text,params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE sql AS $$
 SELECT public.rabota_prospect_write(jsonb_build_object('action',op,'id',card->>'id','version',card->'version',
  'request_id',gen_random_uuid())||params)->'item';
$$;
CREATE FUNCTION pg_temp.reject_unsafe(card jsonb,op text,params jsonb,expected_state text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.mutate(card,op,params);
  RAISE EXCEPTION 'Unexpected acceptance of %',op;
EXCEPTION WHEN OTHERS THEN IF SQLSTATE<>expected_state THEN RAISE; END IF;
END;
$$;

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
INSERT INTO public.rabota_module_visibility(user_id,shown_modules) VALUES ('00000000-0000-0000-0000-000000000003','{prospects}');
DO $$
DECLARE
  day date := (now() AT TIME ZONE 'Europe/Moscow')::date;
  input jsonb := jsonb_build_object('request_id',gen_random_uuid(),'source','avito','phone','80000000001','next_date',day,'mode','call');
  card jsonb;
  saved jsonb;
  listed jsonb;
  booking uuid := gen_random_uuid();
  row_data jsonb := jsonb_build_object('id',booking,'appointment_date',day+7) || '{
    "name":"New","phone":"70000000001","client_source":"vk","address":"Fixture","details":"",
    "master":"Master 3","appointment_time":"11:00","radiator_type":"","radiators":null,"floor_loops":null,
    "service_type":"diagnostic","service_revision":1,"price":3000,"travel_amount":1000,
    "status":"Записан","paid":false
  }'::jsonb;
  details jsonb;
  first_inquiry uuid;
  active_inquiry uuid;
  active_revision int;
  token uuid := gen_random_uuid();
  owner text := auth.uid()::text;
  manager text := '00000000-0000-0000-0000-000000000002';
  master text := '00000000-0000-0000-0000-000000000003';
BEGIN
  ASSERT (SELECT count(*)=0 FROM public.rabota_leads);
  BEGIN
    INSERT INTO public.rabota_orders(name,phone,lead_id) VALUES('Bad','70000000001','10000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'New lead link accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    UPDATE public.rabota_orders SET lead_id=NULL WHERE id='20000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'Legacy link removed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  UPDATE public.rabota_orders SET details='Updated' WHERE id='20000000-0000-0000-0000-000000000001';
  ASSERT public.rabota_prospect_read('{"action":"count"}')='{"count":0}'::jsonb;

  PERFORM set_config('request.jwt.claim.sub',manager,true);
  PERFORM pg_temp.reject_unsafe(NULL,'create',input-'phone','22023');
  PERFORM pg_temp.reject_unsafe(NULL,'create',input-'source','22023');
  PERFORM pg_temp.reject_unsafe(NULL,'create',input-'next_date','22023');
  PERFORM pg_temp.reject_unsafe(NULL,'create',input||'{"source":"not-in-catalog"}','23514');
  PERFORM pg_temp.reject_unsafe(NULL,'create',input||'{"next_time":"24:00"}','22023');
  PERFORM pg_temp.reject_unsafe(NULL,'create',input||'{"mode":"whatsapp"}','22023');
  card:=pg_temp.mutate(NULL,'create',input);
  ASSERT card=pg_temp.mutate(NULL,'create',input);
  ASSERT card @> '{"version":1,"phone":"70000000001","name":"","comment":"","next_time":null,"due":true,"overdue":false}';
  first_inquiry:=(card->>'inquiry_id')::uuid;
  ASSERT card->>'created_by'=manager;
  ASSERT public.rabota_prospect_read('{"action":"lookup","phone":"8 (000) 000-00-01"}')->'item'=card;
  PERFORM pg_temp.reject_unsafe(NULL,'create',input||'{"name":"Different"}','22023');
  PERFORM pg_temp.reject_unsafe(NULL,'create',(input-'request_id')||'{"phone":"+7 (000) 000-00-01"}','23505');
  PERFORM pg_temp.reject_unsafe(card,'archive','{}','42501');
  listed:=public.rabota_prospect_read(jsonb_build_object('action','list','tab','due','employee',owner));
  ASSERT listed->'items'='[]' AND listed->>'count'='1';
  ASSERT jsonb_array_length(listed->'staff')=4;

  saved:=card;
  card:=pg_temp.mutate(card,'edit',(input-'request_id')||'{"name":"Sample","mode":"client","comment":"Later"}');
  ASSERT card @> '{"due":false,"mode":"client","version":2}';
  ASSERT public.rabota_prospect_read('{"action":"list","tab":"upcoming","search":"sam"}')->'items'->0=card;
  PERFORM pg_temp.reject_unsafe(saved,'reschedule',jsonb_build_object('next_date',day+1),'40001');
  card:=pg_temp.mutate(card,'incoming',jsonb_build_object('next_date',day,'next_time','09:45'));
  ASSERT card @> '{"due":true,"next_time":"09:45","mode":"call"}';
  card:=pg_temp.mutate(card,'lock',jsonb_build_object('channel','call','request_id',token));
  ASSERT card->>'locked_by'=manager AND (card->>'locked_until')::timestamptz>now()+interval '9 minutes';
  PERFORM set_config('request.jwt.claim.sub',master,true);
  PERFORM pg_temp.reject_unsafe(card,'lock','{"channel":"whatsapp"}','55P03');
  PERFORM pg_temp.reject_unsafe(card,'decline','{"reason":"solved"}','55P03');
  ASSERT pg_temp.mutate(card,'release',jsonb_build_object('lock_id',token))->>'locked_by'=manager;
  PERFORM set_config('request.jwt.claim.sub',manager,true);
  card:=pg_temp.mutate(card,'release',jsonb_build_object('lock_id',token));
  ASSERT card->>'locked_by' IS NULL AND card->>'version'='3';
  PERFORM pg_temp.reject_unsafe(card,'lock',jsonb_build_object('channel','call','request_id',token),'40001');

  PERFORM set_config('request.jwt.claim.sub',master,true);
  card:=pg_temp.mutate(card,'reschedule',jsonb_build_object('next_date',day+3,'comment','Change'));
  card:=pg_temp.mutate(card,'whatsapp',jsonb_build_object('next_date',day+1));
  ASSERT card->>'mode'='whatsapp' AND card->>'attempts'='0';
  FOR n IN 1..3 LOOP
    IF n<3 THEN PERFORM pg_temp.reject_unsafe(card,'unreachable','{}','22023'); END IF;
    card:=pg_temp.mutate(card,'missed',jsonb_build_object('next_date',day+1));
    ASSERT card->>'attempts'=n::text AND (card->>'inquiry_id')::uuid=first_inquiry;
  END LOOP;
  ASSERT card->>'status'='active';
  card:=pg_temp.mutate(card,'unreachable');
  ASSERT card @> '{"status":"unreachable","attempts":4,"due":false}';
  PERFORM pg_temp.reject_unsafe(card,'missed',jsonb_build_object('next_date',day+1),'22023');
  card:=pg_temp.mutate(card,'repeat',(input-'request_id')||'{"source":"instagram"}');
  ASSERT card @> '{"status":"active","attempts":0,"due":true,"source":"instagram"}';
  ASSERT (card->>'inquiry_id')::uuid<>first_inquiry AND card->>'created_by'=master;
  PERFORM pg_temp.reject_unsafe(card,'decline','{}','22023');
  PERFORM pg_temp.reject_unsafe(card,'decline','{"reason":"other","comment":"  "}','22023');
  card:=pg_temp.mutate(card,'decline','{"reason":"other","comment":"Reason"}');
  ASSERT card->>'status'='declined';
  card:=pg_temp.mutate(card,'repeat',(input-'request_id')||'{"source":"vk"}');
  active_inquiry:=(card->>'inquiry_id')::uuid;
  active_revision:=(card->>'version')::int;
  ASSERT jsonb_array_length(public.rabota_prospect_read('{"action":"list","tab":"all"}')->'items')=1;

  -- Master can use prospects while this synthetic Orders policy denies insert.
  BEGIN
    PERFORM public.rabota_prospect_order(row_data,active_inquiry,active_revision);
    RAISE EXCEPTION 'Order insert bypassed RLS';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claim.sub',manager,true);
  BEGIN
    PERFORM public.rabota_prospect_order(row_data||'{"phone":"70000000002"}',active_inquiry,active_revision);
    RAISE EXCEPTION 'Unconfirmed contact change accepted';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  BEGIN
    PERFORM public.rabota_prospect_order(row_data||'{"paid":true}',active_inquiry,active_revision);
    RAISE EXCEPTION 'Direct payment accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  ASSERT NOT EXISTS (SELECT FROM public.rabota_orders WHERE id=booking);
  ASSERT public.rabota_prospect_read('{"action":"lookup","phone":"70000000001"}')->'item'=card;
  PERFORM public.rabota_prospect_order(row_data,active_inquiry,active_revision);
  PERFORM public.rabota_prospect_order(row_data,active_inquiry,active_revision);
  ASSERT (SELECT count(*)=1 FROM public.rabota_orders WHERE id=booking);
  BEGIN
    PERFORM public.rabota_prospect_order(row_data||'{"price":2000}',active_inquiry,active_revision);
    RAISE EXCEPTION 'A changed booking reused the original request id';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  card:=public.rabota_prospect_read(jsonb_build_object('action','lookup','order_id',booking))->'item';
  ASSERT card @> '{"status":"booked","due":false}';
  PERFORM set_config('request.jwt.claim.sub',master,true);
  details:=public.rabota_prospect_read(jsonb_build_object('action','detail','id',card->>'id'));
  ASSERT details->'history'->0->>'order_id' IS NULL;
  PERFORM set_config('request.jwt.claim.sub',manager,true);
  details:=public.rabota_prospect_read(jsonb_build_object('action','detail','id',card->>'id'));
  ASSERT details->'history'->0->>'order_id'=booking::text;
  ASSERT details->'history' @> jsonb_build_array(jsonb_build_object(
    'action','reschedule','previous_time','09:45','comment','Change','actor_id',master));
  UPDATE public.rabota_orders SET status='Отменён' WHERE id=booking;
  UPDATE public.rabota_orders SET status='Отменён' WHERE id=booking;
  card:=public.rabota_prospect_read('{"action":"list"}')->'pending';
  ASSERT card->>'status'='cancelled';
  card:=pg_temp.mutate(card,'resume',jsonb_build_object('next_date',day));
  ASSERT card->>'status'='active' AND (card->>'inquiry_id')::uuid=active_inquiry;
  booking:=gen_random_uuid();
  PERFORM public.rabota_prospect_order(row_data||jsonb_build_object('id',booking),active_inquiry,(card->>'version')::int);
  UPDATE public.rabota_orders SET status='Отменён' WHERE id=booking;
  card:=public.rabota_prospect_read('{"action":"list"}')->'pending';
  PERFORM pg_temp.reject_unsafe(card,'decline','{}','22023');
  card:=pg_temp.mutate(card,'decline','{"reason":"timing"}');
  PERFORM set_config('request.jwt.claim.sub',owner,true);
  ASSERT pg_temp.mutate(card,'archive')='null'::jsonb;
  ASSERT public.rabota_prospect_read('{"action":"list","tab":"all"}')->'items'='[]';
  ASSERT public.rabota_prospect_read(jsonb_build_object('action','detail','id',card->>'id'))->'history'='[]';
END;
$$;
RESET ROLE;
DO $$
BEGIN
  ASSERT (SELECT count(*)=3 FROM private.rabota_prospect_inquiries);
  ASSERT (SELECT count(*)=2 AND count(DISTINCT inquiry_id)=1 FROM private.rabota_prospect_orders);
  ASSERT (SELECT count(*)=2 FROM private.rabota_prospect_events WHERE action='cancelled');
  ASSERT (SELECT count(*)=4 FROM private.rabota_prospect_events WHERE call_attempt);
  ASSERT NOT EXISTS (SELECT FROM private.rabota_prospect_push_jobs WHERE state='scheduled');
  ASSERT (SELECT count(*)=1 FROM private.rabota_prospects WHERE archived_at IS NOT NULL);
  ASSERT NOT EXISTS (SELECT FROM private.rabota_prospect_requests WHERE actor_id IS NULL);
END;
$$;
ROLLBACK;
\echo 'PASS: empty archive, roles, duplicates, lock, time, retries, history, booking, cancellation and repeated inquiries'

BEGIN;
-- Exercise a Moscow midnight while the postgres session is in another zone.
SET LOCAL TIME ZONE 'America/New_York';
SET LOCAL request.jwt.claim.sub='00000000-0000-0000-0000-000000000002';
INSERT INTO private.rabota_prospects(phone,created_by)
 SELECT '7000000000'||i,auth.uid() FROM generate_series(1,5) i;
INSERT INTO private.rabota_prospect_inquiries(prospect_id,created_by,source,mode,next_date,next_time)
 SELECT p.id,p.created_by,'website',r.mode,(now() AT TIME ZONE 'Europe/Moscow')::date + r.days,r.t::time
 FROM private.rabota_prospects p JOIN (VALUES
   ('1','client',-1,NULL),('2','client',0,NULL),('3','call',0,'16:00'),
   ('4','call',0,'09:00'),('5','whatsapp',1,'09:00')
 ) r(k,mode,days,t) ON right(p.phone,1)=r.k;

SET LOCAL ROLE authenticated;
DO $$
DECLARE
  first_page jsonb := public.rabota_prospect_read('{"action":"list","tab":"due","limit":2}');
  last_page jsonb := public.rabota_prospect_read('{"action":"list","tab":"due","limit":2,"offset":2}');
  upcoming jsonb := public.rabota_prospect_read('{"action":"list","tab":"upcoming"}');
BEGIN
  ASSERT first_page @> '{"count":3,"more":true}';
  ASSERT jsonb_array_length(first_page->'items')=2;
  ASSERT first_page->'items'->0 @> '{"phone":"70000000001","due":true,"overdue":true}';
  ASSERT first_page->'items'->1->>'phone'='70000000004';
  ASSERT last_page @> '{"count":3,"more":false,"items":[{"phone":"70000000003"}]}';
  ASSERT jsonb_array_length(upcoming->'items')=2;
  ASSERT upcoming->'items'->0->>'phone'='70000000002';
  ASSERT upcoming->'items'->1->>'phone'='70000000005';
END;
$$;
RESET ROLE;
UPDATE public.rabota_members SET staff_sessions_revoked_at=now() WHERE user_id=auth.uid();
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.rabota_prospect_read('{"action":"count"}');
    RAISE EXCEPTION 'Revoked session can read';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.rabota_prospect_write('{"action":"create"}');
    RAISE EXCEPTION 'Revoked session can write';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$$;
ROLLBACK;
\echo 'PASS: Moscow cutoffs, sorted pagination, global counter and revoked sessions'
