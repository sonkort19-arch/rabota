-- Candidate for shared production Auth, not automatically applied.
-- Existing profile rows, orders, financial operations and credentials are untouched.
-- Requires verified backup/restore and regression of the second application first.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.handle_new_user()'::regprocedure))
       IS DISTINCT FROM 'fb55400368524f734aab79d1852f4ff6'
     OR md5(pg_get_functiondef('private.is_active_user(uuid)'::regprocedure))
       IS DISTINCT FROM 'd4102721f9b6a7124779a0acdff9ca11'
     OR (SELECT pg_get_expr(d.adbin,d.adrelid)
           FROM pg_attrdef d JOIN pg_attribute a
             ON a.attrelid=d.adrelid AND a.attnum=d.adnum
          WHERE d.adrelid='public.profiles'::regclass AND a.attname='is_active')
       IS DISTINCT FROM 'true'
     OR NOT EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgrelid='auth.users'::regclass AND tgname='on_auth_user_created'
          AND tgfoid='public.handle_new_user()'::regprocedure
          AND tgenabled='O' AND NOT tgisinternal)
     OR NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname='public' AND tablename='profiles'
          AND policyname='profiles_select' AND cmd='SELECT')
  THEN
    RAISE EXCEPTION 'Shared Auth catalog has drifted: review before applying';
  END IF;
END;
$guard$;

-- BEGIN TESTED CHANGE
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
-- END TESTED CHANGE
COMMIT;
