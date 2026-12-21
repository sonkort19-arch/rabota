-- Only on the disposable local fixture. No push token, dispatch, or session outside QA.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$
DECLARE r text;
BEGIN
  IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6
    OR (SELECT count(*) FROM public.rabota_members WHERE full_name LIKE 'QA _')<>6
    OR EXISTS(SELECT FROM private.rabota_payment_opening)
    OR EXISTS(SELECT FROM private.rabota_earn_enrollment)
    OR EXISTS(SELECT FROM vault.decrypted_secrets) THEN RAISE EXCEPTION 'Isolated fixture required'; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    ASSERT NOT has_function_privilege(r,'private.rabota_earn_reminders(timestamp)','EXECUTE');
    ASSERT NOT has_function_privilege(r,'private.rabota_earn_notice_detail(private.rabota_wallet_notices)','EXECUTE');
    ASSERT NOT has_function_privilege(r,'private.rabota_earn_work_allowed(uuid,jsonb,uuid,jsonb)','EXECUTE');
  END LOOP;
END $$;
CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),'session_id',pg_temp.employee(n))::text,true);
END $$;
CREATE FUNCTION pg_temp.inbox(n int) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_temp.login(n);
 RETURN public.rabota_raul_inbox_v1()->'notices';
END $$;
CREATE FUNCTION pg_temp.step(action text, data jsonb) RETURNS jsonb
LANGUAGE sql AS $$ SELECT public.rabota_earn_action_v1(pg_temp.employee(3),action,gen_random_uuid(),data) $$;
CREATE FUNCTION pg_temp.keys(s jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id',s#>'{requests,0,id}','version',s#>'{requests,0,version}')
$$;
DO $$
DECLARE
  manager uuid:=pg_temp.employee(3);
  opened timestamptz;
  today date;
  o public.rabota_orders%ROWTYPE;
BEGIN
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_payment_action_v1('start',gen_random_uuid(),
   jsonb_build_object('cash',330000,'card',430000,'version',public.rabota_payments_v1()->>'version'));
  SELECT started_at INTO STRICT opened FROM private.rabota_payment_opening;
  today:=(opened AT TIME ZONE 'Europe/Moscow')::date;
  PERFORM private.rabota_reconcile_opening(auth.uid(),pg_temp.employee(2),opened,today,0,0,0,'QA master');
  PERFORM private.rabota_reconcile_opening(auth.uid(),manager,opened,today,0,0,0,'QA credit',today,163720);
  PERFORM private.rabota_enable_payment_policy(auth.uid());
  INSERT INTO private.rabota_earn_enrollment(member_id,approved_by) VALUES(manager,auth.uid());

  -- A real paid service can no longer be completed without payment. Test a
  -- synthetic historical row without weakening the protection on live writes.
  SELECT * INTO STRICT o FROM public.rabota_orders ORDER BY id LIMIT 1;
  o.status:='Выполнен';o.price:=300;o.paid:=false;o.service_type:='flush';o.completed_at:='2032-04-04T22:01:00+00';
  ASSERT private.rabota_earn_unpaid(o,date '2032-04-05');
  ASSERT NOT private.rabota_earn_unpaid(o,date '2032-04-04');
  o.paid:=true;
  ASSERT NOT private.rabota_earn_unpaid(o,date '2032-04-05');
  o.paid:=false;o.price:=0;o.travel_amount:=0;o.service_type:='diagnostic';
  ASSERT NOT private.rabota_earn_unpaid(o,date '2032-04-05');
  o.travel_amount:=50;
  ASSERT private.rabota_earn_unpaid(o,date '2032-04-05');
  o.status:='Отменён';
  ASSERT NOT private.rabota_earn_unpaid(o,date '2032-04-05');

  PERFORM private.rabota_earn_reminders(timestamp '2032-02-20 20:59:59');
  PERFORM private.rabota_earn_reminders(timestamp '2032-02-28 21:00:00');
  ASSERT NOT EXISTS(SELECT FROM private.rabota_wallet_notices WHERE detail->>'event' LIKE 'earn_%');
  PERFORM private.rabota_earn_reminders(timestamp '2032-02-20 21:00:00');
  PERFORM private.rabota_earn_reminders(timestamp '2032-02-20 21:01:00');
  PERFORM private.rabota_earn_reminders(timestamp '2032-02-29 21:00:00');
  ASSERT (SELECT count(*)=2 FROM private.rabota_wallet_notices
     WHERE recipient=auth.uid() AND detail->>'event'='earn_payday');
  ASSERT pg_temp.inbox(1) @> jsonb_build_array(jsonb_build_object('event','earn_payday','member_id',manager,'amount',163720));
  ASSERT NOT pg_temp.inbox(3) @> '[{"event":"earn_payday"}]';
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE
  s jsonb;
  profile jsonb;
  authorized jsonb;
  manager uuid:=pg_temp.employee(3);
  job uuid;
  paid timestamptz;
  inbox_id uuid;
BEGIN
  PERFORM pg_temp.login(3);
  s:=pg_temp.step('request','{"amount":136381}');
  ASSERT pg_temp.inbox(1) @> jsonb_build_array(jsonb_build_object('event','earn_request','member_id',manager));
  ASSERT NOT pg_temp.inbox(2) @> '[{"event":"earn_request"}]';
  ASSERT NOT pg_temp.inbox(4) @> '[{"event":"earn_request"}]';
  PERFORM pg_temp.login(1);
  s:=pg_temp.step('issue',pg_temp.keys(s)||'{"cash":35000,"card":0}'::jsonb);
  ASSERT NOT pg_temp.inbox(1) @> '[{"event":"earn_request"}]';
  ASSERT pg_temp.inbox(3) @> '[{"event":"earn_issued"}]';
  ASSERT NOT pg_temp.inbox(4) @> '[{"event":"earn_issued"}]';

  PERFORM pg_temp.login(1);
  profile:=public.rabota_access_v1(manager);
  PERFORM public.rabota_set_access_v1(manager,(profile->>'revision')::int,
    profile->'overrides'||'{"salary.enabled":false}'::jsonb,gen_random_uuid());
  ASSERT NOT pg_temp.inbox(3) @> '[{"event":"earn_issued"}]';
  PERFORM pg_temp.login(1);
  profile:=public.rabota_access_v1(manager);
  PERFORM public.rabota_set_access_v1(manager,(profile->>'revision')::int,
    profile->'overrides'||'{"salary.enabled":true}'::jsonb,gen_random_uuid());
  ASSERT pg_temp.inbox(3) @> '[{"event":"earn_issued"}]';
  s:=pg_temp.step('confirm',pg_temp.keys(s));
  ASSERT pg_temp.inbox(1) @> '[{"event":"earn_confirmed"}]';
  s:=pg_temp.step('issue',pg_temp.keys(s)||'{"cash":15000,"card":0}'::jsonb);
  ASSERT (SELECT count(*)=1 FROM jsonb_array_elements(pg_temp.inbox(3)) n WHERE n->>'event'='earn_issued');
  s:=pg_temp.step('dispute',pg_temp.keys(s)||'{"actual":14010,"comment":"QA discrepancy"}'::jsonb);
  ASSERT pg_temp.inbox(1) @> '[{"event":"earn_dispute"}]';
  s:=pg_temp.step('adjust',pg_temp.keys(s));
  ASSERT NOT pg_temp.inbox(1) @> '[{"event":"earn_dispute"}]';
  ASSERT pg_temp.inbox(3) @> '[{"event":"earn_adjusted"}]';

  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,travel_amount,service_type,radiators)
    VALUES('QA inbox','QA 2',date '2029-03-14','11:00','В работе',9142.35,0,'flush',5) RETURNING id INTO job;
  paid:=clock_timestamp()-interval '2 seconds';
  PERFORM public.rabota_order_money_v1(job,(SELECT updated_at FROM public.rabota_orders WHERE id=job),gen_random_uuid(),
      'pay',jsonb_build_object('service',914235,'travel',0,'total',914235,'cash',914235,'card',0,
        'receiver','master','radiators',5,'loops',NULL,'discount',0,'paid_at',paid));
  authorized:=pg_temp.inbox(1);
  ASSERT authorized @> jsonb_build_array(jsonb_build_object('event','earn_backdated','order_id',job,
    'amount',914235,'recorded_by','QA 3','paid_at',paid));
  SELECT (n->>'id')::uuid INTO STRICT inbox_id FROM jsonb_array_elements(authorized) n WHERE n->>'event'='earn_backdated';
  ASSERT NOT pg_temp.inbox(3) @> '[{"event":"earn_backdated"}]';
  PERFORM public.rabota_raul_inbox_read_v1(inbox_id);
  ASSERT pg_temp.inbox(1) @> '[{"event":"earn_backdated"}]';
  ASSERT NOT (public.rabota_raul_inbox_read_v1(inbox_id)->'notices') @> '[{"event":"earn_backdated"}]';
END $$;
RESET ROLE;
DO $$
BEGIN
  ASSERT NOT EXISTS(SELECT FROM private.rabota_wallet_notices WHERE detail->>'event' LIKE 'earn_%'
    AND detail-ARRAY['event','business_day','version']<>'{}'::jsonb);
  ASSERT private.rabota_payments_stock() @> '{"cash":280990,"card":430000}';
  ASSERT (SELECT count(*)=1 FROM private.rabota_earn_requests WHERE status='partial');
END $$;
ROLLBACK;
