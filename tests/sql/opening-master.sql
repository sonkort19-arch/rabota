-- Only on the disposable local payments replica with access-seed and wallet settings.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6 OR
    (SELECT count(*) FROM public.rabota_members WHERE full_name LIKE 'QA _')<>6 OR
    EXISTS(SELECT FROM public.rabota_orders WHERE paid OR assigned_user_id::text NOT LIKE '00000000-0000-4000-8000-00000000000_') OR
    EXISTS(SELECT FROM private.rabota_payment_sources) OR EXISTS(SELECT FROM private.rabota_payment_opening) OR
    EXISTS(SELECT FROM private.rabota_payroll_baseline) OR EXISTS(SELECT FROM vault.decrypted_secrets)
    THEN RAISE EXCEPTION 'Isolated synthetic fixture required'; END IF;
 ASSERT NOT has_function_privilege('authenticated','private.rabota_opening_paid(uuid)','EXECUTE');
 ASSERT NOT has_function_privilege('authenticated','private.rabota_opening_claim(uuid,uuid)','EXECUTE');
 ASSERT NOT has_function_privilege('authenticated','private.rabota_opening_trip(uuid,uuid,timestamptz)','EXECUTE');
END $$;

CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),'session_id',pg_temp.employee(n))::text,true);
END $$;
CREATE FUNCTION pg_temp.job(trip numeric DEFAULT 0) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE job_id uuid;
BEGIN
 INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,travel_amount,service_type,radiators)
 VALUES('QA credit','QA 2',date '2028-04-04'+(SELECT count(*)::int FROM public.rabota_orders),'11:00','В работе',
        8134.54,trip,'flush',4) RETURNING id INTO job_id;
 RETURN job_id;
END $$;
CREATE FUNCTION pg_temp.submit(job uuid,action text,receiver text,trip bigint DEFAULT 0,service bigint DEFAULT 813454)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM public.rabota_order_money_v1(job,(SELECT updated_at FROM public.rabota_orders WHERE id=job),gen_random_uuid(),
   action,jsonb_build_object('service',service,'travel',trip,'total',service+trip,'cash',service+trip,'card',0,
     'receiver',receiver,'radiators',4,'loops',NULL,'discount',0,'reason','QA'));
END $$;
CREATE FUNCTION pg_temp.payout(amount bigint) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM public.rabota_payment_action_v1('payout',gen_random_uuid(),jsonb_build_object(
   'member_id',pg_temp.employee(2),'cash',amount,'card',0,'date',(clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date));
END $$;

DO $$
DECLARE
 legacy uuid;
 trip uuid;
 stamp timestamptz;
 opening_id uuid;
 payroll jsonb;
BEGIN
 PERFORM pg_temp.login(1);
 legacy:=pg_temp.job();
 trip:=pg_temp.job(312.37);
 -- The pre-cutover client always stored "company" for this actor.
 stamp:=clock_timestamp();
 PERFORM set_config('rabota.order_payment_intent','payment:'||legacy,true);
 UPDATE public.rabota_orders SET status='Выполнен',paid=true,payment_amount=price,paid_at=stamp,completed_at=stamp,
   paid_by=auth.uid(),payment_received_by='company',payment_method='cash' WHERE id=legacy;
 PERFORM set_config('rabota.order_payment_intent','',true);
 PERFORM private.rabota_wallet_import_v1();
 ASSERT EXISTS (SELECT FROM private.rabota_wallet_issues WHERE id=legacy AND kind='legacy_receiver' AND resolved_at IS NULL);
 PERFORM private.rabota_payments_begin_v1(4321000,1234000,gen_random_uuid(),public.rabota_payments_v1()->>'version');
 payroll:=public.rabota_payroll_snapshot_v3();
 ASSERT payroll @> '{"opening_paid":0,"opening_day":null,"due":5879.64,"paid":0}';
 SELECT private.rabota_reconcile_opening(auth.uid(),pg_temp.employee(2),started_at,
   (started_at AT TIME ZONE 'Europe/Moscow')::date,587964,587964,0,'QA opening')
   INTO STRICT opening_id FROM private.rabota_payment_opening;
 ASSERT (SELECT count(*)=2 FROM private.rabota_payroll_baseline_orders WHERE baseline_id=opening_id);
 ASSERT EXISTS(SELECT FROM private.rabota_payroll_baseline_orders WHERE order_id=legacy AND disputed AND travel=0);
 ASSERT EXISTS(SELECT FROM private.rabota_payroll_baseline_orders WHERE order_id=trip AND NOT disputed AND travel=31237);
 payroll:=public.rabota_payroll_snapshot_v3();
 ASSERT payroll @> '{"opening_paid":5879.64,"due":0,"balance":0,"paid":5879.64}' AND payroll->'payouts'='[]';
 ASSERT payroll->>'opening_day'=(SELECT settled_on::text FROM private.rabota_payroll_baseline);
 ASSERT private.rabota_opening_trip(pg_temp.employee(2),trip)=31237;
 ASSERT private.rabota_opening_trip(pg_temp.employee(4),trip) IS NULL;
 ASSERT private.rabota_opening_claim(pg_temp.employee(2),legacy) IS NULL;
 ASSERT NOT EXISTS(SELECT FROM public.rabota_finance_operations);
 ASSERT NOT EXISTS(SELECT FROM private.rabota_wallet_journal);
 ASSERT public.rabota_payments_v1() @> '{"cash":4321000,"card":1234000,"wallet_issues":1}';
 ASSERT public.rabota_payment_staff_v1(pg_temp.employee(2)) @> '{"due":0,"paid":587964,"statement":[{"status":"review"}]}';
END $$;

CREATE FUNCTION pg_temp.resolve(receiver text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE job uuid; rev timestamptz; req uuid:=gen_random_uuid();
BEGIN
 SELECT id,version INTO STRICT job,rev FROM private.rabota_wallet_issues;
 PERFORM public.rabota_wallet_resolve_v1(job,rev,receiver,'QA',req);
 PERFORM public.rabota_wallet_resolve_v1(job,rev,receiver,'QA',req);
 PERFORM private.rabota_wallet_import_v1();
 ASSERT (SELECT count(*)=1 FROM private.rabota_order_money_events WHERE order_id=job);
 ASSERT (SELECT payment_received_by='company' AND rev=updated_at FROM public.rabota_orders WHERE id=job);
 ASSERT public.rabota_payments_v1() @> '{"cash":4321000,"card":1234000,"wallet_issues":0}';
 ASSERT public.rabota_payroll_snapshot_v3() @> '{"balance":0,"paid":5879.64}';
 BEGIN
   PERFORM pg_temp.payout(1);
   RAISE EXCEPTION 'Excess payout accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 RETURN job;
END $$;

SAVEPOINT receipt;
DO $$
DECLARE job uuid:=pg_temp.resolve('master'); master_id uuid:=pg_temp.employee(2); trip uuid;
BEGIN
 ASSERT private.rabota_opening_claim(master_id,job) IS NULL;
 ASSERT public.rabota_payroll_snapshot_v3() @> '{"opening_paid":312.37,"held":5567.27}';
 ASSERT public.rabota_payment_staff_v1(master_id) @> '{"statement":[{"status":"held","due":0,"held":556727}]}';
 PERFORM pg_temp.submit(job,'correct','master',0,823456);
 ASSERT public.rabota_payroll_snapshot_v3() @> '{"balance":0,"opening_paid":312.37,"held":5617.28}';
 SELECT order_id INTO STRICT trip FROM private.rabota_payroll_baseline_orders WHERE NOT disputed;
 PERFORM pg_temp.submit(trip,'pay','master',31237);
 ASSERT (SELECT facts @> '{"held":556727,"prepaid_travel":31237}' AND delta=287964
    FROM private.rabota_order_money_events WHERE order_id=trip);
 ASSERT public.rabota_payroll_snapshot_v3() @> '{"balance":0,"opening_paid":312.37,"held":11184.55}';
 ASSERT NOT EXISTS(SELECT FROM public.rabota_finance_operations);
END $$;
ROLLBACK TO receipt;
DO $$
DECLARE job uuid:=pg_temp.resolve('company'); master_id uuid:=pg_temp.employee(2); trip uuid;
BEGIN
 ASSERT private.rabota_opening_claim(master_id,job)=556727;
 ASSERT private.rabota_opening_claim(pg_temp.employee(4),job) IS NULL;
 ASSERT public.rabota_payroll_snapshot_v3() @> '{"opening_paid":5879.64,"held":0}';
 PERFORM pg_temp.login(2);
 ASSERT public.rabota_raul_earnings_v1(date '2026-12-20',date '2098-01-01')
   @> '{"due":0,"paid":556727,"orders":[{"status":"paid","paid":556727}]}';
 PERFORM pg_temp.login(1);
 PERFORM pg_temp.submit(job,'correct','company',0,823456);
 ASSERT public.rabota_payroll_snapshot_v3() @> '{"balance":50.01,"opening_paid":5879.64}';
 ASSERT public.rabota_payment_staff_v1(master_id) @> '{"statement":[{"due":5001,"paid":556727}]}';
 PERFORM pg_temp.payout(5001);
 ASSERT NOT EXISTS(SELECT FROM private.rabota_trip_payout_links);
 SELECT order_id INTO STRICT trip FROM private.rabota_payroll_baseline_orders WHERE NOT disputed;
 PERFORM pg_temp.submit(trip,'pay','company',31237);
 ASSERT public.rabota_payroll_snapshot_v3() @> '{"due":5567.27,"opening_paid":5879.64}';
 ASSERT public.rabota_payment_staff_v1(master_id) @> '{"statement":[{"due":556727,"paid":31237}]}';
END $$;
ROLLBACK TO receipt;

-- Only the increase in travel consumes a later payout. The rest of the
-- same payout still settles the other job in the holder's personal history.
DO $$
DECLARE job uuid; trip uuid;
BEGIN
 PERFORM pg_temp.resolve('company');
 job:=pg_temp.job();
 PERFORM pg_temp.submit(job,'pay','company');
 SELECT order_id INTO STRICT trip FROM private.rabota_payroll_baseline_orders WHERE NOT disputed;
 UPDATE public.rabota_orders SET travel_amount=431.73 WHERE id=trip;
 ASSERT public.rabota_payroll_snapshot_v3() @> '{"due":5686.63}';
 PERFORM pg_temp.payout(568663);
 ASSERT (SELECT credited=43173 FROM private.rabota_trip_payout_links WHERE order_id=trip);
 PERFORM pg_temp.submit(trip,'pay','master',43173);
 ASSERT public.rabota_payroll_snapshot_v3() @> '{"balance":0}';
 ASSERT public.rabota_payment_staff_v1(pg_temp.employee(2))->'statement'
   @> jsonb_build_array(jsonb_build_object('order_id',job,'paid',556727,'status','paid'),
                        jsonb_build_object('order_id',trip,'paid',43173,'held',556727,'due',0));
END $$;
ROLLBACK TO receipt;
DO $$
DECLARE trip uuid;
BEGIN
 PERFORM pg_temp.resolve('master');
 SELECT order_id INTO STRICT trip FROM private.rabota_payroll_baseline_orders WHERE NOT disputed;
 UPDATE public.rabota_orders SET travel_amount=88.44 WHERE id=trip;
 ASSERT private.rabota_opening_trip(pg_temp.employee(2),trip)=8844;
 PERFORM pg_temp.submit(trip,'pay','master',8844);
 ASSERT (SELECT facts @> '{"held":556727,"prepaid_travel":8844}' FROM private.rabota_order_money_events WHERE order_id=trip);
 ASSERT public.rabota_payroll_snapshot_v3() @> '{"overpaid":223.93,"due":0}';
END $$;
ROLLBACK TO receipt;
DO $$
DECLARE trip uuid;
BEGIN
 PERFORM pg_temp.resolve('master');
 SELECT order_id INTO STRICT trip FROM private.rabota_payroll_baseline_orders WHERE NOT disputed;
 UPDATE public.rabota_orders SET service_type='diagnostic',radiators=NULL WHERE id=trip;
 UPDATE public.rabota_orders SET master='QA 6' WHERE id=trip;
 ASSERT private.rabota_opening_trip(pg_temp.employee(2),trip)=0;
 ASSERT private.rabota_opening_trip(pg_temp.employee(6),trip) IS NULL;
 ASSERT public.rabota_payment_staff_v1(pg_temp.employee(6)) @> '{"due":31237,"paid":0}';
END $$;
ROLLBACK TO receipt;

-- A full refund of the old company receipt cannot consume the amount due
-- on a new company receipt. Only the original earning moves to the wallet.
DO $$
DECLARE job uuid:=pg_temp.resolve('company'); fresh uuid; summary jsonb;
BEGIN
 fresh:=pg_temp.job();
 PERFORM pg_temp.submit(fresh,'pay','company');
 ASSERT public.rabota_payroll_snapshot_v3() @> '{"due":5567.27}';
 PERFORM public.rabota_order_money_v1(job,(SELECT updated_at FROM public.rabota_orders WHERE id=job),gen_random_uuid(),
   'refund','{"reason":"QA","total":813454,"manager":"keep","payer":"company","allocation":"original"}');
 ASSERT (SELECT delta=556727 AND facts @> '{"unpaid_reversal":0,"payroll_reallocated":556727}'
    FROM private.rabota_order_money_events WHERE order_id=job AND action='refund');
 ASSERT public.rabota_payroll_snapshot_v3() @> '{"balance":5567.27,"opening_paid":5879.64}';
 summary:=public.rabota_payment_staff_v1(pg_temp.employee(2));
 ASSERT summary->'statement' @> jsonb_build_array(jsonb_build_object('order_id',fresh,'due',556727,'status','pending'),
      jsonb_build_object('order_id',job,'due',0,'status','refunded'));
 ASSERT summary->'history' @> '[{"kind":"opening","amount":587964}]';
 ASSERT NOT EXISTS(SELECT FROM public.rabota_finance_operations WHERE kind='raul_payout');
END $$;
ROLLBACK TO receipt;
ROLLBACK;
