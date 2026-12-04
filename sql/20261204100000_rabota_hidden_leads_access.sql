-- Enforce the existing owner-managed visibility of the independent sales data.
-- The original role policies still control all access to this table.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE POLICY rabota_leads_visible_to_employee ON public.rabota_leads
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    (SELECT private.rabota_my_role()) = 'owner'
    OR NOT EXISTS (
      SELECT 1
      FROM public.rabota_module_visibility AS visibility
      WHERE visibility.user_id = (SELECT auth.uid())
        AND 'leads' = ANY(visibility.hidden_modules)
    )
  );
-- For an ALL policy, PostgreSQL reuses USING as WITH CHECK when omitted.

COMMIT;

-- Rollback: DROP POLICY rabota_leads_visible_to_employee ON public.rabota_leads;
