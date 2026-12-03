-- Allow employees to see optional sections while preserving the original role policies.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.rabota_module_visibility
  ADD COLUMN shown_modules text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD CONSTRAINT rabota_module_visibility_valid_shown_modules CHECK (
    CASE WHEN coalesce(array_ndims(shown_modules), 1) <> 1 THEN false ELSE
      array_position(shown_modules, NULL) IS NULL
      AND cardinality(shown_modules) <= 8
      AND shown_modules <@ ARRAY['home', 'leads', 'clients', 'expenses', 'payments', 'reports', 'growth', 'ai']
    END
  );

GRANT INSERT (shown_modules), UPDATE (shown_modules)
  ON public.rabota_module_visibility TO authenticated;

ALTER POLICY rabota_module_visibility_owner_manage ON public.rabota_module_visibility
  WITH CHECK (
    (SELECT private.rabota_my_role()) = 'owner'
    AND EXISTS (
      SELECT 1 FROM public.rabota_members AS member
      WHERE member.user_id = rabota_module_visibility.user_id AND member.active
        AND CASE member.role
          WHEN 'manager' THEN
            hidden_modules <@ ARRAY['home', 'leads', 'orders', 'clients', 'settings']
            AND shown_modules <@ ARRAY['expenses', 'payments', 'reports', 'growth', 'ai']
          WHEN 'master' THEN
            hidden_modules <@ ARRAY['orders', 'payments', 'reports', 'settings']
            AND shown_modules <@ ARRAY['home', 'leads', 'clients', 'expenses', 'growth', 'ai']
          ELSE false
        END
    )
  );

NOTIFY pgrst, 'reload schema';
COMMIT;

-- For an application rollback, retain the column so optional preferences can be restored.
