-- Owner cash reserve. Reuse payroll's recognized amounts including amounts
-- already held by the master. A wallet transfer is never a salary payout.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='45s';

CREATE FUNCTION private.rabota_payment_staff_totals()
RETURNS TABLE(id uuid,name text,role text,active boolean,holder boolean,
              earned bigint,paid bigint,due bigint,review boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
AS $$
  WITH profiles AS MATERIALIZED (
    SELECT m.user_id AS id,coalesce(nullif(btrim(m.full_name),''),nullif(btrim(m.master_name),''),'Сотрудник') AS name,
      m.role::text AS role,m.active AND m.blocked_at IS NULL AND m.archived_at IS NULL AS active,
      m.user_id IS NOT DISTINCT FROM private.rabota_wallet_master() AS holder
    FROM public.rabota_members m WHERE m.role IN ('manager','master','helper')
  ), masters AS (
    SELECT master_user_id AS id,activated_at FROM private.rabota_payroll_policy_v3
    UNION
    SELECT m.master_id,p.activated_at FROM private.rabota_additional_payroll_masters() m
      CROSS JOIN private.rabota_payroll_policy_v3 p
  ), accounts AS (
    SELECT m.id,'master' AS role,t.earned,t.paid
    FROM masters m CROSS JOIN LATERAL private.rabota_payroll_totals_v3(m.id,m.activated_at) t
    UNION ALL
    SELECT r.member_id,'manager',t.earned,t.paid
    FROM (SELECT DISTINCT member_id FROM private.rabota_manager_rules) r
      CROSS JOIN LATERAL private.rabota_manager_totals(r.member_id) t
    UNION ALL
    SELECT h.id,'helper',t.earned,t.paid
    FROM (
      SELECT helper_id AS id FROM private.rabota_payroll_earnings_v3 WHERE helper_id IS NOT NULL
      UNION
      SELECT master_user_id FROM public.rabota_finance_operations
        WHERE kind='helper_payout' AND voided_at IS NULL
    ) h CROSS JOIN LATERAL private.rabota_helper_totals(h.id) t
  ), totals AS (
    -- A role change or blocked login must not erase a previous payable.
    -- Do not pay a previous role's debt through the new role's payout RPC.
    SELECT p.id,p.name,p.role,p.active,p.holder,
      (100*coalesce(sum(a.earned),0))::bigint AS earned,
      (100*coalesce(sum(a.paid),0))::bigint AS paid,
      (100*sum(greatest(a.earned-a.paid,0)))::bigint AS due,
      (p.holder AND EXISTS(SELECT FROM private.rabota_wallet_issues WHERE resolved_at IS NULL))
        OR coalesce(bool_or(p.role<>a.role AND a.earned>a.paid),false) AS review
    FROM profiles p LEFT JOIN accounts a USING(id)
    GROUP BY p.id,p.name,p.role,p.active,p.holder
  )
  SELECT * FROM totals WHERE active OR earned<>0 OR paid<>0 OR due<>0
$$;

CREATE FUNCTION private.rabota_payment_salary_due() RETURNS bigint
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN (SELECT coalesce(sum(t.due),0)::bigint FROM private.rabota_payment_staff_totals() t);

REVOKE ALL ON FUNCTION private.rabota_payment_staff_totals(),private.rabota_payment_salary_due()
  FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
