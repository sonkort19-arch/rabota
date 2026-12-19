-- Opt-in contact notifications share the CRM's browser subscription and VAPID
-- credentials. Master order notifications have their own permissions and switch.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE private.rabota_prospect_devices (
  endpoint text PRIMARY KEY CHECK (length(endpoint) BETWEEN 1 AND 2048),
  subscription jsonb NOT NULL CHECK (subscription->>'endpoint' = endpoint),
  revision uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  session_id uuid NOT NULL
);
CREATE INDEX rabota_prospect_devices_user ON private.rabota_prospect_devices(user_id);
CREATE TABLE private.rabota_prospect_push_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inquiry_id uuid NOT NULL REFERENCES private.rabota_prospect_inquiries(id),
  schedule_version integer NOT NULL,
  state text NOT NULL DEFAULT 'scheduled' CHECK (state IN
    ('scheduled','processing','sent','cancelled','no_subscription','access_revoked',
     'expired_subscription','delivery_uncertain','push_rejected','dispatch_error')),
  requested_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  claimed_at timestamptz,
  finished_at timestamptz,
  sent integer NOT NULL DEFAULT 0,
  UNIQUE (inquiry_id, schedule_version)
);
CREATE INDEX rabota_prospect_jobs_pending ON private.rabota_prospect_push_jobs(state, requested_at)
  WHERE state IN ('scheduled','processing');
ALTER TABLE private.rabota_prospect_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_prospect_push_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_prospect_devices, private.rabota_prospect_push_jobs
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.rabota_prospect_push_device(p_action text, p_device jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  sid uuid;
  address text := p_device->>'endpoint';
BEGIN
  IF actor IS NULL OR private.rabota_my_role() IS NULL OR
     private.rabota_prospect_access(actor) IS NOT TRUE THEN
    RAISE EXCEPTION 'Доступ к уведомлениям закрыт' USING ERRCODE='42501';
  END IF;
  SELECT id INTO sid FROM auth.sessions
    WHERE user_id = actor AND id::text = auth.jwt()->>'session_id';
  IF sid IS NULL THEN
    RAISE EXCEPTION 'Войдите в CRM повторно' USING ERRCODE='42501';
  END IF;
  IF p_action='enable' THEN
    IF address IS NULL OR length(address)>2048 OR
       address !~ '^https://(fcm[.]googleapis[.]com|updates[.]push[.]services[.]mozilla[.]com|[a-z0-9.-]+[.]push[.]apple[.]com)/[^[:space:]#]+$' OR
       coalesce(p_device#>>'{keys,p256dh}','') !~ '^[A-Za-z0-9_-]{80,100}={0,2}$' OR
       coalesce(p_device#>>'{keys,auth}','') !~ '^[A-Za-z0-9_-]{20,40}={0,2}$' THEN
      RAISE EXCEPTION 'Подписка устройства не поддерживается' USING ERRCODE='22023';
    END IF;
    INSERT INTO private.rabota_prospect_devices(endpoint,subscription,user_id,session_id)
      VALUES (address, jsonb_build_object('endpoint',address,'keys',jsonb_build_object(
        'p256dh',p_device#>>'{keys,p256dh}','auth',p_device#>>'{keys,auth}')), actor, sid)
      ON CONFLICT (endpoint) DO UPDATE SET subscription=excluded.subscription,
        user_id=actor, session_id=sid, revision=gen_random_uuid();
  ELSIF p_action='disable' THEN
    DELETE FROM private.rabota_prospect_devices
      WHERE endpoint=address AND user_id=actor AND session_id=sid;
  ELSIF p_action IS DISTINCT FROM 'status' THEN
    RAISE EXCEPTION 'Неизвестная операция' USING ERRCODE='22023';
  END IF;
  RETURN EXISTS (SELECT 1 FROM private.rabota_prospect_devices
    WHERE endpoint=address AND user_id=actor AND session_id=sid);
END $$;

CREATE FUNCTION public.rabota_prospect_push_device(p_action text, p_device jsonb)
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.rabota_prospect_push_device(p_action,p_device)
$$;
REVOKE ALL ON FUNCTION private.rabota_prospect_push_device(text,jsonb),
  public.rabota_prospect_push_device(text,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.rabota_prospect_push_device(text,jsonb),
  public.rabota_prospect_push_device(text,jsonb) TO authenticated;

-- Recompute from the current schedule when the job is due and again just before
-- sending. A day without a time belongs in full to a client who promised to call.
CREATE FUNCTION private.rabota_prospect_push_at(p_mode text,p_date date,p_time time)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT ((p_date + CASE WHEN p_mode='client' AND p_time IS NULL THEN 1 ELSE 0 END)
    + coalesce(p_time, (SELECT (settings->>'start')::time
         FROM private.rabota_business_settings_versions
         WHERE section='schedule' ORDER BY revision DESC LIMIT 1))) AT TIME ZONE 'Europe/Moscow'
$$;

CREATE FUNCTION private.rabota_prospect_schedule_push()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME='rabota_prospects' THEN
    UPDATE private.rabota_prospect_push_jobs j SET state='cancelled',finished_at=clock_timestamp()
      FROM private.rabota_prospect_inquiries i WHERE i.prospect_id=NEW.id AND j.inquiry_id=i.id
        AND j.state IN ('scheduled','processing');
    RETURN NEW;
  END IF;
  UPDATE private.rabota_prospect_push_jobs SET state='cancelled',finished_at=clock_timestamp()
    WHERE inquiry_id=NEW.id AND state IN ('scheduled','processing')
      AND (NEW.status<>'active' OR schedule_version<>NEW.schedule_version);
  IF NEW.status='active' THEN
    INSERT INTO private.rabota_prospect_push_jobs(inquiry_id,schedule_version)
      VALUES (NEW.id, NEW.schedule_version) ON CONFLICT (inquiry_id,schedule_version) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_prospect_schedule_push
  AFTER INSERT OR UPDATE OF schedule_version,status ON private.rabota_prospect_inquiries
  FOR EACH ROW EXECUTE FUNCTION private.rabota_prospect_schedule_push();
CREATE TRIGGER rabota_prospect_archive_push
  AFTER UPDATE OF archived_at ON private.rabota_prospects
  FOR EACH ROW WHEN (NEW.archived_at IS NOT NULL)
  EXECUTE FUNCTION private.rabota_prospect_schedule_push();
INSERT INTO private.rabota_prospect_push_jobs(inquiry_id,schedule_version)
  SELECT i.id,i.schedule_version FROM private.rabota_prospect_inquiries i
    JOIN private.rabota_prospects p ON p.id=i.prospect_id
  WHERE i.status='active' AND p.archived_at IS NULL;

-- Only the service-role Edge worker may claim a job. Claiming is irreversible:
-- a crash after a provider accepted a push must never lead to a duplicate.
CREATE FUNCTION private.rabota_prospect_delivery(p_job uuid,p_action text,p_device uuid,p_result text,p_sent integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  job private.rabota_prospect_push_jobs%ROWTYPE;
  contact private.rabota_prospect_inquiries%ROWTYPE;
  devices jsonb;
  reason text;
BEGIN
  SELECT * INTO job FROM private.rabota_prospect_push_jobs WHERE id=p_job FOR UPDATE;
  IF NOT FOUND OR job.state <> (CASE WHEN p_action='claim' THEN 'scheduled' ELSE 'processing' END) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO contact FROM private.rabota_prospect_inquiries WHERE id=job.inquiry_id;
  IF p_action='finish' THEN
    IF p_result NOT IN ('sent','expired_subscription','push_rejected','delivery_uncertain','dispatch_error')
       OR p_sent NOT BETWEEN 0 AND 100 OR (p_sent>0) IS DISTINCT FROM (p_result='sent') THEN
      RAISE EXCEPTION 'Invalid delivery result';
    END IF;
    UPDATE private.rabota_prospect_push_jobs SET state=p_result, sent=p_sent, finished_at=clock_timestamp()
      WHERE id=p_job;
    RETURN 'true'::jsonb;
  ELSIF p_action='expire' THEN
    DELETE FROM private.rabota_prospect_devices WHERE user_id=contact.created_by AND revision=p_device;
    RETURN 'true'::jsonb;
  ELSIF p_action IS NULL OR p_action NOT IN ('claim','verify') THEN
    RETURN NULL;
  END IF;

  IF contact.status IS DISTINCT FROM 'active' OR contact.schedule_version<>job.schedule_version OR
     NOT EXISTS (SELECT 1 FROM private.rabota_prospects WHERE id=contact.prospect_id AND archived_at IS NULL) THEN
    reason := 'cancelled';
  ELSIF private.rabota_prospect_access(contact.created_by) IS NOT TRUE THEN
    reason := 'access_revoked';
  ELSIF private.rabota_prospect_push_at(contact.mode,contact.next_date,contact.next_time) > clock_timestamp() THEN
    RETURN NULL;
  ELSE
    SELECT jsonb_agg(device) INTO devices FROM (
      SELECT d.revision, d.endpoint, d.subscription
      FROM private.rabota_prospect_devices d
        JOIN auth.sessions s ON s.id=d.session_id AND s.user_id=d.user_id
        JOIN public.rabota_members m ON m.user_id=d.user_id
      WHERE d.user_id=contact.created_by AND
        (m.staff_sessions_revoked_at IS NULL OR s.created_at>m.staff_sessions_revoked_at)
        AND (p_action='claim' OR d.revision=p_device)
      LIMIT 100
    ) device;
    IF p_action='verify' THEN RETURN to_jsonb(devices IS NOT NULL); END IF;
    IF devices IS NULL THEN reason := 'no_subscription'; END IF;
  END IF;

  IF reason IS NOT NULL THEN
    UPDATE private.rabota_prospect_push_jobs SET state=reason, finished_at=clock_timestamp() WHERE id=p_job;
    RETURN NULL;
  END IF;
  UPDATE private.rabota_prospect_push_jobs SET state='processing', claimed_at=clock_timestamp() WHERE id=p_job;
  RETURN jsonb_build_object('prospect_id',contact.prospect_id,'devices',devices);
END $$;
CREATE FUNCTION public.rabota_prospect_delivery(p_job uuid,p_action text,p_device uuid DEFAULT NULL,
  p_result text DEFAULT NULL,p_sent integer DEFAULT 0)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.rabota_prospect_delivery(p_job,p_action,p_device,p_result,p_sent)
$$;
REVOKE ALL ON FUNCTION private.rabota_prospect_delivery(uuid,text,uuid,text,integer),
  public.rabota_prospect_delivery(uuid,text,uuid,text,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.rabota_prospect_delivery(uuid,text,uuid,text,integer),
  public.rabota_prospect_delivery(uuid,text,uuid,text,integer) TO service_role;

-- Cron retries only an unclaimed webhook. Authorization and subscription are
-- checked again at the provider boundary. Never store secrets in cron.job.
CREATE FUNCTION private.rabota_prospect_push_tick()
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  due record;
  hook text;
  stop_reason text;
BEGIN
  DELETE FROM private.rabota_prospect_devices d
    WHERE NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.id=d.session_id AND s.user_id=d.user_id)
       OR private.rabota_prospect_access(d.user_id) IS NOT TRUE;
  UPDATE private.rabota_prospect_push_jobs SET state='delivery_uncertain', finished_at=clock_timestamp()
    WHERE state='processing' AND claimed_at < now() - interval '5 minutes';
  FOR due IN
    SELECT j.id,j.attempts,i.created_by FROM private.rabota_prospect_push_jobs j
      JOIN private.rabota_prospect_inquiries i ON i.id=j.inquiry_id
      JOIN private.rabota_prospects p ON p.id=i.prospect_id
    WHERE j.state='scheduled' AND (j.requested_at IS NULL OR j.requested_at<now()-interval '90 seconds')
      AND i.status='active' AND p.archived_at IS NULL AND j.schedule_version=i.schedule_version
      AND i.next_date <= (now() AT TIME ZONE 'Europe/Moscow')::date
      AND private.rabota_prospect_push_at(i.mode,i.next_date,i.next_time)<=now()
    ORDER BY j.requested_at NULLS FIRST, i.next_date, i.next_time, j.id
    LIMIT 100 FOR UPDATE OF j SKIP LOCKED
  LOOP
    stop_reason := CASE
      WHEN private.rabota_prospect_access(due.created_by) IS NOT TRUE THEN 'access_revoked'
      WHEN NOT EXISTS (SELECT FROM private.rabota_prospect_devices WHERE user_id=due.created_by) THEN 'no_subscription'
      WHEN due.attempts>=3 THEN 'dispatch_error' END;
    IF stop_reason IS NOT NULL THEN
      UPDATE private.rabota_prospect_push_jobs SET state=stop_reason, finished_at=clock_timestamp() WHERE id=due.id;
      CONTINUE;
    END IF;
    IF hook IS NULL THEN
      hook := nullif(public.rabota_internal_push_secrets()->>'webhook_secret','');
      IF hook IS NULL THEN RAISE EXCEPTION 'Push webhook unavailable'; END IF;
    END IF;
    PERFORM net.http_post(
      url := 'https://yedzfmibceboncrytbqz.supabase.co/functions/v1/rabota-push',
      headers := jsonb_build_object('Content-Type','application/json','x-rabota-hook',hook),
      body := jsonb_build_object('action','prospect','job_id',due.id),timeout_milliseconds := 20000);
    UPDATE private.rabota_prospect_push_jobs SET attempts=attempts+1,requested_at=clock_timestamp() WHERE id=due.id;
  END LOOP;
END $$;

-- Deliberately separate activation. Restoring a test database must not initiate
-- network traffic. Run in the target database only after deploying the worker.
CREATE FUNCTION private.rabota_enable_prospect_push()
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_extension WHERE extname='pg_cron') OR
     NOT EXISTS (SELECT FROM pg_extension WHERE extname='pg_net') OR
     NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('private.rabota_push_new_assignment()')
       AND prosrc LIKE '%yedzfmibceboncrytbqz.supabase.co/functions/v1/rabota-push%') THEN
    RAISE EXCEPTION 'Verify Rabota Push target, pg_cron and pg_net';
  END IF;
  PERFORM cron.schedule('rabota-prospect-push','* * * * *','SELECT private.rabota_prospect_push_tick()');
END $$;
REVOKE ALL ON FUNCTION private.rabota_prospect_push_at(text,date,time),
  private.rabota_prospect_schedule_push(), private.rabota_prospect_push_tick(),
  private.rabota_enable_prospect_push() FROM PUBLIC, anon, authenticated, service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
