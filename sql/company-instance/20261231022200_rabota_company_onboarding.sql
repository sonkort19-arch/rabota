-- Only for a NEW, empty, independent Supabase project, never the main CRM.
-- See COMPANY_WORKSPACES.md. The operator supplies a digest, never the key.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
LOCK TABLE public.rabota_members, public.rabota_orders IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE t regclass; has_data boolean;
BEGIN
  IF EXISTS (SELECT FROM auth.users) OR EXISTS (SELECT FROM auth.sessions) OR
     to_regprocedure('private.rabota_staff_session_valid(timestamp with time zone)') IS NULL THEN
    RAISE EXCEPTION 'A fresh project with the current staff schema is required';
  END IF;
  IF EXISTS(SELECT FROM unnest(ARRAY['anon','authenticated']) r WHERE
      has_any_column_privilege(r,'public.rabota_members','INSERT') OR
      has_any_column_privilege(r,'public.rabota_members','UPDATE') OR
      has_table_privilege(r,'public.rabota_members','DELETE')) THEN
    RAISE EXCEPTION 'Membership must be managed only by guarded RPCs';
  END IF;
  FOR t IN SELECT c.oid::regclass FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('public','private') AND c.relkind IN ('r','p')
      AND c.relname ~ '^rabota_' AND c.relname NOT IN
      ('rabota_payment_gate','rabota_access_keys','rabota_payment_categories','rabota_business_settings_versions')
  LOOP
    EXECUTE format('SELECT EXISTS(SELECT FROM %s)',t) INTO has_data;
    IF has_data THEN RAISE EXCEPTION 'Company database contains records in %',t; END IF;
  END LOOP;
END $$;

CREATE TABLE private.rabota_company (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  origin text NOT NULL CHECK (origin ~ '^https://[a-z0-9-]+([.][a-z0-9-]+)+$'
    AND origin NOT IN ('https://rabota-rust.vercel.app','https://rabota-sonkort19-6069s-projects.vercel.app')),
  project_ref text NOT NULL CHECK (project_ref ~ '^[a-z]{20}$' AND project_ref <> 'yedzfmibceboncrytbqz'),
  control_hash bytea NOT NULL CHECK (octet_length(control_hash)=32),
  name text, email text, invite_hash bytea, expires_at timestamptz,
  owner_id uuid UNIQUE REFERENCES public.rabota_members(user_id), activated_at timestamptz,
  revision integer NOT NULL DEFAULT 0, last_operation uuid, last_request bytea,
  CHECK ((owner_id IS NULL) = (activated_at IS NULL)),
  CHECK ((invite_hash IS NULL) = (expires_at IS NULL)),
  CHECK (owner_id IS NULL OR invite_hash IS NULL),
  CHECK ((name IS NULL) = (email IS NULL)),
  CHECK ((name IS NULL) = (owner_id IS NULL AND invite_hash IS NULL))
);
ALTER TABLE private.rabota_company ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_company FROM PUBLIC, anon, authenticated;
INSERT INTO private.rabota_company(origin,project_ref,control_hash)
VALUES (current_setting('rabota.company_origin'),current_setting('rabota.company_ref'),
        decode(current_setting('rabota.company_control_hash'),'hex'));

-- A pending registration must not populate an unassigned workspace. There is
-- exactly one bootstrap path, and the bound owner cannot be replaced by an RPC.
CREATE UNIQUE INDEX rabota_one_company_owner ON public.rabota_members(role) WHERE role='owner';
CREATE FUNCTION private.rabota_company_member_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF TG_OP='UPDATE' AND (OLD.role='owner') IS DISTINCT FROM (NEW.role='owner') THEN
    RAISE EXCEPTION 'Company role is fixed' USING ERRCODE='42501';
  END IF;
  IF TG_OP='INSERT' AND NEW.role<>'owner' AND
    NOT EXISTS (SELECT FROM private.rabota_company WHERE owner_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Company not activated' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.rabota_company_member_guard() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER rabota_company_guard BEFORE INSERT OR UPDATE OF role ON public.rabota_members
  FOR EACH ROW EXECUTE FUNCTION private.rabota_company_member_guard();

-- The control credential is random per project. It can only administer the
-- initial invitation and the display name. No user JWT or service role is shared.
CREATE FUNCTION private.rabota_company_admin_v1(p_origin text,p_action text,p_revision integer,
  p_operation uuid,p_name text,p_email text,p_proof text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  key_text text := current_setting('request.headers',true)::jsonb->>'x-rabota-control';
  c private.rabota_company%ROWTYPE;
  fingerprint bytea;
  clean_name text := btrim(p_name);
  clean_email text := lower(btrim(p_email));
BEGIN
  IF key_text IS NULL OR key_text !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
  END IF;
  SELECT * INTO c FROM private.rabota_company
    WHERE origin=p_origin AND control_hash=sha256(convert_to(key_text,'UTF8')) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501'; END IF;
  IF p_action IS NULL OR p_action NOT IN ('read','invite','revoke','rename') THEN
    RAISE EXCEPTION 'Invalid action' USING ERRCODE='22023';
  END IF;
  IF p_action<>'read' THEN
    IF p_operation IS NULL OR p_revision IS NULL THEN
      RAISE EXCEPTION 'Missing operation' USING ERRCODE='22023';
    END IF;
    fingerprint := sha256(convert_to(jsonb_build_array(p_action,p_revision,clean_name,clean_email,p_proof)::text,'UTF8'));
    IF c.last_operation=p_operation THEN
      IF c.last_request IS DISTINCT FROM fingerprint OR c.revision<>p_revision+1 OR
         (p_action='invite' AND c.expires_at<=clock_timestamp()) THEN
        RAISE EXCEPTION 'Operation changed' USING ERRCODE='PT409';
      END IF;
    ELSE
      IF c.revision<>p_revision OR (p_action='rename')<>(c.owner_id IS NOT NULL) OR
        (p_action='revoke' AND c.invite_hash IS NULL) THEN
        RAISE EXCEPTION 'Company changed' USING ERRCODE='PT409';
      END IF;
      IF p_action IN ('invite','rename') AND (clean_name IS NULL OR length(clean_name) NOT BETWEEN 1 AND 80
           OR clean_name ~ '[[:cntrl:]]') THEN
        RAISE EXCEPTION 'Invalid name' USING ERRCODE='22023';
      END IF;
      IF p_action='invite' AND (clean_email IS NULL OR length(clean_email)>254 OR
          clean_email !~ '^[^@[:space:][:cntrl:]]+@[^@[:space:][:cntrl:]]+[.][^@[:space:][:cntrl:]]+$'
          OR clean_email LIKE '%@staff.rabota.invalid' OR p_proof IS NULL OR p_proof !~ '^[0-9a-f]{64}$') THEN
        RAISE EXCEPTION 'Invalid invitation' USING ERRCODE='22023';
      END IF;
      UPDATE private.rabota_company SET
        name=CASE WHEN p_action<>'revoke' THEN clean_name END,
        email=CASE WHEN p_action='invite' THEN clean_email WHEN p_action='rename' THEN c.email END,
        invite_hash=CASE WHEN p_action='invite' THEN sha256(convert_to(p_proof,'UTF8')) END,
        expires_at=CASE WHEN p_action='invite' THEN clock_timestamp()+interval '72 hours' END,
        last_operation=p_operation,last_request=fingerprint,revision=c.revision+1
        WHERE singleton RETURNING * INTO c;
    END IF;
  END IF;
  RETURN jsonb_build_object('origin',c.origin,'name',c.name,'email',c.email,'revision',c.revision,
    'expires_at',c.expires_at,'status',CASE WHEN c.owner_id IS NOT NULL THEN 'active'
      WHEN c.invite_hash IS NULL THEN 'free' WHEN c.expires_at<=clock_timestamp() THEN 'expired' ELSE 'pending' END);
END $$;

CREATE FUNCTION private.rabota_company_claim_v1(p_proof text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid := auth.uid();
  c private.rabota_company%ROWTYPE;
  verified text;
  ts timestamptz;
BEGIN
  IF actor IS NULL OR private.rabota_staff_session_valid(NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
  END IF;
  IF p_proof IS NULL OR p_proof !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid invitation' USING ERRCODE='22023';
  END IF;
  SELECT * INTO c FROM private.rabota_company
    WHERE invite_hash=sha256(convert_to(p_proof,'UTF8')) AND owner_id IS NULL FOR UPDATE;
  IF NOT FOUND OR c.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'Invalid invitation' USING ERRCODE='22023';
  END IF;
  SELECT lower(btrim(email)) INTO verified FROM auth.users
    WHERE id=actor AND email_confirmed_at IS NOT NULL FOR SHARE;
  IF verified IS DISTINCT FROM c.email OR (auth.jwt()->>'iss') IS DISTINCT FROM
    ('https://'||c.project_ref||'.supabase.co/auth/v1') OR
    EXISTS (SELECT FROM auth.users WHERE id<>actor AND email_confirmed_at IS NOT NULL AND lower(btrim(email))=c.email)
    OR EXISTS (SELECT FROM public.rabota_members) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
  END IF;
  ts := clock_timestamp();
  INSERT INTO public.rabota_members(user_id,role,active,master_name,email,activated_at)
    VALUES (actor,'owner',true,'',verified,ts);
  INSERT INTO private.rabota_staff_audit(member_user_id,actor_id,action,changes)
    VALUES (actor,actor,'activated','{"role":"owner","source":"company"}');
  UPDATE private.rabota_company SET owner_id=actor,activated_at=ts,invite_hash=NULL,expires_at=NULL,
    last_operation=NULL,last_request=NULL,revision=c.revision+1 WHERE singleton;
  RETURN jsonb_build_object('user_id',actor,'role','owner','active',true);
END $$;

CREATE FUNCTION public.rabota_company_admin_v1(p_origin text,p_action text,p_revision integer,
  p_operation uuid,p_name text,p_email text,p_proof text) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_company_admin_v1(p_origin,p_action,p_revision,p_operation,p_name,p_email,p_proof);
CREATE FUNCTION public.rabota_company_claim_v1(p_proof text) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_company_claim_v1(p_proof);

REVOKE ALL ON FUNCTION private.rabota_company_admin_v1(text,text,integer,uuid,text,text,text),
  public.rabota_company_admin_v1(text,text,integer,uuid,text,text,text),
  private.rabota_company_claim_v1(text), public.rabota_company_claim_v1(text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.rabota_company_admin_v1(text,text,integer,uuid,text,text,text),
  public.rabota_company_admin_v1(text,text,integer,uuid,text,text,text) TO anon;
GRANT EXECUTE ON FUNCTION private.rabota_company_claim_v1(text),public.rabota_company_claim_v1(text) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
