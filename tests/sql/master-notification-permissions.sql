-- Loaded by module-permissions.sql. Fake notification data and accounts only.
CREATE TABLE public.rabota_order_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES public.rabota_members(user_id),
  client_name text NOT NULL,
  read_at timestamptz
);
ALTER TABLE public.rabota_order_notifications ENABLE ROW LEVEL SECURITY;
GRANT SELECT, UPDATE (read_at) ON public.rabota_order_notifications TO authenticated;
CREATE POLICY rabota_order_notifications_self_read ON public.rabota_order_notifications
  FOR SELECT TO authenticated USING (recipient_id = (SELECT auth.uid()));
CREATE POLICY rabota_order_notifications_self_mark_read ON public.rabota_order_notifications
  FOR UPDATE TO authenticated USING (recipient_id = (SELECT auth.uid()))
    WITH CHECK (recipient_id = (SELECT auth.uid()));

INSERT INTO public.rabota_order_notifications (recipient_id, client_name)
VALUES
  ('00000000-0000-4000-8000-000000000001', 'Synthetic owner history'),
  ('00000000-0000-4000-8000-000000000002', 'Synthetic manager history'),
  ('00000000-0000-4000-8000-000000000003', 'Synthetic own notification'),
  ('00000000-0000-4000-8000-000000000004', 'Synthetic other notification');

\ir ../../sql/20261128165448_rabota_active_master_notifications.sql

BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000003', true);
DO $master$
DECLARE
  v_count integer;
BEGIN
  IF (SELECT array_agg(client_name) FROM public.rabota_order_notifications)
    IS DISTINCT FROM ARRAY['Synthetic own notification'] THEN
    RAISE EXCEPTION 'An active master must see exactly their own notification';
  END IF;
  UPDATE public.rabota_order_notifications SET read_at = now() WHERE read_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'An active master must mark exactly their own notification read';
  END IF;
  BEGIN
    UPDATE public.rabota_order_notifications SET client_name = 'Overwritten client';
    RAISE EXCEPTION 'An active master can change notification content';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$master$;

-- Keep the same JWT identity while revoking CRM membership.
RESET ROLE;
UPDATE public.rabota_members SET active = false
WHERE user_id = '00000000-0000-4000-8000-000000000003';
SET LOCAL ROLE authenticated;
DO $restricted$
DECLARE
  v_actor text;
BEGIN
  FOREACH v_actor IN ARRAY ARRAY[
    '00000000-0000-4000-8000-000000000003', -- deactivated master with unchanged identity
    '00000000-0000-4000-8000-000000000001', -- owner
    '00000000-0000-4000-8000-000000000002', -- manager
    '00000000-0000-4000-8000-000000000099', -- authenticated non-member
    ''
  ] LOOP
    PERFORM set_config('request.jwt.claim.sub', v_actor, true);
    IF EXISTS (SELECT 1 FROM public.rabota_order_notifications) THEN
      RAISE EXCEPTION 'An account without an active master role saw notifications';
    END IF;
    UPDATE public.rabota_order_notifications SET read_at = now();
    IF FOUND THEN
      RAISE EXCEPTION 'An account without an active master role updated notifications';
    END IF;
  END LOOP;
END;
$restricted$;

SET LOCAL ROLE anon;
DO $anonymous$
BEGIN
  BEGIN
    PERFORM 1 FROM public.rabota_order_notifications;
    RAISE EXCEPTION 'Anonymous users can query notifications';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$anonymous$;
ROLLBACK;

DO $history$
BEGIN
  IF (SELECT count(*) FROM public.rabota_order_notifications WHERE read_at IS NULL) <> 4 THEN
    RAISE EXCEPTION 'The notification policy change did not preserve existing history';
  END IF;
END;
$history$;
SELECT 'PASS: only active masters read and mark their own notifications' AS outcome;
