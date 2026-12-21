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
DO $$
DECLARE
 legacy uuid;
 trip uuid;
 stamp timestamptz;
 opening_id uuid;
 payroll jsonb;
 req uuid:=gen_random_uuid();
 stock jsonb;
 jobs jsonb;
 marked timestamptz;
 prior_day date:='2026-12-17';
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

 ASSERT NOT has_function_privilege('authenticated','private.rabota_prior_receipt(uuid,uuid,date,bigint,bigint,text,uuid)','EXECUTE');
 ASSERT NOT has_table_privilege('authenticated','private.rabota_prior_receipts','SELECT,INSERT,UPDATE,DELETE');
 stock:=private.rabota_payments_stock();
 SELECT paid_at INTO marked FROM public.rabota_orders WHERE id=legacy;
 BEGIN
   PERFORM private.rabota_prior_receipt(auth.uid(),legacy,prior_day,813453,556727,'QA data',req);
   RAISE EXCEPTION 'changed receipt';
 EXCEPTION WHEN serialization_failure THEN NULL; END;
 PERFORM private.rabota_prior_receipt(auth.uid(),legacy,prior_day,813454,556727,'QA data',req);
 PERFORM private.rabota_prior_receipt(auth.uid(),legacy,prior_day,813454,556727,'QA data',req);
 BEGIN
   PERFORM private.rabota_prior_receipt(auth.uid(),legacy,prior_day+1,813454,556727,'QA data',req);
   RAISE EXCEPTION 'changed date';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 ASSERT (SELECT count(*)=1 FROM private.rabota_prior_receipts WHERE order_id=legacy AND share=256727);
 ASSERT (SELECT paid_at=marked AND paid AND payment_received_by='company' FROM public.rabota_orders WHERE id=legacy);
 ASSERT (SELECT count(*)=0 FROM private.rabota_wallet_issues WHERE resolved_at IS NULL);
 ASSERT NOT EXISTS(SELECT FROM private.rabota_wallet_journal);
 ASSERT NOT EXISTS(SELECT FROM private.rabota_payment_actions);
 ASSERT (SELECT data @> '{"receiver":"master","paid_day":"2026-12-17","before_start":true}' AND cash=0 AND card=0
           FROM private.rabota_payment_flows WHERE id=legacy);
 ASSERT private.rabota_payment_order_detail((SELECT o FROM public.rabota_orders o WHERE o.id=legacy))
   @> '{"income":{"receiver":"master","settlement":{"prior_day":"2026-12-17"}}}';
 ASSERT private.rabota_payments_stock()=stock;
 ASSERT public.rabota_payroll_snapshot_v3() @> '{"opening_paid":5879.64,"due":0,"balance":0,"paid":5879.64}';
 ASSERT public.rabota_payment_staff_v1(pg_temp.employee(2)) @> '{"review":false,"statement":[]}';
 ASSERT public.rabota_payment_income_v1()->'orders' @> '[{"paid_day":"2026-12-17"}]';
 jobs:=public.rabota_earn_statement_v1(pg_temp.employee(2),prior_day,prior_day);
 ASSERT jobs @> '{"held":556727,"earned":556727,"due":0,"orders":[{"status":"paid","closed":true,"day":"2026-12-17"}]}';
 ASSERT NOT ((jobs->'orders'->0)?'paid_at');
 PERFORM pg_temp.login(2);
 ASSERT public.rabota_earn_statement_v1(NULL,prior_day,prior_day) @> '{"held":556727,"earned":556727,"due":0}';
END $$;
ROLLBACK;
