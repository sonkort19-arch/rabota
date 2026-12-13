-- Only the isolated payroll-v3 cluster with both service migrations applied.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL TIME ZONE 'America/Los_Angeles';
UPDATE private.rabota_payroll_policy_v3 SET bonus=1500;
INSERT INTO public.rabota_members(user_id,role,active) VALUES
  ('e4000000-0000-4000-8000-000000000003','helper',true);

SET LOCAL ROLE authenticated;
DO $settings$
DECLARE
  config jsonb;
  initial jsonb;
  bad jsonb;
  actor text;
  op uuid := gen_random_uuid();
  new_terms jsonb := '{"price":4250,"durationMinutes":45,"ratePercent":22.25,"managerFee":300}';
  first_id uuid := gen_random_uuid();
  second_id uuid := gen_random_uuid();
  day date := current_date+1000;
BEGIN
  FOREACH actor IN ARRAY ARRAY['00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003'] LOOP
    PERFORM set_config('request.jwt.claim.sub',actor,true);
    ASSERT public.rabota_business_settings_v1(true)->'diagnostic'->'settings'='{"price":3000,"durationMinutes":30}'::jsonb;
    ASSERT NOT public.rabota_business_settings_v1() ? 'diagnostic';
    BEGIN
      PERFORM public.rabota_business_settings_save_v1('diagnostic',1,new_terms,op);
      RAISE EXCEPTION 'Non-owner changed rates';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
      PERFORM public.rabota_business_settings_history_v1('diagnostic');
      RAISE EXCEPTION 'Non-owner read rates';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
  PERFORM set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
  ASSERT NOT public.rabota_business_settings_v1() ? 'diagnostic';
  initial := public.rabota_business_settings_v1(true)->'diagnostic'->'settings';
  ASSERT initial='{"price":3000,"durationMinutes":30,"ratePercent":50,"managerFee":250}'::jsonb;
  FOR bad IN SELECT value FROM jsonb_array_elements('[
    {"price":-1},{"price":1.001},{"durationMinutes":0},{"durationMinutes":1.5},
    {"durationMinutes":481},{"ratePercent":100.1},{"managerFee":null},{"bonus":1000}
  ]') LOOP
    BEGIN
      PERFORM public.rabota_business_settings_save_v1('diagnostic',1,initial||bad,op);
      RAISE EXCEPTION 'Invalid settings were accepted';
    EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  END LOOP;
  INSERT INTO public.rabota_orders(id,name,master,appointment_date,appointment_time,service_type,service_minutes)
    VALUES (first_id,'First','Рауль',day,'19:30','diagnostic',1);
  ASSERT (SELECT service_minutes=30 AND service_revision=1 AND price=3000 FROM public.rabota_orders WHERE id=first_id);
  config := public.rabota_business_settings_save_v1('diagnostic',1,new_terms,op);
  ASSERT config->>'revision'='2' AND config->'settings'=new_terms;
  ASSERT config=public.rabota_business_settings_save_v1('diagnostic',1,new_terms,op);
  BEGIN
    INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,service_type,service_revision)
      VALUES ('Old settings','Рауль',day+1,'11:00','diagnostic',1);
    RAISE EXCEPTION 'Obsolete rates accepted';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  BEGIN
    INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,service_type)
      VALUES ('Overrun','Рауль',day+1,'19:16','diagnostic');
    RAISE EXCEPTION 'Booked past closing';
  EXCEPTION WHEN invalid_datetime_format THEN NULL; END;
  INSERT INTO public.rabota_orders(id,name,master,appointment_date,appointment_time,service_type)
    VALUES (second_id,'Revised','Рауль',day+1,'19:15','diagnostic');
  ASSERT (SELECT service_minutes=45 AND price=4250 AND service_revision=2 FROM public.rabota_orders WHERE id=second_id);
  ASSERT (SELECT service_minutes=30 AND price=3000 AND service_revision=1 FROM public.rabota_orders WHERE id=first_id);
  ASSERT public.rabota_business_settings_save_v1('diagnostic',2,NULL,gen_random_uuid(),1)->'settings'=initial;
  ASSERT (SELECT service_minutes=45 AND service_revision=2 FROM public.rabota_orders WHERE id=second_id);
END
$settings$;

DO $booking$
DECLARE
  day date := current_date+1200;
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  c uuid := gen_random_uuid();
  op uuid := gen_random_uuid();
  helper uuid := 'e4000000-0000-4000-8000-000000000003';
  rev timestamptz;
  other_date date;
  slot time;
  row_data record;
  schedule jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,service_type,price,status)
    VALUES ('Free now','Рауль',day-1,'11:00','diagnostic',0,'Выполнен');
  ASSERT (SELECT NOT paid AND completed_at IS NOT NULL AND payment_method IS NULL FROM public.rabota_orders
    WHERE appointment_date=day-1 AND appointment_time='11:00' AND master='Рауль');
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,price,radiators)
    VALUES ('Switch now','Рауль',day-1,'12:00',10000,1);
  UPDATE public.rabota_orders SET price=0,service_type='diagnostic',status='Выполнен'
    WHERE appointment_date=day-1 AND appointment_time='12:00' AND master='Рауль';
  ASSERT (SELECT NOT paid AND completed_at IS NOT NULL AND payment_method IS NULL FROM public.rabota_orders
    WHERE appointment_date=day-1 AND appointment_time='12:00' AND master='Рауль');
  FOREACH slot IN ARRAY ARRAY[time '10:59',time '19:31',time '19:30:01'] LOOP
    BEGIN
      INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,service_type)
        VALUES ('Invalid','Рауль',day,slot,'diagnostic');
      RAISE EXCEPTION 'Invalid appointment accepted';
    EXCEPTION WHEN invalid_datetime_format THEN NULL; END;
  END LOOP;
  FOR row_data IN SELECT * FROM (VALUES (0,40),(500,60),(1000,120),(2000,180),(5000,240)) f(fare,mins) LOOP
    other_date := day+10+row_data.mins;
    slot := time '11:30'+make_interval(mins=>row_data.mins);
    INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,service_type,travel_amount)
      VALUES ('First','Рауль',other_date,'11:00','diagnostic',5000);
    BEGIN
      INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,service_type,travel_amount)
        VALUES ('Too early','Рауль',other_date,slot-interval '1 minute','diagnostic',row_data.fare);
      RAISE EXCEPTION 'Trip to the next visit was ignored';
    EXCEPTION WHEN exclusion_violation THEN NULL; END;
    INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,service_type,travel_amount)
      VALUES ('On time','Рауль',other_date,slot,'diagnostic',row_data.fare);
  END LOOP;
  INSERT INTO public.rabota_orders(id,name,master,appointment_date,appointment_time,service_type,price)
    VALUES (a,'First','Рауль',day,'11:00','diagnostic',3000),
           (b,'Second','Рауль',day,'12:10','diagnostic',0),
           (c,'Later','Рауль',day+1,'15:00','diagnostic',3000);
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,service_type)
    VALUES ('Independent','Другой',day,'11:00','diagnostic');
  BEGIN
    UPDATE public.rabota_orders SET master='Другой' WHERE id=a;
    RAISE EXCEPTION 'Conflicting reassignment accepted';
  EXCEPTION WHEN exclusion_violation THEN NULL; END;
  BEGIN
    UPDATE public.rabota_orders SET travel_amount=500 WHERE id=b;
    RAISE EXCEPTION 'Changed trip overlaps earlier order';
  EXCEPTION WHEN exclusion_violation THEN NULL; END;
  BEGIN
    UPDATE public.rabota_orders SET service_minutes=1 WHERE id=b;
    RAISE EXCEPTION 'Forged duration accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.rabota_orders SET service_type='flush',price=10000,radiators=1 WHERE id=a;
    RAISE EXCEPTION 'Service change overlaps next visit';
  EXCEPTION WHEN exclusion_violation THEN NULL; END;
  BEGIN
    UPDATE public.rabota_orders SET status='Выполнен' WHERE id=a;
    RAISE EXCEPTION 'Closed paid service without collecting payment';
  EXCEPTION WHEN check_violation THEN NULL; END;
  ASSERT NOT (public.rabota_helper_order_v1(a)->>'can_assign')::boolean;
  BEGIN
    PERFORM public.rabota_helper_assign_v1(a,0,'assign',helper);
    RAISE EXCEPTION 'Assigned helper on diagnostic';
  EXCEPTION WHEN check_violation THEN NULL; END;

  -- Work is 25 + 25 + 30 minutes. Exactly 40 minutes remain for the next arrival.
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,radiators)
    VALUES ('Earlier flush','Рауль',day+1,'13:00',1);
  BEGIN
    INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,radiators)
      VALUES ('Hidden overlap','Рауль',day+1,'12:00',8);
    RAISE EXCEPTION 'An intervening flush hid the next diagnostic';
  EXCEPTION WHEN exclusion_violation THEN NULL; END;
  SELECT updated_at INTO rev FROM public.rabota_orders WHERE id=c;
  ASSERT public.rabota_reschedule_order(c,gen_random_uuid(),rev,day+1,'14:59')->>'state'='occupied';
  ASSERT public.rabota_reschedule_order(c,gen_random_uuid(),rev,day+2,'19:31')->>'state'='invalid_time';
  ASSERT public.rabota_reschedule_order(c,op,rev,day,'13:20')->>'state'='saved';
  ASSERT (public.rabota_reschedule_order(c,op,rev,day,'13:20')->>'replayed')::boolean;
  ASSERT public.rabota_reschedule_order(c,gen_random_uuid(),rev,day+2,'19:30')->>'state'='stale';
  UPDATE public.rabota_orders SET status='Отменён' WHERE id=c;
  UPDATE public.rabota_orders SET service_type='flush',radiators=1,price=10000 WHERE id=b;
  ASSERT (SELECT service_revision IS NULL AND service_minutes IS NULL FROM public.rabota_orders WHERE id=b);
  PERFORM public.rabota_helper_assign_v1(b,0,'assign',helper);
  BEGIN
    UPDATE public.rabota_orders SET service_type='diagnostic',price=0 WHERE id=b;
    RAISE EXCEPTION 'Switched services with a helper assigned';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM public.rabota_helper_assign_v1(b,1,'remove',NULL);
  SELECT updated_at INTO rev FROM public.rabota_orders WHERE id=b;
  ASSERT public.rabota_reschedule_order(b,gen_random_uuid(),rev,day,'12:09')->>'state'='occupied';
  UPDATE public.rabota_orders SET service_type='diagnostic',price=0 WHERE id=b;
  ASSERT (SELECT radiators IS NULL AND service_minutes=30 AND price=0 FROM public.rabota_orders WHERE id=b);

  PERFORM set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000004',true);
  ASSERT NOT EXISTS(SELECT FROM public.rabota_orders WHERE id=b);
  BEGIN
    PERFORM public.rabota_master_action(b,'accept');
    RAISE EXCEPTION 'Other master accepted the order' USING ERRCODE='42501';
  EXCEPTION WHEN raise_exception THEN NULL; END;
  PERFORM set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
  ASSERT public.rabota_master_action(b,'accept')='В работе';
  ASSERT public.rabota_master_action(b,'complete')='Выполнен';
  ASSERT (SELECT NOT paid AND payment_amount IS NULL AND payment_method IS NULL FROM public.rabota_orders WHERE id=b);
  PERFORM set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
  BEGIN
    UPDATE public.rabota_orders SET service_type='flush' WHERE id=b;
    RAISE EXCEPTION 'Reclassified a completed free diagnosis';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.rabota_orders SET price=1000 WHERE id=b;
    RAISE EXCEPTION 'Changed the cost of a completed free diagnosis';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.rabota_orders SET status='Записан' WHERE id=b;
    RAISE EXCEPTION 'Reopened a completed free diagnosis';
  EXCEPTION WHEN check_violation THEN NULL; END;
  schedule := public.rabota_business_settings_v1(true)->'schedule'->'settings';
  PERFORM public.rabota_business_settings_save_v1('schedule',3,
    jsonb_set(schedule,'{travelTariffs,0,minutes}','55'),gen_random_uuid());
  BEGIN
    INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,service_type)
      VALUES ('Updated tariff','Рауль',day,'12:11','diagnostic');
    RAISE EXCEPTION 'Updated travel setting ignored';
  EXCEPTION WHEN exclusion_violation THEN NULL; END;
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,service_type)
    VALUES ('Updated tariff','Рауль',day,'12:25','diagnostic');
END
$booking$;
ROLLBACK;
\echo 'PASS: diagnostic role scopes, rate snapshots, mixed schedules, five fares, cancellation, move replay, free completion and service locks'
