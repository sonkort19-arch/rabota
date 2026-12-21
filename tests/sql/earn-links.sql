-- Disposable DB only: access-seed, wallet settings and all payment migrations.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6 OR NOT EXISTS(
   SELECT FROM public.rabota_members WHERE user_id='00000000-0000-4000-8000-000000000002' AND master_name='QA 2')
   OR EXISTS(SELECT FROM vault.decrypted_secrets) OR EXISTS(SELECT FROM private.rabota_payment_opening)
   OR EXISTS(SELECT FROM private.rabota_payment_sources)
   THEN RAISE EXCEPTION 'Isolated fixture required'; END IF;
 ASSERT NOT has_table_privilege('authenticated','private.rabota_payment_order_margins','SELECT');
 ASSERT NOT has_function_privilege('authenticated','private.rabota_payment_order_detail(public.rabota_orders)','EXECUTE');
 ASSERT NOT has_function_privilege('authenticated','private.rabota_payment_legacy_refund(public.rabota_orders,jsonb,uuid,jsonb)','EXECUTE');
END $$;

CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),'session_id',pg_temp.employee(n))::text,true);
END $$;

CREATE FUNCTION pg_temp.late_job(actual timestamptz) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE job uuid; rev timestamptz;
BEGIN
  PERFORM pg_temp.login(3);
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,travel_amount,service_type,radiators)
    VALUES('QA match','QA 2',date '2028-07-04'+(SELECT count(*)::int FROM public.rabota_orders),
      '10:00','В работе',9948.72,0,'flush',4) RETURNING id,updated_at INTO job,rev;
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_order_money_v1(job,rev,gen_random_uuid(),'pay',
    jsonb_build_object('service',994872,'travel',0,'total',994872,'cash',994872,'card',0,
      'receiver','master','radiators',4,'loops',NULL,'discount',0,'paid_at',actual));
  RETURN job;
END $$;

DO $$
DECLARE
  day date:=(clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date;
  input jsonb:=jsonb_build_object('cash',303123,'card',44313,'date',day);
  deposit uuid;
  incorrect uuid;
  next_receipt uuid;
  req uuid:=gen_random_uuid();
  actual timestamptz;
  job uuid;
  second_job uuid;
  row_data jsonb;
  rev text;
  till jsonb;
  income jsonb;
  transfer jsonb;
  cutoff bigint;
  member_no int;
BEGIN
  ASSERT NOT has_table_privilege('authenticated','private.rabota_earn_links','SELECT,INSERT,UPDATE,DELETE');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_earn_matches','SELECT');
  ASSERT NOT has_function_privilege('anon','public.rabota_earn_link_v1(uuid,text,uuid,text,uuid)','EXECUTE');
  ASSERT NOT has_function_privilege('anon','public.rabota_earn_links_v1(uuid)','EXECUTE');
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_payment_action_v1('start',gen_random_uuid(),
    jsonb_build_object('cash',5000000,'card',2700000,'version',public.rabota_payments_v1()->>'version'));
  actual:=clock_timestamp();
  deposit:=(public.rabota_payment_action_v1('deposit',gen_random_uuid(),input)->>'id')::uuid;
  incorrect:=(public.rabota_payment_action_v1('deposit',gen_random_uuid(),input||'{"card":44312}')->>'id')::uuid;
  job:=pg_temp.late_job(actual);
  next_receipt:=(public.rabota_payment_action_v1('deposit',gen_random_uuid(),input)->>'id')::uuid;
  till:=private.rabota_payments_stock();
  income:=public.rabota_order_money_info_v1(job)->'income';
  ASSERT (SELECT sum(delta)=347436 FROM private.rabota_wallet_journal);
  row_data:=public.rabota_earn_links_v1()->'orders';
  ASSERT jsonb_array_length(row_data)=1;
  row_data:=row_data->0;
  ASSERT row_data->>'order_id'=job::text AND (row_data->>'amount')::bigint=347436;
  ASSERT jsonb_array_length(row_data->'receipts')=1 AND row_data#>>'{receipts,0,id}'=deposit::text;
  ASSERT row_data#>'{receipts,0}' @> '{"cash":303123,"card":44313}';
  rev:=row_data->>'version';
  FOREACH member_no IN ARRAY ARRAY[2,3,4,5,6] LOOP
    PERFORM pg_temp.login(member_no);
    BEGIN
      PERFORM public.rabota_earn_links_v1();
      RAISE EXCEPTION 'Employee accessed owner matches';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
      PERFORM public.rabota_earn_link_v1(job,rev,deposit,'QA match',req);
      RAISE EXCEPTION 'Employee linked deposit';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
  PERFORM pg_temp.login(1);
  BEGIN
    PERFORM public.rabota_earn_link_v1(job,rev,incorrect,'QA match',req);
    RAISE EXCEPTION 'One-kopeck mismatch accepted';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  BEGIN
    PERFORM public.rabota_earn_link_v1(job,rev,next_receipt,'QA match',req);
    RAISE EXCEPTION 'Deposit recorded after the payment accepted';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  BEGIN
    PERFORM public.rabota_earn_link_v1(job,rev||' stale',deposit,'QA match',req);
    RAISE EXCEPTION 'Stale version accepted';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  BEGIN
    PERFORM public.rabota_earn_link_v1(job,rev,deposit,'   ',req);
    RAISE EXCEPTION 'Missing basis';
  EXCEPTION WHEN check_violation THEN NULL; END;
  ASSERT public.rabota_earn_links_v1(req)='{"linked":false}'::jsonb;
  ASSERT public.rabota_earn_link_v1(job,rev,deposit,'QA match',req)='{"linked":true}'::jsonb;
  ASSERT public.rabota_earn_links_v1(req)='{"linked":true}'::jsonb;
  ASSERT public.rabota_earn_link_v1(job,rev,deposit,'QA match',req)='{"linked":true}'::jsonb;
  ASSERT public.rabota_earn_links_v1()->'orders'='[]'::jsonb;
  BEGIN
    PERFORM public.rabota_earn_link_v1(job,rev,deposit,'QA changed',req);
    RAISE EXCEPTION 'Changed retry accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    PERFORM public.rabota_earn_link_v1(job,rev,deposit,'QA match',gen_random_uuid());
    RAISE EXCEPTION 'Duplicate link accepted';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  BEGIN
    PERFORM public.rabota_payment_action_v1('void',gen_random_uuid(),
      jsonb_build_object('id',deposit,'reason','QA void'));
    RAISE EXCEPTION 'Linked deposit voided';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM public.rabota_payment_action_v1('deposit',gen_random_uuid(),
      input||jsonb_build_object('replace_id',deposit,'reason','QA edit'));
    RAISE EXCEPTION 'Linked deposit replaced';
  EXCEPTION WHEN check_violation THEN NULL; END;
  ASSERT (SELECT voided_at IS NULL FROM private.rabota_payment_actions WHERE id=deposit);
  ASSERT (SELECT count(*)=1 FROM private.rabota_earn_links WHERE order_id=job AND actor=pg_temp.employee(1)
      AND amount=347436 AND basis='QA match' AND request_id=req);
  ASSERT (SELECT count(*)=1 FROM private.rabota_wallet_journal WHERE kind='correction' AND delta=-347436
    AND source_id=req AND order_id=job AND detail->>'early_deposit'='true');
  ASSERT (SELECT sum(delta)=0 FROM private.rabota_wallet_journal);
  ASSERT private.rabota_wallet_order_status(job)='confirmed';
  ASSERT private.rabota_payments_stock()-'version'=till-'version';
  ASSERT (public.rabota_order_money_info_v1(job)->'income')-'settlement'=income-'settlement';
  PERFORM pg_temp.login(2);
  ASSERT public.rabota_order_money_info_v1(job)->'can_correct'='false';
  BEGIN
    PERFORM public.rabota_earn_links_v1(req);
    RAISE EXCEPTION 'Employee inspected link status';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;

  -- Reusing that deposit, or adding a link once money is handed over,
  -- would reduce the amount due twice. Neither path may succeed.
  second_job:=pg_temp.late_job(actual);
  row_data:=public.rabota_earn_links_v1()#>'{orders,0}';
  ASSERT row_data#>>'{receipts,0,id}'=next_receipt::text AND jsonb_array_length(row_data->'receipts')=1;
  rev:=row_data->>'version';
  BEGIN
    PERFORM public.rabota_earn_link_v1(second_job,rev,deposit,'QA match',gen_random_uuid());
    RAISE EXCEPTION 'Reused deposit on another order';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  SELECT max(id) INTO cutoff FROM private.rabota_wallet_journal;
  PERFORM pg_temp.login(2);
  transfer:=public.rabota_wallet_act_v1('send',jsonb_build_object('amount',347436,'revision',cutoff),gen_random_uuid());
  PERFORM pg_temp.login(1);
  ASSERT public.rabota_earn_links_v1()->'orders'='[]'::jsonb;
  BEGIN
    PERFORM public.rabota_earn_link_v1(second_job,rev,next_receipt,'QA match',gen_random_uuid());
    RAISE EXCEPTION 'Link created during pending handoff';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  PERFORM public.rabota_wallet_act_v1('receive',transfer||'{"amount":347436,"cash":300000}',gen_random_uuid());
  ASSERT public.rabota_earn_links_v1()->'orders'='[]'::jsonb;
  BEGIN
    PERFORM public.rabota_earn_link_v1(second_job,rev,next_receipt,'QA match',gen_random_uuid());
    RAISE EXCEPTION 'Link created after completed handoff';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  ASSERT (SELECT sum(delta)=0 FROM private.rabota_wallet_journal);
  ASSERT (SELECT count(*)=1 FROM private.rabota_earn_links);
  ASSERT (SELECT count(*)=1 FROM private.rabota_wallet_transfers WHERE status='confirmed');
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
