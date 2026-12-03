-- Per-employee preferences for which modules are displayed in the CRM.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE public.rabota_module_visibility (
  user_id uuid PRIMARY KEY REFERENCES public.rabota_members(user_id) ON DELETE CASCADE,
  hidden_modules text[] NOT NULL DEFAULT ARRAY[]::text[],
  revision integer NOT NULL DEFAULT 1,
  CONSTRAINT rabota_module_visibility_valid_modules CHECK (
    CASE WHEN coalesce(array_ndims(hidden_modules), 1) <> 1 THEN false ELSE
      array_position(hidden_modules, NULL) IS NULL
      AND cardinality(hidden_modules) <= 7
      AND hidden_modules <@ ARRAY['home', 'leads', 'orders', 'clients', 'payments', 'reports', 'settings']
    END
  )
);

CREATE FUNCTION private.rabota_module_visibility_next_revision()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  NEW.revision := OLD.revision + 1;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.rabota_module_visibility_next_revision() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER rabota_module_visibility_revision
  BEFORE UPDATE ON public.rabota_module_visibility
  FOR EACH ROW EXECUTE FUNCTION private.rabota_module_visibility_next_revision();

ALTER TABLE public.rabota_module_visibility ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rabota_module_visibility FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT (user_id, hidden_modules), UPDATE (hidden_modules)
  ON public.rabota_module_visibility TO authenticated;

CREATE POLICY rabota_module_visibility_self_read ON public.rabota_module_visibility
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) AND (SELECT private.rabota_my_role()) IN ('manager', 'master'));

CREATE POLICY rabota_module_visibility_owner_manage ON public.rabota_module_visibility
  FOR ALL TO authenticated
  USING ((SELECT private.rabota_my_role()) = 'owner')
  WITH CHECK (
    (SELECT private.rabota_my_role()) = 'owner'
    AND EXISTS (
      SELECT 1 FROM public.rabota_members AS member
      WHERE member.user_id = rabota_module_visibility.user_id AND member.active
        AND CASE member.role
          WHEN 'manager' THEN hidden_modules <@ ARRAY['home', 'leads', 'orders', 'clients', 'settings']
          WHEN 'master' THEN hidden_modules <@ ARRAY['orders', 'payments', 'reports', 'settings']
          ELSE false
        END
    )
  );

NOTIFY pgrst, 'reload schema';
COMMIT;

-- Roll back the frontend first. This table can stay in place to preserve saved preferences.
