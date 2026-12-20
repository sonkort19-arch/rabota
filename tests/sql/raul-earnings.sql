-- Only for the disposable wallet replica with access-seed and wallet-settings.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6 OR NOT EXISTS(
   SELECT FROM public.rabota_members WHERE user_id='00000000-0000-4000-8000-000000000002' AND master_name='QA 2')
   OR EXISTS(SELECT FROM public.rabota_orders) THEN RAISE EXCEPTION 'Isolated fixture required'; END IF;
 ASSERT NOT has_function_privilege('anon','public.rabota_raul_earnings_v1(date,date)','EXECUTE');
 ASSERT NOT has_function_privilege('anon','private.rabota_raul_earnings_v1(date,date)','EXECUTE');
END $$;
CREATE SCHEMA IF NOT EXISTS vault;
CREATE TABLE IF NOT EXISTS vault.decrypted_secrets(name text,decrypted_secret text,created_at timestamptz);
DO $$ BEGIN IF EXISTS(SELECT FROM vault.decrypted_secrets) THEN RAISE EXCEPTION 'Unisolated webhook settings'; END IF; END $$;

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
CREATE FUNCTION pg_temp.book(s numeric,d numeric DEFAULT 0,service text DEFAULT 'flush',employee text DEFAULT 'QA 2')
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE job uuid;
BEGIN
 PERFORM pg_temp.login(1);
 INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,travel_amount,service_type,radiators)
 VALUES('QA',employee,date '2027-01-01'+(SELECT count(*)::int FROM public.rabota_orders),'11:00','В работе',
        s,d,service,CASE WHEN service='flush' THEN 5 END)
 RETURNING id INTO job;
 RETURN job;
END $$;
CREATE FUNCTION pg_temp.submit(job uuid,action text,body jsonb)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_order_money_v1(job,(SELECT updated_at FROM public.rabota_orders WHERE id=job),
   gen_random_uuid(),action,body);
END $$;
CREATE FUNCTION pg_temp.pay(job uuid,recipient text DEFAULT 'master') RETURNS void LANGUAGE sql AS $$
 SELECT pg_temp.submit(o.id,'pay',jsonb_build_object('service',o.price*100,'travel',o.travel_amount*100,
   'total',(o.price+o.travel_amount)*100,'cash',(o.price+o.travel_amount)*100,'card',0,
   'receiver',recipient,'radiators',o.radiators,'loops',NULL,'discount',0))
 FROM public.rabota_orders o WHERE o.id=job
$$;
CREATE FUNCTION pg_temp.payout(amount numeric) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_payroll_payout_v3(amount,'cash','QA',gen_random_uuid(),pg_temp.employee(2));
END $$;
CREATE FUNCTION pg_temp.statement() RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_temp.login(2);
 RETURN public.rabota_raul_earnings_v1('2026-12-20','2099-12-31');
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE employee integer; s jsonb;
BEGIN
 PERFORM pg_temp.grant_access(2,'{"wallet.enabled":true,"wallet.accruals":false,"wallet.reconcile":true}');
 PERFORM pg_temp.grant_access(6,'{"wallet.enabled":true,"wallet.accruals":true,"wallet.reconcile":true}');
 FOR employee IN 1..6 LOOP
   PERFORM pg_temp.login(employee);
   BEGIN
     PERFORM public.rabota_raul_earnings_v1('2026-12-20','2099-12-31');
     RAISE EXCEPTION 'Unauthorized access by employee %',employee;
   EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 END LOOP;
 PERFORM pg_temp.grant_access(2,'{"salary.enabled":false,"payments.enabled":false,"wallet.accruals":true}');
 s:=pg_temp.statement();
 ASSERT s->'orders'='[]' AND s->'earned'='0' AND s->'due'='0';
 BEGIN
   PERFORM public.rabota_raul_earnings_v1('2026-12-19','2026-12-20');
   RAISE EXCEPTION 'Early statement accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
   PERFORM public.rabota_raul_earnings_v1('2027-01-01','2026-12-20');
   RAISE EXCEPTION 'Reversed period accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
RESET ROLE;

SAVEPOINT split;
DO $$
DECLARE job uuid; s jsonb; row_data jsonb;
BEGIN
 job:=pg_temp.book(10000,1000);
 PERFORM pg_temp.pay(job);
 s:=pg_temp.statement();
 ASSERT s @> '{"work":500000,"bonus":150000,"travel":100000,"earned":750000,"received":750000,"held":750000,"paid":0,"due":0}';
 ASSERT s#>'{orders,0}' @> '{"status":"held","receiver":"master","service":1000000,"transfer":350000,"total":1100000}';
 PERFORM pg_temp.submit(job,'correct','{"service":1400000,"travel":100000,"total":1500000,"cash":500000,
   "card":1000000,"receiver":"master","radiators":8,"loops":null,"discount":200000,"discount_reason":"volume","reason":"QA"}');
 s:=pg_temp.statement();
 ASSERT s @> '{"work":700000,"bonus":150000,"travel":100000,"received":950000,"due":0}';
 ASSERT s#>'{orders,0}' @> '{"status":"held","transfer":550000,"discount":200000,"total":1500000}';
 ASSERT jsonb_array_length(s->'orders')=1;
 PERFORM pg_temp.pay(pg_temp.book(3000,0,'diagnostic'));
 PERFORM pg_temp.pay(pg_temp.book(0,1000,'diagnostic'));
 PERFORM pg_temp.pay(pg_temp.book(3000,0,'diagnostic','QA 6'),'company');
 s:=pg_temp.statement();
 ASSERT s @> '{"earned":1200000,"travel":200000,"bonus":150000,"work":850000,"due":0}';
 ASSERT jsonb_array_length(s->'orders')=3;
 ASSERT s#>'{orders,0}' @> '{"bonus":0,"earned":100000,"transfer":0}';
 ASSERT s#>'{orders,1}' @> '{"bonus":0,"earned":150000,"transfer":150000}';
 PERFORM pg_temp.grant_access(2,'{"wallet.reconcile":false}');
 s:=pg_temp.statement();
 FOR row_data IN SELECT * FROM jsonb_array_elements(s->'orders') LOOP
   ASSERT NOT row_data ?| ARRAY['service','discount','total','billed_travel','transfer','profit','manager','company_share','payer','paid_by','name'];
 END LOOP;
 PERFORM pg_temp.grant_access(2,'{"wallet.enabled":false}');
 BEGIN
   PERFORM pg_temp.statement();
   RAISE EXCEPTION 'Disabled wallet still readable';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK TO split;

SAVEPOINT payout;
DO $$
DECLARE first_job uuid; second_job uuid; s jsonb;
BEGIN
 first_job:=pg_temp.book(10000);
 PERFORM pg_temp.pay(first_job,'company');
 second_job:=pg_temp.book(3000,0,'diagnostic');
 PERFORM pg_temp.pay(second_job,'company');
 s:=pg_temp.statement();
 ASSERT s @> '{"earned":800000,"held":0,"paid":0,"due":800000}';
 ASSERT s#>'{orders,0}' @> '{"status":"pending","receiver":"company","transfer":0}';
 PERFORM pg_temp.payout(6550.01);
 s:=pg_temp.statement();
 ASSERT s @> '{"received":655001,"paid":655001,"due":144999}';
 ASSERT s#>'{orders,1}' @> '{"status":"paid","paid":650000,"due":0}';
 ASSERT s#>'{orders,0}' @> '{"status":"partial","paid":5001,"due":144999}';
 PERFORM pg_temp.payout(1449.99);
 s:=pg_temp.statement();
 ASSERT s @> '{"paid":800000,"due":0}';
 PERFORM pg_temp.submit(first_job,'refund','{"reason":"QA","total":1000000,"manager":"keep","payer":"company","allocation":"original"}');
 s:=pg_temp.statement();
 ASSERT s @> '{"earned":150000,"paid":150000,"received":150000,"due":0,"bonus":0}';
 ASSERT s#>'{orders,1}' @> '{"status":"refunded","earned":0,"due":0,"transfer":650000}';
 PERFORM pg_temp.pay(pg_temp.book(10000),'company');
 ASSERT pg_temp.statement()#>'{orders,0}' @> '{"status":"pending","paid":0,"due":650000}';
END $$;
ROLLBACK TO payout;

SAVEPOINT trip;
DO $$
DECLARE job uuid; s jsonb;
BEGIN
 job:=pg_temp.book(10000,1000);
 PERFORM pg_temp.payout(500);
 PERFORM pg_temp.payout(500);
 PERFORM pg_temp.pay(job);
 s:=pg_temp.statement();
 ASSERT s @> '{"earned":750000,"held":650000,"paid":100000,"due":0}';
 ASSERT s#>'{orders,0}' @> '{"status":"held","transfer":450000}';
 PERFORM pg_temp.submit(job,'refund','{"reason":"QA","total":1100000,"manager":"keep","payer":"company","allocation":"original","travel_taken":true}');
 s:=pg_temp.statement();
 ASSERT s @> '{"earned":100000,"held":0,"travel":100000,"paid":100000,"due":0,"bonus":0}';
 ASSERT s#>'{orders,0}' @> '{"status":"refunded","earned":100000,"transfer":1100000}';
END $$;
ROLLBACK TO trip;

SAVEPOINT refund;
DO $$
DECLARE job uuid; s jsonb;
BEGIN
 job:=pg_temp.book(10000,1000);
 PERFORM pg_temp.pay(job,'company');
 PERFORM pg_temp.submit(job,'refund','{"reason":"QA","total":1100000,"manager":"keep","payer":"company","allocation":"original","travel_taken":false}');
 s:=pg_temp.statement();
 ASSERT s @> '{"earned":0,"held":0,"travel":0,"paid":0,"due":0,"bonus":0}';
 ASSERT s#>'{orders,0}' @> '{"status":"refunded","earned":0,"transfer":0,"billed_travel":100000,"total":1100000}';
 job:=pg_temp.book(1000.01);
 PERFORM pg_temp.pay(job);
 s:=pg_temp.statement();
 ASSERT s#>'{orders,0}' @> '{"work":50001,"bonus":150000,"earned":200001,"received":200001,"transfer":-100000,"due":0}';
END $$;
ROLLBACK TO refund;

-- A correction reducing already disbursed remuneration cannot be presented
-- as if a smaller payout had in fact taken place.
SAVEPOINT overpaid;
DO $$
DECLARE job uuid; s jsonb;
BEGIN
 job:=pg_temp.book(15000);
 PERFORM pg_temp.pay(job,'company');
 PERFORM pg_temp.payout(9000);
 PERFORM pg_temp.submit(job,'correct','{"service":1000000,"travel":0,"total":1000000,"cash":1000000,
   "card":0,"receiver":"company","radiators":5,"loops":null,"discount":0,"reason":"QA"}');
 s:=pg_temp.statement();
 ASSERT s->'due'='0' AND s->'received'='0' AND s#>>'{orders,0,status}'='review';
 ASSERT (SELECT sum(amount)=9000 FROM public.rabota_finance_operations WHERE kind='raul_payout');
END $$;
ROLLBACK TO overpaid;

-- Actual payment time is the cutoff. The legacy receipt is not a new
-- obligation and an unverified receiver cannot be assumed to be the master.
SAVEPOINT cutover;
DO $$
DECLARE job uuid; disputed uuid; paid_moment timestamptz; s jsonb;
BEGIN
 FOREACH paid_moment IN ARRAY ARRAY['2026-12-19 20:59:59.999+00'::timestamptz,'2026-12-19 21:00:00+00'::timestamptz,
    '2027-01-01 02:00:00+03'::timestamptz] LOOP
    job:=pg_temp.book(10000);
    IF paid_moment<'2027-01-01 00:00+03'::timestamptz THEN PERFORM pg_temp.login(2); END IF;
    PERFORM set_config('rabota.order_payment_intent','payment:'||job,true);
    UPDATE public.rabota_orders SET status='Выполнен',paid=true,payment_amount=10000,paid_at=paid_moment,
      completed_at=paid_moment,paid_by=auth.uid(),payment_received_by=CASE WHEN auth.uid()=pg_temp.employee(2) THEN 'master' ELSE 'company' END,
      payment_method='cash' WHERE id=job;
    PERFORM set_config('rabota.order_payment_intent','',true);
 END LOOP;
 disputed:=job;
 PERFORM private.rabota_wallet_import_v1();
 s:=pg_temp.statement();
 ASSERT jsonb_array_length(s->'orders')=2;
 ASSERT s @> '{"earned":650000,"held":650000,"paid":0,"due":0}';
 ASSERT s#>>'{orders,0,status}'='review' AND (s#>'{orders,0}')-ARRAY['status','paid_at','order_id','order_number']='{}';
 s:=public.rabota_raul_earnings_v1('2026-12-20','2026-12-20');
 ASSERT jsonb_array_length(s->'orders')=1 AND s->'earned'='650000';
 s:=public.rabota_raul_earnings_v1('2027-01-01','2027-01-01');
 ASSERT s->'earned'='0' AND s#>>'{orders,0,status}'='review';
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_wallet_resolve_v1(disputed,(SELECT updated_at FROM public.rabota_orders WHERE id=disputed),
   'company','QA',gen_random_uuid());
 s:=pg_temp.statement();
 ASSERT s#>'{orders,0}' @> '{"status":"pending","due":650000}';
END $$;
ROLLBACK TO cutover;

-- No proof whether an aggregate partial payout covered the legacy balance.
DO $$
DECLARE job uuid; s jsonb;
BEGIN
 job:=pg_temp.book(10000);
 PERFORM set_config('rabota.order_payment_intent','payment:'||job,true);
 UPDATE public.rabota_orders SET status='Выполнен',paid=true,payment_amount=10000,paid_at='2026-12-19 20:59:59+00',
   completed_at='2026-12-19 20:59:59+00',paid_by=auth.uid(),payment_received_by='company',payment_method='cash' WHERE id=job;
 PERFORM set_config('rabota.order_payment_intent','',true);
 PERFORM pg_temp.pay(pg_temp.book(10000),'company');
 ASSERT pg_temp.statement()#>'{orders,0}' @> '{"status":"pending","due":650000}';
 PERFORM pg_temp.payout(6500);
 s:=pg_temp.statement();
 ASSERT s->'due'='0' AND s->'received'='0' AND s#>>'{orders,0,status}'='review';
 PERFORM pg_temp.payout(6500);
 ASSERT pg_temp.statement()#>'{orders,0}' @> '{"status":"paid","due":0,"paid":650000}';
END $$;
DELETE FROM auth.sessions WHERE user_id=pg_temp.employee(2);
DO $$ BEGIN
 BEGIN
   PERFORM pg_temp.statement();
   RAISE EXCEPTION 'Signed-out master still readable';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;
