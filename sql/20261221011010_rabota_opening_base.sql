-- A historical payroll reconciliation is never a company cash movement.
-- Installation alone leaves every employee's terms and totals unchanged.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';

CREATE TABLE private.rabota_payroll_baseline (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL UNIQUE REFERENCES public.rabota_members(user_id),
  role text NOT NULL CHECK (role IN ('manager','master')),
  cutoff timestamptz NOT NULL,
  settled_on date NOT NULL,
  settled bigint NOT NULL CHECK (settled>=0),
  work_from date,
  fixed bigint,
  month date,
  approved_by uuid NOT NULL REFERENCES public.rabota_members(user_id),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  basis text NOT NULL CHECK (length(btrim(basis)) BETWEEN 5 AND 350),
  prior_earned bigint NOT NULL,
  prior_paid bigint NOT NULL,
  CHECK (approved_by<>member_id AND settled_on<=(cutoff AT TIME ZONE 'Europe/Moscow')::date),
  CHECK (CASE role
    WHEN 'manager' THEN month IS NOT NULL AND work_from IS NOT NULL AND fixed IS NOT NULL AND fixed>=settled
      AND month=date_trunc('month',work_from::timestamp)::date AND work_from<=settled_on
      AND settled_on<(month+interval '1 month') AND prior_paid=0
    WHEN 'master' THEN month IS NULL AND work_from IS NULL AND fixed IS NULL AND settled=prior_earned-prior_paid
    ELSE false END)
);
CREATE TABLE private.rabota_payroll_baseline_orders (
  baseline_id uuid NOT NULL REFERENCES private.rabota_payroll_baseline(id),
  order_id uuid PRIMARY KEY REFERENCES public.rabota_orders(id),
  disputed boolean NOT NULL,
  travel bigint NOT NULL CHECK(travel>=0),
  CHECK (disputed OR travel>0)
);
ALTER TABLE private.rabota_payroll_baseline ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_payroll_baseline_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_payroll_baseline, private.rabota_payroll_baseline_orders
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.rabota_opening_paid(p_member uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN coalesce((SELECT settled FROM private.rabota_payroll_baseline WHERE member_id=p_member AND role='master'),0);
REVOKE ALL ON FUNCTION private.rabota_opening_paid(uuid) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
