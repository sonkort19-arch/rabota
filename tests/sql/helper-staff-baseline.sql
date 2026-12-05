-- Only for the disposable payroll integration cluster.
\set ON_ERROR_STOP on
ALTER TABLE public.rabota_members ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE public.rabota_members ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.rabota_members ADD CONSTRAINT rabota_members_role_check CHECK(role IN ('owner','manager','master'));
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY,user_id uuid,created_at timestamptz);
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE
 AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
CREATE TABLE IF NOT EXISTS public.rabota_push_subscriptions(endpoint text PRIMARY KEY,user_id uuid,subscription jsonb,active boolean DEFAULT true,updated_at timestamptz DEFAULT now());
CREATE OR REPLACE FUNCTION private.rabota_link_master() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$ BEGIN RETURN NEW; END $$;
DROP TRIGGER IF EXISTS rabota_link_master_trigger ON public.rabota_orders;
CREATE TRIGGER rabota_link_master_trigger BEFORE INSERT OR UPDATE ON public.rabota_orders FOR EACH ROW EXECUTE FUNCTION private.rabota_link_master();
ALTER TABLE public.rabota_members ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.rabota_members TO authenticated;
CREATE POLICY synthetic_helper_member_read ON public.rabota_members FOR SELECT TO authenticated
 USING (user_id=auth.uid() OR private.rabota_my_role()='owner');
-- The synthetic accounting baseline did not install RLS on every stub table.
-- The real staff access migration requires it before installing its restrictive policies.
DO $$ DECLARE t record; BEGIN
 FOR t IN SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace
  AND relname LIKE 'rabota\_%' AND relkind IN ('r','p') AND NOT relrowsecurity LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t.relname);
 END LOOP;
END $$;
\ir ../../sql/20261203225100_rabota_module_visibility.sql
\ir ../../sql/20261203231548_rabota_optional_module_visibility.sql
