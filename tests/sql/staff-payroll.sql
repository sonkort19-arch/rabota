-- Synthetic employee finance under the existing payroll v3 fixture.
\set ON_ERROR_STOP on
ALTER TABLE public.rabota_members ADD COLUMN IF NOT EXISTS full_name text;
\ir ../../sql/20261204110200_rabota_staff_payroll.sql

BEGIN;
-- Exercise the public bridge with the private schema inaccessible to users.
REVOKE USAGE ON SCHEMA private FROM authenticated, anon;
UPDATE public.rabota_members SET full_name='Сотрудник из архива',active=false
  WHERE user_id='00000000-0000-4000-8000-000000000004';
INSERT INTO public.rabota_finance_operations(kind,amount,master_user_id,note,voided_at,request_id)
VALUES ('raul_payout',125,'00000000-0000-4000-8000-000000000004','Архивный тест',now(),NULL),
       ('expense',425,'00000000-0000-4000-8000-000000000004','Другой вид операции',NULL,gen_random_uuid());

DO $grants$
BEGIN
  ASSERT NOT has_function_privilege('anon','public.rabota_staff_payroll_v1(uuid,boolean)','EXECUTE');
  ASSERT NOT has_function_privilege('service_role','public.rabota_staff_payroll_v1(uuid,boolean)','EXECUTE');
  ASSERT NOT has_schema_privilege('authenticated','private','USAGE');
END;
$grants$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
DO $owner$
DECLARE
  configured CONSTANT uuid := '00000000-0000-4000-8000-000000000003';
  historical CONSTANT uuid := '00000000-0000-4000-8000-000000000004';
  report jsonb;
BEGIN
  report := public.rabota_staff_payroll_v1(configured);
  ASSERT (report->>'employee_id')::uuid = configured;
  ASSERT (report->>'active_master')::boolean;
  ASSERT (report->'terms'->>'rate_percent')::numeric = 25;
  ASSERT (report->'terms'->>'bonus')::numeric = 500;
  ASSERT (public.rabota_staff_payroll_v1(configured,true)->'payouts') = 'null'::jsonb;
  report := public.rabota_staff_payroll_v1(historical,true);
  ASSERT (report->>'employee_id')::uuid = historical;
  ASSERT report->>'employee_name' = 'Сотрудник из архива';
  ASSERT NOT (report->>'active_master')::boolean;
  ASSERT report->'terms' = 'null'::jsonb;
  ASSERT jsonb_array_length(report->'payouts') = 1;
  ASSERT report->'payouts'->0->>'note' = 'Архивный тест';
  ASSERT report->'payouts'->0->>'voided_at' IS NOT NULL;
END;
$owner$;

DO $employees$
DECLARE actor uuid;
BEGIN
  FOREACH actor IN ARRAY ARRAY['00000000-0000-4000-8000-000000000002'::uuid,
    '00000000-0000-4000-8000-000000000003'::uuid,'00000000-0000-4000-8000-000000000004'::uuid]
  LOOP
    PERFORM set_config('request.jwt.claim.sub',actor::text,true);
    BEGIN
      PERFORM public.rabota_staff_payroll_v1('00000000-0000-4000-8000-000000000003',true);
      RAISE EXCEPTION 'Non-owner read a staff finance record';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END;
$employees$;
ROLLBACK;
\echo 'PASS: owner-only scoped payroll terms and historical payouts with private schema isolated'
