-- Only for tests/prospects-local.sh. The fake pg_net transport writes to a
-- local table. No network request, real subscription or CRM session is used.
BEGIN;
DO $$
BEGIN
  ASSERT NOT EXISTS (SELECT FROM pg_extension WHERE extname='pg_net');
  ASSERT NOT has_function_privilege('authenticated','public.rabota_prospect_delivery(uuid,text,uuid,text,integer)','EXECUTE');
  ASSERT NOT has_function_privilege('anon','public.rabota_prospect_push_device(text,jsonb)','EXECUTE');
  ASSERT NOT has_function_privilege('authenticated','private.rabota_prospect_push_tick()','EXECUTE');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_prospect_devices','SELECT');
  ASSERT has_function_privilege('service_role','public.rabota_prospect_delivery(uuid,text,uuid,text,integer)','EXECUTE');
  ASSERT private.rabota_prospect_push_at('call','2026-12-31',NULL)='2026-12-31 07:00Z'::timestamptz;
  ASSERT private.rabota_prospect_push_at('client','2026-12-31',NULL)='2027-01-01 07:00Z'::timestamptz;
  ASSERT private.rabota_prospect_push_at('client','2026-12-31','00:01')='2026-12-30 21:01Z'::timestamptz;
  ASSERT private.rabota_prospect_push_at('whatsapp','2026-12-31','11:30')='2026-12-31 08:30Z'::timestamptz;
  INSERT INTO private.rabota_business_settings_versions VALUES('schedule',2,'{"start":"11:45"}');
  ASSERT private.rabota_prospect_push_at('whatsapp','2026-12-31',NULL)='2026-12-31 08:45Z'::timestamptz;
END $$;

INSERT INTO auth.sessions(id,user_id) VALUES
  ('20000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000002');
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub='00000000-0000-0000-0000-000000000002';
SET LOCAL request.jwt.claim.session_id='20000000-0000-0000-0000-000000000002';
DO $$
DECLARE
  device jsonb := jsonb_build_object('endpoint','https://web.push.apple.com/synthetic',
      'keys', jsonb_build_object('auth',repeat('x',22),'p256dh',repeat('x',87)));
BEGIN
  ASSERT NOT public.rabota_prospect_push_device('status',device);
  ASSERT public.rabota_prospect_push_device('enable',device);
  ASSERT public.rabota_prospect_push_device('status',device);
  ASSERT NOT public.rabota_prospect_push_device('disable',device);
  ASSERT public.rabota_prospect_push_device('enable',device);
  BEGIN
    PERFORM public.rabota_prospect_push_device('enable',device || '{"endpoint":"https://unrelated.invalid/abc"}');
    RAISE EXCEPTION 'foreign provider';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END $$;
RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.session_id;

DO $$
DECLARE
  actor uuid := '00000000-0000-0000-0000-000000000002';
  customer uuid := gen_random_uuid();
  inquiry uuid := gen_random_uuid();
  job uuid;
  rev uuid;
  today date := (now() AT TIME ZONE 'Europe/Moscow')::date;
  claimed jsonb;
BEGIN
  INSERT INTO private.rabota_prospects(id,phone,created_by) VALUES(customer,'70000099999',actor);
  INSERT INTO private.rabota_prospect_inquiries(id,prospect_id,created_by,source,mode,next_date)
    VALUES (inquiry, customer, actor, 'vk', 'client', today);
  SELECT id INTO STRICT job FROM private.rabota_prospect_push_jobs WHERE inquiry_id=inquiry;
  ASSERT public.rabota_prospect_delivery(job,'claim') IS NULL;
  PERFORM private.rabota_prospect_push_tick();
  ASSERT NOT EXISTS(SELECT FROM net.requests WHERE payload->>'job_id'=job::text);

  UPDATE private.rabota_prospect_inquiries SET next_date=today-2,schedule_version=2 WHERE id=inquiry;
  ASSERT (SELECT state FROM private.rabota_prospect_push_jobs WHERE id=job)='cancelled';
  SELECT id INTO STRICT job FROM private.rabota_prospect_push_jobs WHERE inquiry_id=inquiry AND schedule_version=2;
  PERFORM private.rabota_prospect_push_tick();
  PERFORM private.rabota_prospect_push_tick();
  ASSERT (SELECT count(*) FROM net.requests WHERE payload->>'job_id'=job::text)=1;
  claimed := public.rabota_prospect_delivery(job,'claim');
  ASSERT claimed->>'prospect_id'=customer::text;
  ASSERT public.rabota_prospect_delivery(job,'claim') IS NULL;
  rev := (claimed#>>'{devices,0,revision}')::uuid;
  ASSERT public.rabota_prospect_delivery(job,'verify',rev)='true'::jsonb;
  ASSERT public.rabota_prospect_delivery(job,'verify',gen_random_uuid())='false'::jsonb;

  -- Rescheduling between claim and send cancels the in-flight job.
  UPDATE private.rabota_prospect_inquiries SET mode='call',schedule_version=3 WHERE id=inquiry;
  ASSERT public.rabota_prospect_delivery(job,'verify',rev) IS NULL;
  SELECT id INTO STRICT job FROM private.rabota_prospect_push_jobs WHERE inquiry_id=inquiry AND schedule_version=3;
  ASSERT public.rabota_prospect_delivery(job,'claim') IS NOT NULL;
  ASSERT public.rabota_prospect_delivery(job,'finish',NULL,'sent',1)='true'::jsonb;
  ASSERT public.rabota_prospect_delivery(job,'claim') IS NULL;
  ASSERT (SELECT sent FROM private.rabota_prospect_push_jobs WHERE id=job)=1;

  UPDATE private.rabota_prospect_inquiries SET schedule_version=4 WHERE id=inquiry;
  SELECT id INTO STRICT job FROM private.rabota_prospect_push_jobs WHERE inquiry_id=inquiry AND schedule_version=4;
  ASSERT public.rabota_prospect_delivery(job,'claim') IS NOT NULL;
  INSERT INTO public.rabota_module_visibility(user_id,hidden_modules) VALUES(actor,ARRAY['prospects'])
    ON CONFLICT (user_id) DO UPDATE SET hidden_modules=excluded.hidden_modules;
  ASSERT public.rabota_prospect_delivery(job,'verify',rev) IS NULL;
  ASSERT (SELECT state FROM private.rabota_prospect_push_jobs WHERE id=job)='access_revoked';
  DELETE FROM public.rabota_module_visibility WHERE user_id=actor;

  UPDATE private.rabota_prospect_inquiries SET schedule_version=5 WHERE id=inquiry;
  DELETE FROM auth.sessions WHERE user_id=actor;
  PERFORM private.rabota_prospect_push_tick();
  ASSERT NOT EXISTS (SELECT FROM private.rabota_prospect_devices WHERE user_id=actor);
  ASSERT (SELECT state FROM private.rabota_prospect_push_jobs WHERE inquiry_id=inquiry AND schedule_version=5)='no_subscription';

  UPDATE private.rabota_prospect_inquiries SET schedule_version=6 WHERE id=inquiry;
  UPDATE private.rabota_prospect_inquiries SET status='booked',closed_at=now() WHERE id=inquiry;
  ASSERT (SELECT state FROM private.rabota_prospect_push_jobs WHERE inquiry_id=inquiry AND schedule_version=6)='cancelled';
  UPDATE private.rabota_prospect_inquiries SET schedule_version=7,status='active',closed_at=NULL WHERE id=inquiry;
  UPDATE private.rabota_prospects SET archived_at=now() WHERE id=customer;
  ASSERT (SELECT state FROM private.rabota_prospect_push_jobs WHERE inquiry_id=inquiry AND schedule_version=7)='cancelled';
END $$;
ROLLBACK;
\echo PASS: push schedule, Moscow time, claim once, status, revocation, sign-out, cancel and archive
