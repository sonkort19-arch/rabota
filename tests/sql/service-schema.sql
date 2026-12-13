-- Only the isolated payroll-v3 cluster. Compare every previously stored field,
-- including updated_at, contact details, payments, salary, payouts and travel.
\set ON_ERROR_STOP on
CREATE TEMP TABLE service_before AS
SELECT
 (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM public.rabota_orders o) AS orders,
 (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.order_id) FROM private.rabota_payroll_earnings_v3 e) AS earnings,
 (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM private.rabota_payroll_travel_events e) AS travel,
 (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_finance_operations e) AS ledger,
 (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_cashbook_entries e) AS cashbook;

\ir ../../sql/20261214100100_rabota_services.sql

DO $preservation$
BEGIN
  ASSERT (SELECT bool_and(service_type='flush' AND service_minutes IS NULL AND service_revision IS NULL)
    FROM public.rabota_orders);
  ASSERT (SELECT orders FROM service_before) = (SELECT jsonb_agg(
    to_jsonb(o)-ARRAY['service_type','service_minutes','service_revision'] ORDER BY o.id) FROM public.rabota_orders o);
  ASSERT (SELECT earnings FROM service_before)
    IS NOT DISTINCT FROM (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.order_id) FROM private.rabota_payroll_earnings_v3 e);
  ASSERT (SELECT travel FROM service_before)
    IS NOT DISTINCT FROM (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM private.rabota_payroll_travel_events e);
  ASSERT (SELECT ledger FROM service_before)
    IS NOT DISTINCT FROM (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_finance_operations e);
  ASSERT (SELECT cashbook FROM service_before)
    IS NOT DISTINCT FROM (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_cashbook_entries e);
  ASSERT NOT has_function_privilege('anon','public.rabota_business_settings_v1(boolean)','EXECUTE');
  ASSERT NOT has_function_privilege('authenticated','private.rabota_order_service_guard()','EXECUTE');
  ASSERT NOT has_function_privilege('authenticated','private.rabota_booking_rules()','EXECUTE');
  BEGIN
    INSERT INTO public.rabota_orders(name,master,service_type,appointment_date,appointment_time)
      VALUES ('No payroll','Рауль','diagnostic',current_date+2000,'11:00');
    RAISE EXCEPTION 'A diagnostic was booked before payroll migration';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
END
$preservation$;
\echo 'PASS: prior orders, salaries and ledgers are unchanged, diagnostic booking waits for payroll'
