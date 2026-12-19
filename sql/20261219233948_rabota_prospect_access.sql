-- Keep the retired key for outstanding invitations and for the previous shell
-- during rollout. It never grants access to the new module.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

ALTER TABLE public.rabota_module_visibility
  DROP CONSTRAINT rabota_module_visibility_valid_modules,
  DROP CONSTRAINT rabota_module_visibility_valid_shown_modules,
  ADD CONSTRAINT rabota_module_visibility_valid_modules CHECK (
    CASE WHEN coalesce(array_ndims(hidden_modules),1) <> 1 THEN false ELSE
      array_position(hidden_modules,NULL) IS NULL AND cardinality(hidden_modules)<=9
      AND hidden_modules <@ ARRAY['home','leads','orders','clients','payments','reports','settings','salary','prospects']
    END),
  ADD CONSTRAINT rabota_module_visibility_valid_shown_modules CHECK (
    CASE WHEN coalesce(array_ndims(shown_modules),1) <> 1 THEN false ELSE
      array_position(shown_modules,NULL) IS NULL AND cardinality(shown_modules)<=9
      AND shown_modules <@ ARRAY['home','leads','clients','expenses','payments','reports','growth','ai','prospects']
    END);

CREATE OR REPLACE FUNCTION private.rabota_staff_allowed_modules(p_role text,p_shown boolean)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path=''
RETURN CASE p_role
  WHEN 'manager' THEN CASE WHEN p_shown THEN ARRAY['expenses','payments','reports','growth','ai']
    ELSE ARRAY['home','leads','orders','clients','settings','prospects'] END
  WHEN 'master' THEN CASE WHEN p_shown THEN ARRAY['home','leads','clients','expenses','growth','ai','prospects']
    ELSE ARRAY['orders','payments','reports','settings'] END
  WHEN 'helper' THEN CASE WHEN p_shown THEN ARRAY[]::text[] ELSE ARRAY['home','orders','salary','settings'] END
  ELSE ARRAY[]::text[]
END;

ALTER POLICY rabota_module_visibility_owner_manage ON public.rabota_module_visibility
  WITH CHECK (
    (SELECT private.rabota_my_role())='owner' AND EXISTS (
      SELECT 1 FROM public.rabota_members m
      WHERE m.user_id=rabota_module_visibility.user_id AND m.active
        AND CASE m.role
          WHEN 'manager' THEN hidden_modules <@ ARRAY['home','leads','orders','clients','settings','prospects']
            AND shown_modules <@ ARRAY['expenses','payments','reports','growth','ai']
          WHEN 'master' THEN hidden_modules <@ ARRAY['orders','payments','reports','settings']
            AND shown_modules <@ ARRAY['home','leads','clients','expenses','growth','ai','prospects']
          ELSE false END
    )
  );

-- Internal predicate used by guarded RPCs and by the push worker for its recipient.
-- For an authenticated actor also enforce the CRM session revocation boundary.
CREATE FUNCTION private.rabota_prospect_access(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM public.rabota_members m
    LEFT JOIN public.rabota_module_visibility v ON v.user_id=m.user_id
    WHERE m.user_id=p_user_id AND m.active AND m.blocked_at IS NULL AND m.archived_at IS NULL
      AND (m.user_id IS DISTINCT FROM (SELECT auth.uid()) OR m.role=(SELECT private.rabota_my_role()))
      AND CASE m.role
        WHEN 'owner' THEN true
        WHEN 'manager' THEN NOT coalesce('prospects'=ANY(v.hidden_modules),false)
        WHEN 'master' THEN coalesce('prospects'=ANY(v.shown_modules),false)
        ELSE false END
  )
$$;
REVOKE ALL ON FUNCTION private.rabota_prospect_access(uuid) FROM PUBLIC, anon, authenticated, service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
