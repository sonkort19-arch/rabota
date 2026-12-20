-- Only on the disposable local payments replica with access-seed and wallet-settings.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6 OR NOT EXISTS(
   SELECT FROM public.rabota_members WHERE user_id='00000000-0000-4000-8000-000000000002' AND master_name='QA 2')
   OR EXISTS(SELECT FROM vault.decrypted_secrets) THEN RAISE EXCEPTION 'Isolated fixture required'; END IF;
 ASSERT NOT has_function_privilege('anon','public.rabota_payment_staff_v1(uuid)','EXECUTE');
 ASSERT NOT has_function_privilege('authenticated','private.rabota_payment_holder_statement(uuid,boolean,date,date)','EXECUTE');
 ASSERT NOT has_function_privilege('authenticated','private.rabota_payment_staff_totals()','EXECUTE');
 ASSERT NOT has_function_privilege('authenticated','private.rabota_payment_salary_due()','EXECUTE');
END $$;

CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),'session_id',pg_temp.employee(n))::text,true);
END $$;
CREATE FUNCTION pg_temp.grant_access(n int,permissions jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE profile jsonb;
BEGIN
 PERFORM pg_temp.login(1);
 profile:=public.rabota_access_v1(pg_temp.employee(n));
 PERFORM public.rabota_set_access_v1(pg_temp.employee(n),(profile->>'revision')::int,
   profile->'overrides'||permissions,gen_random_uuid());
END $$;
CREATE FUNCTION pg_temp.denied(n int,subject int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_temp.login(n);
 PERFORM public.rabota_payment_staff_v1(pg_temp.employee(subject));
 RAISE EXCEPTION 'Unexpected statement access';
EXCEPTION WHEN insufficient_privilege THEN NULL;

END $$;
DO $$
DECLARE
  owner_id uuid:=pg_temp.employee(1);
  employee uuid:=pg_temp.employee(3);
  cut timestamptz;
  day date;
  first_day date;
  statement jsonb;
  sid uuid;
  rights text;
  funds jsonb;
BEGIN
  FOREACH rights IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    ASSERT NOT has_function_privilege(rights,'private.rabota_reconcile_opening(uuid,uuid,timestamptz,date,bigint,bigint,bigint,text,date,bigint)','EXECUTE');
    ASSERT NOT has_table_privilege(rights,'private.rabota_payroll_baseline','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_table_privilege(rights,'private.rabota_payroll_baseline_orders','SELECT,INSERT,UPDATE,DELETE');
  END LOOP;
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_payment_action_v1('start',gen_random_uuid(),
    jsonb_build_object('cash',912321,'card',231456,'version',public.rabota_payments_v1()->>'version'));
  SELECT started_at INTO STRICT cut FROM private.rabota_payment_opening;
  funds:=private.rabota_payments_stock();
  day:=(cut AT TIME ZONE 'Europe/Moscow')::date;
  first_day:=date_trunc('month',day::timestamp)::date;
  BEGIN
    PERFORM private.rabota_reconcile_opening(pg_temp.employee(4),employee,cut,day,512321,0,0,'QA one',first_day,967890);
    RAISE EXCEPTION 'not owner';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM private.rabota_reconcile_opening(owner_id,employee,cut,day,512321,1,0,'QA one',first_day,967890);
    RAISE EXCEPTION 'stale totals';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  BEGIN
    PERFORM private.rabota_reconcile_opening(owner_id,employee,cut,day,967891,0,0,'QA one',first_day,967890);
    RAISE EXCEPTION 'overpaid';
  EXCEPTION WHEN check_violation THEN NULL; END;
  ASSERT NOT EXISTS(SELECT FROM private.rabota_payroll_baseline);
  sid:=private.rabota_reconcile_opening(owner_id,employee,cut,day,512321,0,0,'QA one',first_day,967890);
  ASSERT private.rabota_reconcile_opening(owner_id,employee,cut,day,512321,0,0,'QA one',first_day,967890)=sid;
  BEGIN
    PERFORM private.rabota_reconcile_opening(owner_id,employee,cut,day,512322,0,0,'QA one',first_day,967890);
    RAISE EXCEPTION 'duplicate changes amount';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  ASSERT (SELECT count(*)=1 FROM private.rabota_payroll_baseline WHERE approved_by=owner_id AND member_id=employee);
  ASSERT private.rabota_payments_stock()-'salary_due'=funds-'salary_due';
  ASSERT NOT EXISTS(SELECT FROM public.rabota_finance_operations);
  ASSERT NOT EXISTS(SELECT FROM private.rabota_payment_actions);
  ASSERT private.rabota_payment_salary_due()=455569;
  -- When a manager later starts doing field work, the owner sees both
  -- accounts but only the manager balance can use this credit.
  ASSERT private.rabota_opening_paid(employee)=0;
  ASSERT (SELECT paid=0 FROM private.rabota_payroll_totals_v3(employee,cut));
  ASSERT private.rabota_payroll_member_v3(employee,cut,false) @> '{"opening_paid":0,"opening_day":null}';
  statement:=public.rabota_payment_staff_v1(employee);
  ASSERT statement @> '{"earned":967890,"paid":512321,"due":455569,"months":[{"fixed":967890}],"history":[{"kind":"opening","amount":512321},{"kind":"fixed","amount":967890}]}';
  ASSERT jsonb_array_length(statement->'history')=2;
  ASSERT NOT EXISTS(SELECT FROM jsonb_array_elements(statement->'history') e WHERE e ?| array['card','cash','basis','approved_by']);
  ASSERT (SELECT (e->>'work_from')::date=first_day FROM jsonb_array_elements(statement->'history') e WHERE e->>'kind'='fixed');
  ASSERT public.rabota_payment_staff_v1(pg_temp.employee(4)) @> '{"earned":0,"paid":0,"due":0}';
END $$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.login(3);
DO $$ BEGIN
  ASSERT public.rabota_payment_staff_v1(pg_temp.employee(3)) @> '{"due":455569,"history":[{"kind":"opening","amount":512321}]}';
  PERFORM pg_temp.denied(4,3);
  PERFORM pg_temp.denied(2,3);
  PERFORM pg_temp.denied(5,3);
END $$;
RESET ROLE;
SELECT pg_temp.grant_access(3,'{"salary.enabled":false}');
SELECT pg_temp.denied(3,3);
ROLLBACK;
