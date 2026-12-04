-- Loaded only on the synthetic payroll v3 cluster after order-reschedule.sql.
GRANT SELECT ON public.rabota_members TO authenticated;
\ir ../../sql/20261203225100_rabota_module_visibility.sql
\ir ../../sql/20261203231548_rabota_optional_module_visibility.sql
\ir ../../sql/20261204100200_rabota_hidden_order_writes.sql

BEGIN;
INSERT INTO public.rabota_orders (id, name, master, assigned_user_id, appointment_date, appointment_time, status, price)
VALUES
  ('a0000000-0000-4000-8000-000000000001','Test work','Рауль','00000000-0000-4000-8000-000000000003',
   current_date+140,'10:00','В работе',10000),
  ('a0000000-0000-4000-8000-000000000002','Test incoming','Рауль','00000000-0000-4000-8000-000000000003',
   current_date+142,'10:00','Записан',10000),
  ('a0000000-0000-4000-8000-000000000003','Test other master','Другой','00000000-0000-4000-8000-000000000004',
   current_date+142,'11:00','Записан',10000),
  ('a0000000-0000-4000-8000-000000000004','Test owner receipt','Рауль','00000000-0000-4000-8000-000000000003',
   current_date+144,'10:00','В работе',8000);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
SELECT public.rabota_record_order_payment('a0000000-0000-4000-8000-000000000004',8000,'cash');
RESET ROLE;
CREATE TEMP TABLE hidden_order_writes_before AS
SELECT
  (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM public.rabota_orders o) AS orders,
  (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM private.rabota_payroll_travel_events e) AS travel,
  (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.order_id) FROM private.rabota_payroll_earnings_v3 e) AS earned,
  (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_finance_operations e) AS operations,
  (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM private.rabota_order_reschedule_events e) AS history;

SET LOCAL ROLE authenticated;
INSERT INTO public.rabota_module_visibility (user_id, hidden_modules)
VALUES ('00000000-0000-4000-8000-000000000002',ARRAY['orders']),
       ('00000000-0000-4000-8000-000000000003',ARRAY['orders']);

SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
DO $manager$
DECLARE
  order_id constant uuid := 'a0000000-0000-4000-8000-000000000001';
  revision timestamptz;
BEGIN
  SELECT updated_at INTO STRICT revision FROM public.rabota_orders WHERE id=order_id;
  IF NOT EXISTS (SELECT 1 FROM public.rabota_orders WHERE id='a0000000-0000-4000-8000-000000000003') THEN
    RAISE EXCEPTION 'Manager lost shared order data used by Clients and Home';
  END IF;
  BEGIN
    INSERT INTO public.rabota_orders (name) VALUES ('Forbidden direct creation');
    RAISE EXCEPTION 'Manager created an order while Orders is hidden';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.rabota_orders SET details='Forbidden direct edit' WHERE id=order_id;
    RAISE EXCEPTION 'Manager edited an order while Orders is hidden';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_reschedule_order(order_id,gen_random_uuid(),revision,current_date+141,'09:00');
    RAISE EXCEPTION 'Manager moved an order while Orders is hidden';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_record_order_payment(order_id,10000,'card');
    RAISE EXCEPTION 'Manager paid an order while Orders is hidden';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$manager$;

SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
DO $master$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.rabota_orders WHERE id='a0000000-0000-4000-8000-000000000001')
    OR EXISTS (SELECT 1 FROM public.rabota_orders WHERE id='a0000000-0000-4000-8000-000000000003') THEN
    RAISE EXCEPTION 'Master order read scope changed';
  END IF;
  BEGIN
    PERFORM public.rabota_master_action('a0000000-0000-4000-8000-000000000002','accept');
    RAISE EXCEPTION 'Master accepted an order while Orders is hidden';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_master_action('a0000000-0000-4000-8000-000000000001','complete');
    RAISE EXCEPTION 'Master completed an order while Orders is hidden';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_record_order_payment('a0000000-0000-4000-8000-000000000001',10000,'card');
    RAISE EXCEPTION 'Master paid an order while Orders is hidden';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF public.rabota_payroll_snapshot_v3()->>'master_id' IS DISTINCT FROM auth.uid()::text THEN
    RAISE EXCEPTION 'Hiding Orders blocked the master payroll snapshot';
  END IF;
END;
$master$;

RESET ROLE;
DO $preserved$
DECLARE
  previous hidden_order_writes_before%rowtype;
BEGIN
  SELECT * INTO STRICT previous FROM hidden_order_writes_before;
  IF previous.orders IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM public.rabota_orders o)
    OR previous.travel IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM private.rabota_payroll_travel_events e)
    OR previous.earned IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.order_id) FROM private.rabota_payroll_earnings_v3 e)
    OR previous.operations IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_finance_operations e)
    OR previous.history IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM private.rabota_order_reschedule_events e) THEN
    RAISE EXCEPTION 'Rejected write changed orders, payment facts, accruals or move history';
  END IF;
END;
$preserved$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
SELECT public.rabota_payroll_payout_v3(1,'cash','Test independent payout',gen_random_uuid(),
  '00000000-0000-4000-8000-000000000003');
UPDATE public.rabota_module_visibility SET hidden_modules=ARRAY[]::text[]
WHERE user_id='00000000-0000-4000-8000-000000000002';
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
DO $restored$
BEGIN
  UPDATE public.rabota_orders SET details='Restored access'
  WHERE id='a0000000-0000-4000-8000-000000000001';
  IF NOT FOUND THEN RAISE EXCEPTION 'Restored Orders permission did not allow edits'; END IF;
END;
$restored$;
ROLLBACK;

SELECT 'PASS: hidden Orders blocks changes, keeps scoped reads and preserves independent payroll actions';
