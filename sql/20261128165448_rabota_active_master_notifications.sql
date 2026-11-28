-- Match the CRM's master-only notification interface at the database boundary.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE public.rabota_order_notifications IN ACCESS EXCLUSIVE MODE;
DO $preflight$
DECLARE
  v_table constant regclass := 'public.rabota_order_notifications'::regclass;
  v_recipient constant text := '(recipient_id = ( SELECT auth.uid() AS uid))';
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid = v_table)
    OR (SELECT count(*) <> 2 OR count(*) FILTER (
      WHERE polpermissive
        AND polroles = ARRAY['authenticated'::regrole::oid]
        AND pg_catalog.pg_get_expr(polqual, polrelid) = v_recipient
        AND (
          (polname = 'rabota_order_notifications_self_read' AND polcmd = 'r' AND polwithcheck IS NULL)
          OR (polname = 'rabota_order_notifications_self_mark_read' AND polcmd = 'w'
            AND pg_catalog.pg_get_expr(polwithcheck, polrelid) = v_recipient)
        )
      ) <> 2
      FROM pg_catalog.pg_policy WHERE polrelid = v_table) THEN
    RAISE EXCEPTION 'Unexpected order notification policies. Review the current database before installation.';
  END IF;
END;
$preflight$;

ALTER POLICY rabota_order_notifications_self_read ON public.rabota_order_notifications
  USING (
    recipient_id = (SELECT auth.uid())
    AND (SELECT private.rabota_my_role()) = 'master'
  );

ALTER POLICY rabota_order_notifications_self_mark_read ON public.rabota_order_notifications
  USING (
    recipient_id = (SELECT auth.uid())
    AND (SELECT private.rabota_my_role()) = 'master'
  )
  WITH CHECK (
    recipient_id = (SELECT auth.uid())
    AND (SELECT private.rabota_my_role()) = 'master'
  );

COMMIT;

-- Policy rollback, if needed after reviewing access consequences:
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- ALTER POLICY rabota_order_notifications_self_read ON public.rabota_order_notifications
--   USING (recipient_id = (SELECT auth.uid()));
-- ALTER POLICY rabota_order_notifications_self_mark_read ON public.rabota_order_notifications
--   USING (recipient_id = (SELECT auth.uid())) WITH CHECK (recipient_id = (SELECT auth.uid()));
-- COMMIT;
