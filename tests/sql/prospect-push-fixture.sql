-- Only loaded in the disposable cluster by tests/prospects-local.sh.
CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL,created_at timestamptz DEFAULT now());
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE
RETURN jsonb_build_object('session_id',current_setting('request.jwt.claim.session_id',true));
CREATE TABLE private.rabota_business_settings_versions(section text,revision integer,settings jsonb);
INSERT INTO private.rabota_business_settings_versions VALUES ('schedule',1,'{"start":"10:00"}');
CREATE SCHEMA net;
CREATE TABLE net.requests(payload jsonb);
CREATE FUNCTION net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer)
RETURNS bigint LANGUAGE plpgsql AS $$
BEGIN
  ASSERT headers->>'x-rabota-hook'='fixture';
  ASSERT body->>'action'='prospect';
  ASSERT body-ARRAY['action','job_id']='{}'::jsonb;
  INSERT INTO net.requests VALUES(body);
  RETURN 1;
END $$;
CREATE FUNCTION public.rabota_internal_push_secrets()
RETURNS jsonb LANGUAGE sql RETURN '{"webhook_secret":"fixture"}'::jsonb;
