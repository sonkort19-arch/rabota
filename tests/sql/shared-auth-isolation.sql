-- Run on an isolated synthetic database ONLY, where the profiles objects are absent.
-- Execute with psql -v ON_ERROR_STOP=1. The fixture and changes are rolled back.
-- Do not run against production.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
CREATE TABLE public.profiles (
 id uuid PRIMARY KEY,
 full_name text NOT NULL DEFAULT 'Сотрудник',
 role text NOT NULL DEFAULT 'master',
 is_active boolean NOT NULL DEFAULT true
);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.profiles TO authenticated;
GRANT UPDATE(full_name) ON public.profiles TO authenticated;
CREATE FUNCTION private.is_active_user(p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=p_user_id AND p.is_active);
$$;
CREATE FUNCTION private.is_app_admin(p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=p_user_id AND p.is_active AND p.role IN ('owner','admin'));
$$;
GRANT USAGE ON SCHEMA private TO authenticated;
GRANT EXECUTE ON FUNCTION private.is_active_user(uuid),private.is_app_admin(uuid) TO authenticated;
CREATE POLICY profiles_select ON public.profiles FOR SELECT TO authenticated
 USING (is_active OR id=(SELECT auth.uid()) OR private.is_app_admin((SELECT auth.uid())));
CREATE POLICY profiles_update_self ON public.profiles FOR UPDATE TO authenticated
 USING (id=(SELECT auth.uid()) AND private.is_active_user((SELECT auth.uid()))) WITH CHECK (id=(SELECT auth.uid()));
CREATE TEMP TABLE signup_fixture(id uuid PRIMARY KEY,raw_user_meta_data jsonb);
CREATE FUNCTION public.handle_new_user() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN INSERT INTO public.profiles(id,full_name) VALUES(new.id,coalesce(nullif(new.raw_user_meta_data->>'full_name',''),'Сотрудник')); RETURN new; END $$;
CREATE TRIGGER signup_fixture_trigger AFTER INSERT ON signup_fixture FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO public.profiles(id,full_name,role,is_active) VALUES
 ('00000000-0000-4000-8000-000000000001','Test owner','owner',true),
 ('00000000-0000-4000-8000-000000000002','Test existing master','master',true);
ALTER TABLE public.profiles ALTER COLUMN is_active SET DEFAULT false;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  INSERT INTO public.profiles (id, full_name, is_active)
  VALUES (new.id, coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), 'Сотрудник'), false);
  RETURN new;
END;
$function$;

ALTER POLICY profiles_select ON public.profiles
USING (
  id = (SELECT auth.uid())
  OR ((SELECT private.is_active_user((SELECT auth.uid()))) AND is_active = true)
  OR (SELECT private.is_app_admin((SELECT auth.uid())))
);

INSERT INTO signup_fixture VALUES ('00000000-0000-4000-8000-000000000003','{"full_name":"Test new manager","is_active":true,"role":"owner"}');
DO $$ BEGIN
 IF (SELECT count(*) FROM public.profiles WHERE is_active) <> 2 THEN RAISE EXCEPTION 'Existing active profile changed or signup active'; END IF;
 IF NOT EXISTS (SELECT FROM public.profiles WHERE id='00000000-0000-4000-8000-000000000003' AND NOT is_active AND role='master') THEN RAISE EXCEPTION 'New profile improperly activated'; END IF;
END $$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
SELECT set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
DO $$ DECLARE changed integer; BEGIN
 IF auth.uid() IS DISTINCT FROM '00000000-0000-4000-8000-000000000003'::uuid THEN RAISE EXCEPTION 'Test JWT mismatch'; END IF;
 IF (SELECT count(*) FROM public.profiles)<>1 THEN RAISE EXCEPTION 'Inactive user sees other profiles'; END IF;
 UPDATE public.profiles SET full_name='Unexpected update' WHERE id=auth.uid(); GET DIAGNOSTICS changed=ROW_COUNT;
 IF changed<>0 THEN RAISE EXCEPTION 'Inactive profile writable'; END IF;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
SELECT set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
DO $$ BEGIN IF (SELECT count(*) FROM public.profiles)<>2 THEN RAISE EXCEPTION 'Existing master access changed'; END IF; END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
SELECT set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
DO $$ BEGIN IF (SELECT count(*) FROM public.profiles)<>3 THEN RAISE EXCEPTION 'Existing admin cannot view pending profile'; END IF; END $$;
RESET ROLE;
ROLLBACK;
SELECT 'passed: default deny, metadata spoofing, own profile only, no inactive update, active master, active owner; rolled back' AS result;
