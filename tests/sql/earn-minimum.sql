-- Run only against the isolated, synthetic QA roster after the opening release.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$
DECLARE r text;
BEGIN
  IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6
    OR (SELECT count(*) FROM public.rabota_members WHERE full_name LIKE 'QA _')<>6
    OR EXISTS(SELECT FROM public.rabota_orders WHERE paid OR assigned_user_id::text NOT LIKE '00000000-0000-4000-8000-00000000000_')
    OR EXISTS(SELECT FROM private.rabota_payment_sources) OR EXISTS(SELECT FROM vault.decrypted_secrets)
    OR EXISTS(SELECT FROM private.rabota_payroll_baseline) OR EXISTS(SELECT FROM private.rabota_payment_opening)
  THEN RAISE EXCEPTION 'Isolated fixture required'; END IF;
  FOREACH r IN ARRAY ARRAY['anon','service_role','authenticated'] LOOP
    ASSERT NOT has_table_privilege(r,'private.rabota_manager_floor_terms','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_table_privilege(r,'private.rabota_manager_vacation_events','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_table_privilege(r,'private.rabota_manager_vacations','SELECT');
    ASSERT NOT has_table_privilege(r,'private.rabota_manager_floor_timeline','SELECT');
    ASSERT NOT has_table_privilege(r,'private.rabota_manager_accruals','SELECT');
    ASSERT NOT has_function_privilege(r,'private.rabota_manager_floor_events(uuid,date)','EXECUTE');
  END LOOP;
  ASSERT NOT has_function_privilege('anon','public.rabota_vacation_v1(uuid,text,uuid,date,date,boolean,uuid)','EXECUTE');
END $$;

CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),'session_id',pg_temp.employee(n))::text,true);
END $$;
CREATE FUNCTION pg_temp.bonus(p_manager uuid,p_date date,p_amount numeric) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE job record;
BEGIN
 SELECT o.id,o.order_number INTO STRICT job FROM public.rabota_orders o WHERE NOT EXISTS(
   SELECT FROM private.rabota_manager_events m WHERE m.order_id=o.id)
   ORDER BY o.order_number LIMIT 1;
 INSERT INTO private.rabota_manager_events(order_id,kind,member_id,revision,order_number,gross,amount,occurred_at) VALUES
   (job.id,'order',p_manager,1,job.order_number,8354.10,p_amount,(p_date+time '10:12') AT TIME ZONE 'Europe/Moscow');
 RETURN job.id;
END $$;

DO $$
DECLARE manager uuid:=pg_temp.employee(3); other uuid:=pg_temp.employee(4);
 today date:=(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date;
 this_month date:=date_trunc('month',today::timestamp)::date;
 prev date:=(this_month-interval '1 month')::date;
 days integer:=(this_month+interval '1 month')::date-this_month;
 earned numeric:=round(16543.27*(today-this_month+1)/days,2);
 s jsonb; employee_view jsonb; stock jsonb; job uuid;
BEGIN
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_payment_action_v1('start',gen_random_uuid(),
   jsonb_build_object('cash',3000000,'card',3400000,'version',public.rabota_payments_v1()->>'version'));
  stock:=private.rabota_payments_stock();
  UPDATE private.rabota_manager_rules SET effective_at=prev::timestamp AT TIME ZONE 'Europe/Moscow',minimum=16543.27
   WHERE member_id=manager AND revision=1;
  INSERT INTO private.rabota_manager_rules(member_id,revision,effective_at,threshold1,threshold2,fee1,fee2,fee3,minimum,first_day,request_id)
   VALUES(other,1,this_month::timestamp AT TIME ZONE 'Europe/Moscow',18000,23000,220,485,735,14678,18,gen_random_uuid());
  PERFORM pg_temp.bonus(manager,prev+4,200.16);
  PERFORM pg_temp.bonus(manager,prev+20,730.17);
  INSERT INTO private.rabota_payroll_baseline(member_id,role,cutoff,settled_on,settled,work_from,fixed,month,approved_by,basis,prior_earned,prior_paid)
   SELECT manager,'manager',started_at,prev+17,341025,prev+3,982057,prev,pg_temp.employee(1),'QA prior settlement',93033,0
   FROM private.rabota_payment_opening;
  ASSERT public.rabota_manager_payroll_v1(manager) @> '{"earned":9820.57,"months":[{"fixed":9820.57}]}';
  ASSERT public.rabota_vacation_v1(manager) @> '{"enabled":false}';
  INSERT INTO private.rabota_manager_floor_terms(member_id,approved_by) VALUES(manager,pg_temp.employee(1));
  s:=public.rabota_manager_payroll_v1(manager);
  ASSERT (s->>'earned')::numeric=9820.57+earned AND (s->>'paid')::numeric=3410.25;
  ASSERT s->'months'->1 @> '{"earned":930.33,"guarantee":9820.57,"minimum":9820.57,"daily":false,"topup":8890.24,"fixed":null}';
  ASSERT s->'months'->0 @> '{"earned":0,"full_minimum":16543.27,"daily":true,"unpaid_days":0}';
  ASSERT (s->'months'->0->>'topup')::numeric=earned;
  ASSERT (SELECT count(*)=4 AND sum((v->>'amount')::numeric)=9820.57+earned FROM jsonb_array_elements(s->'accruals') v);
  ASSERT public.rabota_payment_staff_v1(other) @> '{"earned":0,"due":0}';
  ASSERT public.rabota_vacation_v1(other) @> '{"enabled":false}';
  ASSERT private.rabota_manager_close_months()=0;
  ASSERT NOT EXISTS(SELECT FROM private.rabota_manager_months WHERE member_id=manager);
  ASSERT private.rabota_payment_later_earnings(manager,'manager',(this_month::timestamp AT TIME ZONE 'Europe/Moscow')-interval '1 second')=earned*100;
  ASSERT (SELECT sum(delta) FROM private.rabota_manager_floor_events(manager,today) WHERE month=this_month)=earned;
  s:=public.rabota_payment_staff_v1(manager);
  ASSERT s->'months'->1 @> '{"guarantee":982057,"commissions":93033,"topup":889024}';
  ASSERT (s->'months'->0->>'guarantee')::bigint=earned*100;
  ASSERT (SELECT sum((v->>'amount')::bigint)=982057+earned*100
    FROM jsonb_array_elements(s->'history') v WHERE v->>'kind'<>'opening');
  ASSERT (SELECT count(*)=2 FROM jsonb_array_elements(s->'history') v WHERE v->>'kind'='order');
  ASSERT private.rabota_payment_salary_due()=641032+earned*100;
  ASSERT (SELECT sum((v->>'amount')::bigint)=982057+earned*100
    FROM jsonb_array_elements(public.rabota_payment_income_v1()->'manager') v);
  PERFORM pg_temp.login(3);
  employee_view:=public.rabota_payment_staff_v1();
  ASSERT employee_view->'months'=s->'months' AND employee_view->'due'=s->'due';
  PERFORM pg_temp.login(1);

  -- Commission earned after today's start replaces the same amount of top-up.
  PERFORM pg_temp.bonus(manager,today,324.17);
  ASSERT private.rabota_payment_salary_due()=641032+earned*100;
  ASSERT private.rabota_payment_later_earnings(manager,'manager',today::timestamp AT TIME ZONE 'Europe/Moscow')=0;
  -- Crossing the agreed first-month minimum raises pay only by the difference.
  PERFORM pg_temp.bonus(manager,prev+23,9302.14);
  ASSERT private.rabota_payment_salary_due()=682222+earned*100;
  ASSERT (public.rabota_payment_staff_v1(manager)->'months'->1) @> '{"commissions":1023247,"topup":0}';
  ASSERT (SELECT sum((v->>'amount')::bigint)=1023247+earned*100
    FROM jsonb_array_elements(public.rabota_payment_income_v1()->'manager') v);
  ASSERT (private.rabota_payments_stock()-'salary_due')=(stock-'salary_due');
  ASSERT NOT EXISTS(SELECT FROM public.rabota_finance_operations);
  s:=public.rabota_access_v1(manager);
  PERFORM public.rabota_set_access_v1(manager,(s->>'revision')::int,
    s->'overrides'||'{"orders.enabled":false}'::jsonb,gen_random_uuid());
  PERFORM pg_temp.login(3);
  employee_view:=public.rabota_manager_payroll_v1();
  ASSERT (SELECT count(*)=4 AND bool_and(v->>'hidden'='true' AND v->>'id' LIKE 'hidden:%'
    AND v->>'service_type' IS NULL AND v->>'gross' IS NULL AND v->>'order_number' IS NULL AND v->>'order_id' IS NULL)
    FROM jsonb_array_elements(employee_view->'accruals') v WHERE v->>'kind'='order');
  PERFORM pg_temp.login(1);
  s:=public.rabota_manager_payroll_v1(manager);
  ASSERT s->'earned'=employee_view->'earned';
  ASSERT (SELECT count(*)=4 AND bool_and(v->>'order_id' IS NOT NULL AND v->>'order_number' IS NOT NULL)
    FROM jsonb_array_elements(s->'accruals') v WHERE v->>'kind'='order');
END $$;

SAVEPOINT payment_guard;
DO $$
DECLARE manager uuid:=pg_temp.employee(3); cutoff bigint; req uuid:=gen_random_uuid();
 d date:=(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date;
BEGIN
  PERFORM pg_temp.login(1);
  SELECT due INTO STRICT cutoff FROM private.rabota_payment_staff_totals() WHERE id=manager;
  BEGIN
    PERFORM public.rabota_payment_action_v1('payout',gen_random_uuid(),jsonb_build_object(
      'member_id',manager,'cash',cutoff+1,'card',0,'date',d));
    RAISE EXCEPTION 'One kopeck overpayment';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM public.rabota_payment_action_v1('payout',req,jsonb_build_object(
    'member_id',manager,'cash',cutoff,'card',0,'date',d));
  PERFORM public.rabota_payment_action_v1('payout',req,jsonb_build_object(
    'member_id',manager,'cash',cutoff,'card',0,'date',d));
  ASSERT private.rabota_payment_salary_due()=0;
  ASSERT (private.rabota_payments_stock()->>'cash')::bigint=3000000-cutoff;
  BEGIN
    PERFORM public.rabota_vacation_v1(manager,'add',gen_random_uuid(),d,d,false);
    RAISE EXCEPTION 'Already paid today';
  EXCEPTION WHEN check_violation THEN NULL; END;
  ASSERT NOT EXISTS(SELECT FROM private.rabota_manager_vacation_events);
END $$;
ROLLBACK TO payment_guard;

SET LOCAL ROLE authenticated;
DO $$
DECLARE manager uuid:=pg_temp.employee(3); k int; req uuid:=gen_random_uuid(); cancel_req uuid:=gen_random_uuid();
 d date:=(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date; v jsonb; eid uuid;
BEGIN
  FOREACH k IN ARRAY ARRAY[2,3,4,5] LOOP
    PERFORM pg_temp.login(k);
    BEGIN
      PERFORM public.rabota_vacation_v1(manager);
      RAISE EXCEPTION 'Vacation read without owner rights';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
      PERFORM public.rabota_vacation_v1(manager,'add',gen_random_uuid(),d,d,false);
      RAISE EXCEPTION 'Vacation write without owner rights';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
  PERFORM pg_temp.login(1);
  BEGIN
    PERFORM public.rabota_vacation_v1(manager,'add',gen_random_uuid(),d-1,d,false);
    RAISE EXCEPTION 'Past date';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN
    PERFORM public.rabota_vacation_v1(pg_temp.employee(4),'add',gen_random_uuid(),d,d,true);
    RAISE EXCEPTION 'Non-enrolled';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  v:=public.rabota_vacation_v1(manager,'add',req,d,d+3,false);
  ASSERT v @> '{"enabled":true,"items":[{"paid":false,"can_cancel":true}]}';
  ASSERT v=public.rabota_vacation_v1(manager,'add',req,d,d+3,false);
  ASSERT (public.rabota_payment_staff_v1(manager)->'months'->0->>'unpaid_days')::integer=1;
  eid:=(v->'items'->0->>'id')::uuid;
  BEGIN
    PERFORM public.rabota_vacation_v1(manager,'add',req,d,d+3,true);
    RAISE EXCEPTION 'Changed replay';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    PERFORM public.rabota_vacation_v1(manager,'add',gen_random_uuid(),d+3,d+4,true);
    RAISE EXCEPTION 'Overlap';
  EXCEPTION WHEN check_violation THEN NULL; END;
  ASSERT public.rabota_vacation_v1(manager,'cancel',cancel_req,NULL,NULL,NULL,eid) @> '{"items":[]}';
  ASSERT public.rabota_vacation_v1(manager,'cancel',cancel_req,NULL,NULL,NULL,eid) @> '{"items":[]}';
  ASSERT (public.rabota_payment_staff_v1(manager)->'months'->0->>'unpaid_days')::integer=0;
  v:=public.rabota_vacation_v1(manager,'add',gen_random_uuid(),d,d+1,true);
  ASSERT v @> '{"enabled":true,"items":[{"paid":true,"can_cancel":true}]}';
  ASSERT (public.rabota_payment_staff_v1(manager)->'months'->0->>'unpaid_days')::integer=0;
END $$;
RESET ROLE;

DO $$
DECLARE manager uuid:=pg_temp.employee(3); today date:=(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date;
 first_day date:=(date_trunc('month',today::timestamp)+interval '2 months')::date;
 next_day date:=(first_day+interval '1 month')::date;
 final_day date:=(first_day+interval '5 years'-interval '1 day')::date;
BEGIN
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_vacation_v1(manager,'add',gen_random_uuid(),next_day-2,next_day+1,false);
  PERFORM public.rabota_vacation_v1(manager,'add',gen_random_uuid(),next_day+4,next_day+8,true);
  ASSERT (SELECT count(*)=5 FROM private.rabota_manager_vacation_events WHERE member_id=manager);
  ASSERT (SELECT count(*)=2 FROM private.rabota_manager_floor_events(manager,final_day) f
    WHERE f.month IN (first_day,next_day)
      AND f.occurred_at AT TIME ZONE 'Europe/Moscow'=(f.month+interval '1 month'-interval '1 day')
      AND f.unpaid_days=2 AND f.guarantee=round(16543.27*(1-2::numeric/((f.month+interval '1 month')::date-f.month)),2));
  ASSERT (SELECT count(*)=58 AND count(DISTINCT EXTRACT(day FROM f.occurred_at AT TIME ZONE 'Europe/Moscow'))=4
    FROM private.rabota_manager_floor_events(manager,final_day) f
    WHERE f.month>next_day AND f.guarantee=16543.27
      AND f.occurred_at AT TIME ZONE 'Europe/Moscow'=(f.month+interval '1 month'-interval '1 day'));
  ASSERT NOT EXISTS(SELECT FROM public.rabota_finance_operations);
END $$;
ROLLBACK;
