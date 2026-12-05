-- Run after the staff migrations on the disposable full QA schema.
\set ON_ERROR_STOP on
BEGIN;
DO $target$
BEGIN
  IF current_user <> 'postgres' OR inet_server_addr() IS NOT NULL
    OR public.rabota_qa_project_ref() IS DISTINCT FROM 'local-rabota-qa' THEN
    RAISE EXCEPTION 'A disposable local QA cluster is required';
  END IF;
END;
$target$;

INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
  ('a3000000-0000-4000-8000-000000000001', 'staff-owner@example.invalid', now()),
  ('a3000000-0000-4000-8000-000000000002', 'staff-manager@example.invalid', now()),
  ('a3000000-0000-4000-8000-000000000003', 'staff-master@example.invalid', now()),
  ('a3000000-0000-4000-8000-000000000004', 'staff-other@example.invalid', now());
INSERT INTO public.rabota_members (user_id, role, active, master_name, email) VALUES
  ('a3000000-0000-4000-8000-000000000001', 'owner', true, '', 'staff-owner@example.invalid'),
  ('a3000000-0000-4000-8000-000000000002', 'manager', true, '', 'staff-manager@example.invalid'),
  ('a3000000-0000-4000-8000-000000000003', 'master', true, 'Fixture Anna', 'staff-master@example.invalid'),
  ('a3000000-0000-4000-8000-000000000004', 'master', true, 'Fixture Boris', 'staff-other@example.invalid');
INSERT INTO auth.sessions (id, user_id, created_at) VALUES
  ('a3000000-0000-4000-8000-000000000013', 'a3000000-0000-4000-8000-000000000003', now() - interval '1 minute');
INSERT INTO public.rabota_orders (id, name, master) VALUES
  ('a3000000-0000-4000-8000-000000000023', 'Own fixture order', 'Fixture Anna'),
  ('a3000000-0000-4000-8000-000000000024', 'Other fixture order', 'Fixture Boris'),
  ('a3000000-0000-4000-8000-000000000025', 'External fixture order', 'Fixture External');
INSERT INTO public.rabota_finance_operations (kind, amount, master_user_id) VALUES
  ('raul_payout', 100, 'a3000000-0000-4000-8000-000000000003'),
  ('raul_payout', 150, 'a3000000-0000-4000-8000-000000000004');
INSERT INTO public.rabota_push_subscriptions (endpoint, user_id, subscription) VALUES
  ('https://example.invalid/synthetic-web-push', 'a3000000-0000-4000-8000-000000000003', '{}');

-- Multiple API calls carrying the same signed session claims are modeled here.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated","session_id":"a3000000-0000-4000-8000-000000000013"}', true);
DO $master$
BEGIN
  IF private.rabota_my_role() IS DISTINCT FROM 'master'
    OR (SELECT array_agg(name) FROM public.rabota_orders) IS DISTINCT FROM ARRAY['Own fixture order']
    OR (SELECT array_agg(amount) FROM public.rabota_finance_operations) IS DISTINCT FROM ARRAY[100::numeric]
    OR (SELECT count(*) FROM public.rabota_order_notifications) <> 1
    OR (SELECT count(*) FROM public.rabota_push_subscriptions) <> 1 THEN
    RAISE EXCEPTION 'The active master must only see their own order, payout and notification';
  END IF;
  BEGIN
    UPDATE public.rabota_members SET role = 'owner' WHERE user_id = auth.uid();
    RAISE EXCEPTION 'Direct role changes must be rejected';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_assignable_masters();
    RAISE EXCEPTION 'The master role must not get the assignment roster';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$master$;

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
UPDATE public.rabota_members SET active = false, blocked_at = clock_timestamp()
WHERE user_id = 'a3000000-0000-4000-8000-000000000003';
DO $subscription$
BEGIN
  IF EXISTS (SELECT 1 FROM public.rabota_push_subscriptions
      WHERE endpoint = 'https://example.invalid/synthetic-web-push' AND active) THEN
    RAISE EXCEPTION 'Blocking must shut off the recorded device subscription';
  END IF;
END;
$subscription$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated","session_id":"a3000000-0000-4000-8000-000000000013"}', true);
DO $blocked$
BEGIN
  IF private.rabota_my_role() IS NOT NULL
    OR EXISTS (SELECT 1 FROM public.rabota_orders)
    OR EXISTS (SELECT 1 FROM public.rabota_finance_operations)
    OR EXISTS (SELECT 1 FROM public.rabota_order_notifications)
    OR EXISTS (SELECT 1 FROM public.rabota_push_subscriptions) THEN
    RAISE EXCEPTION 'The existing blocked session has access to protected data';
  END IF;
  BEGIN
    PERFORM public.rabota_master_action('a3000000-0000-4000-8000-000000000023','accept');
    RAISE EXCEPTION 'The existing blocked session can take an order';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
    WHEN raise_exception THEN
      IF SQLERRM <> 'Доступ запрещён' THEN RAISE; END IF;
  END;
END;
$blocked$;

SELECT set_config('request.jwt.claims', '{"sub":"a3000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
DO $manager$
BEGIN
  IF EXISTS (SELECT 1 FROM public.rabota_finance_operations)
    OR EXISTS (SELECT 1 FROM public.rabota_assignable_masters() WHERE master_name = 'Fixture Anna')
    OR NOT EXISTS (SELECT 1 FROM public.rabota_assignable_masters() WHERE master_name = 'Fixture Boris') THEN
    RAISE EXCEPTION 'The manager needs only the available assignment roster and no payout history';
  END IF;
  BEGIN
    INSERT INTO public.rabota_orders (name, master) VALUES ('Invalid staff assignment', 'fixture anna');
    RAISE EXCEPTION 'The blocked master must not be assigned by name';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.rabota_orders (name, master, assigned_user_id) VALUES
      ('Invalid staff assignment', 'Fixture External', 'a3000000-0000-4000-8000-000000000003');
    RAISE EXCEPTION 'The blocked master must not be assigned by user ID';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE public.rabota_orders SET master = master, details = 'Fixture note while blocked'
    WHERE id = 'a3000000-0000-4000-8000-000000000023';
  IF NOT EXISTS (SELECT 1 FROM public.rabota_orders WHERE id = 'a3000000-0000-4000-8000-000000000023'
    AND assigned_user_id = 'a3000000-0000-4000-8000-000000000003' AND details = 'Fixture note while blocked') THEN
    RAISE EXCEPTION 'An unrelated order edit changed the historical assignment';
  END IF;
END;
$manager$;

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
INSERT INTO public.rabota_module_visibility (user_id, hidden_modules)
VALUES ('a3000000-0000-4000-8000-000000000002', ARRAY['orders']);
UPDATE public.rabota_members SET active = true, blocked_at = NULL
WHERE user_id = 'a3000000-0000-4000-8000-000000000003';
INSERT INTO auth.sessions (id, user_id, created_at) VALUES
  ('a3000000-0000-4000-8000-000000000014', 'a3000000-0000-4000-8000-000000000003', clock_timestamp());

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a3000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
DO $hidden_orders$
BEGIN
  BEGIN
    PERFORM public.rabota_assignable_masters();
    RAISE EXCEPTION 'The manager with hidden Orders must not get the roster';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$hidden_orders$;
SELECT set_config('request.jwt.claims', '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated","session_id":"a3000000-0000-4000-8000-000000000013"}', true);
DO $restored_old$
BEGIN
  IF private.rabota_my_role() IS NOT NULL OR EXISTS (SELECT 1 FROM public.rabota_orders)
    OR EXISTS (SELECT 1 FROM public.rabota_members WHERE user_id = auth.uid()) THEN
    RAISE EXCEPTION 'A session issued before revocation must remain out after restoration';
  END IF;
  BEGIN
    PERFORM public.rabota_record_order_payment('a3000000-0000-4000-8000-000000000023', 100, 'cash');
    RAISE EXCEPTION 'A session issued before revocation must not record a payment';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
    WHEN raise_exception THEN
      IF SQLERRM <> 'Нет прав для оплаты заказа' THEN RAISE; END IF;
  END;
END;
$restored_old$;
SELECT set_config('request.jwt.claims', '{"sub":"a3000000-0000-4000-8000-000000000003","role":"authenticated","session_id":"a3000000-0000-4000-8000-000000000014"}', true);
DO $restored_new$
BEGIN
  IF private.rabota_my_role() IS DISTINCT FROM 'master'
    OR (SELECT array_agg(name) FROM public.rabota_orders) IS DISTINCT FROM ARRAY['Own fixture order']
    OR (SELECT array_agg(amount) FROM public.rabota_finance_operations) IS DISTINCT FROM ARRAY[100::numeric]
    OR (SELECT count(*) FROM public.rabota_order_notifications) <> 1 THEN
    RAISE EXCEPTION 'The newly authenticated restored master must regain their history';
  END IF;
END;
$restored_new$;

SELECT set_config('request.jwt.claims', '{"sub":"a3000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
DO $owner$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.rabota_assignable_masters() WHERE master_name = 'Fixture Anna') THEN
    RAISE EXCEPTION 'The owner can assign the restored master';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.rabota_orders WHERE id = 'a3000000-0000-4000-8000-000000000025'
    AND assigned_user_id IS NULL) THEN
    RAISE EXCEPTION 'An external order name must stay unlinked to a staff account';
  END IF;
  BEGIN
    UPDATE public.rabota_module_visibility SET hidden_modules = ARRAY[]::text[]
    WHERE user_id = 'a3000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'Owner must change access via audited RPC';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$owner$;
ROLLBACK;
SELECT 'PASS: assignment and old/new session boundaries, RLS ownership, preserved orders and payouts';
