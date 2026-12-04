-- Read employee-specific terms and historical payouts through the existing ledger.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION private.rabota_staff_payroll_view(p_member_id uuid, p_history boolean)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $payroll$
DECLARE
  employee public.rabota_members%ROWTYPE;
  terms jsonb;
  history jsonb;
BEGIN
  IF auth.uid() IS NULL OR (SELECT private.rabota_my_role()) IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Зарплата сотрудников доступна владельцу' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO employee FROM public.rabota_members
    WHERE user_id = p_member_id AND role IN ('master','manager','owner');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Сотрудник не найден' USING ERRCODE = 'P0002';
  END IF;
  SELECT jsonb_build_object('rate_percent',rate * 100,'bonus',bonus,'activated_at',activated_at)
    INTO terms FROM private.rabota_payroll_policy_v3 WHERE master_user_id = p_member_id;

  -- The configured employee uses the canonical v3 snapshot, which also
  -- accounts for adjustments, holds and reviewed legacy payouts.
  IF p_history AND terms IS NULL THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id',f.id,'amount',f.amount,'payment_method',f.payment_method,'created_at',f.created_at,
      'note',f.note,'voided_at',f.voided_at
    ) ORDER BY f.created_at DESC,f.id),'[]'::jsonb)
    INTO history FROM public.rabota_finance_operations f
    WHERE f.master_user_id = p_member_id AND f.kind IN ('raul_payout','timur_payout');
  END IF;

  RETURN jsonb_build_object(
    'employee_id',employee.user_id,
    'employee_name',coalesce(nullif(btrim(employee.full_name),''),nullif(btrim(employee.master_name),''),
      CASE employee.role WHEN 'master' THEN 'Мастер' WHEN 'owner' THEN 'Владелец' ELSE 'Менеджер' END),
    'active_master',employee.active AND employee.role = 'master','terms',terms,'payouts',history
  );
END;
$payroll$;

REVOKE ALL ON FUNCTION private.rabota_staff_payroll_view(uuid,boolean) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION private.rabota_staff_payroll_view(uuid,boolean) TO authenticated;

-- A parsed SQL body resolves the internal name without exposing private schema access.
CREATE FUNCTION public.rabota_staff_payroll_v1(p_member_id uuid, p_history boolean DEFAULT false)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
RETURN private.rabota_staff_payroll_view(p_member_id,p_history);

REVOKE ALL ON FUNCTION public.rabota_staff_payroll_v1(uuid,boolean) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.rabota_staff_payroll_v1(uuid,boolean) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
