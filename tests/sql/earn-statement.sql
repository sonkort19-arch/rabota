-- Only for the disposable local payments replica, never a live account.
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
 ASSERT NOT has_function_privilege('anon','public.rabota_earn_statement_v1(uuid,date,date)','EXECUTE');
 ASSERT NOT has_function_privilege('service_role','private.rabota_earn_statement_v1(uuid,date,date)','EXECUTE');
 ASSERT NOT has_function_privilege('anon','private.rabota_earn_statement_v1(uuid,date,date)','EXECUTE');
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
 PERFORM public.rabota_earn_statement_v1(pg_temp.employee(subject));
 RAISE EXCEPTION 'Unexpected statement access';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
CREATE FUNCTION pg_temp.job(author_no int,service numeric,trip numeric DEFAULT 0,kind text DEFAULT 'flush',master_no int DEFAULT 2)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE job_id uuid;
BEGIN
 PERFORM pg_temp.login(author_no);
 INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,travel_amount,service_type,radiators)
 VALUES('QA personal','QA '||master_no,date '2028-07-01'+(SELECT count(*)::int FROM public.rabota_orders),'11:00','В работе',
        service,trip,kind,CASE WHEN kind='flush' THEN 5 END)
 RETURNING id INTO job_id;
 RETURN job_id;
END $$;
CREATE FUNCTION pg_temp.pay(job uuid,receiver text DEFAULT 'master') RETURNS void LANGUAGE plpgsql AS $$
DECLARE o public.rabota_orders%ROWTYPE;
BEGIN
 PERFORM pg_temp.login(1);
 SELECT * INTO STRICT o FROM public.rabota_orders WHERE id=job;
 PERFORM public.rabota_order_money_v1(job,o.updated_at,gen_random_uuid(),'pay',jsonb_build_object(
   'service',o.price*100,'travel',o.travel_amount*100,'total',(o.price+o.travel_amount)*100,
   'cash',(o.price+o.travel_amount)*100,'card',0,'receiver',receiver,'radiators',o.radiators,'loops',NULL,'discount',0));
END $$;

SET LOCAL ROLE authenticated;
DO $$ BEGIN
 PERFORM pg_temp.denied(3,4);
 PERFORM pg_temp.denied(3,2);
 PERFORM pg_temp.denied(4,3);
 PERFORM pg_temp.denied(2,3);
 PERFORM pg_temp.denied(5,5);
 PERFORM pg_temp.denied(6,6);
 PERFORM pg_temp.denied(1,6);
 PERFORM pg_temp.login(1);
 BEGIN
   PERFORM public.rabota_earn_statement_v1(pg_temp.employee(2),'2027-01-02','2027-01-01');
   RAISE EXCEPTION 'Reversed dates accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
RESET ROLE;

SAVEPOINT initial;
DO $$
DECLARE job uuid; m jsonb; s jsonb; history jsonb; actual date; visit date;
 expected_wages bigint;
BEGIN
 job:=pg_temp.job(3,14260.31,1120.62);
 SELECT appointment_date INTO STRICT visit FROM public.rabota_orders WHERE id=job;
 expected_wages:=private.rabota_payment_salary_due();
 m:=public.rabota_earn_statement_v1(NULL,visit,visit);
 ASSERT m @> '{"role":"manager","earned":0,"expected":25000,"orders":[{"status":"upcoming","name":"QA personal","service":1426031,"earned":25000}]}';
 ASSERT m#>>'{orders,0,order_id}'=job::text AND m#>>'{orders,0,tariff}' IS NOT NULL;
 ASSERT NOT (m#>'{orders,0}' ?| ARRAY['held','bonus','travel','profit','helper','master','rate','salary_due']);
 PERFORM pg_temp.login(2);
 s:=public.rabota_earn_statement_v1(NULL,visit,visit);
 ASSERT s @> '{"role":"master","first_day":"2026-12-01","work":0,"earned":0,"held":0,"expected_work":713016,"expected":975078,
   "orders":[{"work":713016,"bonus":150000,"travel":112062,"rate":50,"earned":975078,"status":"upcoming"}]}';
 ASSERT NOT (s#>'{orders,0}' ?| ARRAY['tariff','manager','company_share','profit','phone','address','created_by']);
 ASSERT private.rabota_payment_salary_due()=expected_wages;
 ASSERT NOT EXISTS(SELECT FROM private.rabota_order_money_events);
 PERFORM pg_temp.pay(job);
 SELECT (paid_at AT TIME ZONE 'Europe/Moscow')::date INTO STRICT actual FROM public.rabota_orders WHERE id=job;
 s:=public.rabota_earn_statement_v1(pg_temp.employee(2),actual,actual);
 m:=public.rabota_earn_statement_v1(pg_temp.employee(3),actual,actual);
 ASSERT s @> '{"work":713016,"bonus":150000,"travel":112062,"earned":975078,"held":975078,"due":0,"expected":0,
    "orders":[{"status":"paid","work":713016,"bonus":150000,"travel":112062,"earned":975078,"held":975078,"rate":50}]}';
 ASSERT s#>>'{orders,0,day}'=actual::text AND s#>>'{orders,0,appointment_date}'=visit::text;
 ASSERT m @> '{"earned":25000,"expected":0,"orders":[{"status":"paid","service":1426031,"earned":25000}]}';
 ASSERT public.rabota_earn_statement_v1(pg_temp.employee(2),visit,visit)->'orders'='[]'::jsonb;
 PERFORM pg_temp.login(3);
 ASSERT public.rabota_earn_statement_v1(NULL,actual,actual)=m;
 PERFORM pg_temp.login(2);
 ASSERT public.rabota_earn_statement_v1(NULL,actual,actual)=s;
 -- Another creator's appointments or paying a colleague's order never give
 -- this manager the bonus. An assignment alone never makes the creator a master.
 PERFORM pg_temp.job(1,11111);
 PERFORM pg_temp.job(3,15000,80);
 PERFORM pg_temp.job(3,25000,0,'flush',6);
 PERFORM pg_temp.job(3,800,0,'diagnostic');
 m:=public.rabota_earn_statement_v1();
 ASSERT jsonb_array_length(m->'orders')=4 AND m @> '{"earned":25000,"expected":145000,
   "orders":[{"service":1500000,"earned":50000},{"service":2500000,"earned":70000},{"service_type":"diagnostic","earned":25000}]}';
 PERFORM pg_temp.login(2);
 s:=public.rabota_earn_statement_v1();
 ASSERT jsonb_array_length(s->'orders')=4 AND NOT (s->'orders' @> '[{"service":2500000}]'::jsonb);
 ASSERT s->'orders' @> '[{"service_type":"diagnostic","work":40000,"bonus":0,"travel":0}]'::jsonb;
 PERFORM pg_temp.grant_access(3,'{"orders.scope":"assigned"}');
 PERFORM pg_temp.login(3);
 history:=public.rabota_earn_statement_v1();
 ASSERT history @> '{"earned":25000,"expected":0}' AND jsonb_array_length(history->'orders')=1;
 ASSERT NOT (history#>'{orders,0}' ?| ARRAY['order_id','order_number','name','appointment_date','paid_at','service','tariff','service_type']);
 PERFORM pg_temp.grant_access(2,'{"orders.enabled":false}');
 PERFORM pg_temp.login(2);
 history:=public.rabota_earn_statement_v1();
 ASSERT history @> '{"earned":975078,"expected":0}' AND jsonb_array_length(history->'orders')=1;
 ASSERT NOT (history#>'{orders,0}' ?| ARRAY['order_id','order_number','name','appointment_date','paid_at','service','rate','service_type']);
 PERFORM pg_temp.grant_access(3,'{"salary.enabled":false}');
 PERFORM pg_temp.denied(3,3);
 PERFORM pg_temp.grant_access(2,'{"wallet.accruals":false}');
 PERFORM pg_temp.denied(2,2);
END $$;
ROLLBACK TO initial;

DO $$
DECLARE job uuid; s jsonb; m jsonb;
BEGIN
 job:=pg_temp.job(3,0,0,'diagnostic');
 UPDATE public.rabota_orders SET status='Выполнен' WHERE id=job;
 ASSERT public.rabota_earn_statement_v1() @> '{"orders":[{"status":"free","earned":0}]}';
 job:=pg_temp.job(3,0,632.81,'diagnostic');
 PERFORM pg_temp.pay(job);
 s:=public.rabota_earn_statement_v1(pg_temp.employee(2));
 ASSERT s @> '{"work":0,"travel":63281,"bonus":0,"held":63281,"orders":[{"service_type":"diagnostic","earned":63281}]}';
 ASSERT public.rabota_earn_statement_v1(pg_temp.employee(3)) @> '{"earned":0,"orders":[{"service_type":"diagnostic","status":"paid","earned":0}]}';
 job:=pg_temp.job(3,8142,100);
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_helper_assign_v1(job,0,'assign',pg_temp.employee(5));
 PERFORM pg_temp.login(5);
 PERFORM public.rabota_helper_report_v1(job);
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_helper_assign_v1(job,2,'confirm');
 PERFORM pg_temp.pay(job);
 s:=public.rabota_earn_statement_v1(pg_temp.employee(2));
 ASSERT s->'orders' @> '[{"work":407100,"bonus":0,"travel":10000,"held":417100}]'::jsonb;
 ASSERT s @> '{"earned":480381,"work":407100,"bonus":0,"held":480381}';
END $$;
ROLLBACK TO initial;

DO $$
DECLARE job uuid; stamp timestamptz; s jsonb; actual date; old_day date:=date '2026-12-14';
BEGIN
 job:=pg_temp.job(1,8123.86);
 stamp:=clock_timestamp();
 actual:=(stamp AT TIME ZONE 'Europe/Moscow')::date;
 PERFORM set_config('rabota.order_payment_intent','payment:'||job,true);
 UPDATE public.rabota_orders SET status='Выполнен',paid=true,payment_amount=price,paid_at=stamp,completed_at=stamp,
   paid_by=auth.uid(),payment_received_by='company',payment_method='cash' WHERE id=job;
 PERFORM set_config('rabota.order_payment_intent','',true);
 PERFORM private.rabota_wallet_import_v1();
 ASSERT EXISTS(SELECT FROM private.rabota_wallet_issues WHERE id=job AND kind='legacy_receiver' AND resolved_at IS NULL);
 PERFORM pg_temp.login(2);
 s:=public.rabota_earn_statement_v1();
 ASSERT s @> '{"work":0,"held":0,"orders":[{"status":"review"}]}';
 ASSERT NOT (s#>'{orders,0}' ?| ARRAY['earned','held','service','travel']);
 INSERT INTO private.rabota_prior_receipts(order_id,master_id,paid_day,recorded_payment_at,retained,share,approved_by,basis,request_id)
   VALUES(job,pg_temp.employee(2),old_day,stamp,556193,256193,pg_temp.employee(1),'QA receipt',gen_random_uuid());
 ASSERT public.rabota_earn_statement_v1(NULL,actual,actual)->'orders'='[]'::jsonb;
 s:=public.rabota_earn_statement_v1(NULL,old_day,old_day);
 ASSERT s @> '{"work":406193,"bonus":150000,"earned":556193,"held":556193,"due":0,
   "orders":[{"status":"paid","closed":true,"day":"2026-12-14","work":406193,"held":556193}]}';
 ASSERT NOT (s#>'{orders,0}' ? 'paid_at');
 ASSERT NOT EXISTS(SELECT FROM private.rabota_wallet_journal);
 ASSERT public.rabota_earn_statement_v1() @> '{"earned":556193,"held":556193}';
END $$;

ROLLBACK TO initial;
-- The wage is historical even though the cash mechanism is newer. Do not
-- label a bank transfer, cash receipt or exact previous payout without proof.
DO $$
DECLARE job uuid; s jsonb;
BEGIN
 job:=pg_temp.job(1,9015.03,702.54);
 PERFORM set_config('rabota.order_payment_intent','payment:'||job,true);
 UPDATE public.rabota_orders SET status='Выполнен',paid=true,payment_amount=price+travel_amount,
   paid_at='2026-12-01T00:00:00+03',completed_at='2026-12-01T00:00:00+03',
   paid_by=auth.uid(),payment_received_by='company',payment_method='cash' WHERE id=job;
 PERFORM set_config('rabota.order_payment_intent','',true);
 PERFORM pg_temp.login(2);
 s:=public.rabota_earn_statement_v1(NULL,'2026-12-01','2026-12-01');
 ASSERT s @> '{"work":450752,"bonus":150000,"travel":70254,"earned":671006,"held":0,
    "orders":[{"status":"paid","name":"QA personal","day":"2026-12-01","work":450752,"rate":50}]}';
 ASSERT NOT (s#>'{orders,0}' ?| ARRAY['held','paid','due','closed']);
 ASSERT public.rabota_earn_statement_v1(NULL,NULL,'2026-11-30')->'orders'='[]'::jsonb;
END $$;
ROLLBACK TO initial;

-- Corrections replace a projection, never the underlying payment. A full
-- refund with retained manager bonus leaves that bonus but removes labor.
DO $$
DECLARE job uuid; s jsonb; rev timestamptz;
BEGIN
 job:=pg_temp.job(3,14612);
 PERFORM pg_temp.pay(job);
 SELECT updated_at INTO rev FROM public.rabota_orders WHERE id=job;
 PERFORM public.rabota_order_money_v1(job,rev,gen_random_uuid(),'correct',
   '{"service":1634400,"travel":0,"total":1634400,"cash":1634400,"card":0,"receiver":"master",
      "radiators":5,"loops":null,"discount":0,"reason":"QA revision"}');
 s:=public.rabota_earn_statement_v1(pg_temp.employee(3));
 ASSERT jsonb_array_length(s->'orders')=1 AND s @> '{"earned":50000,"orders":[{"earned":50000,"service":1634400}]}';
 ASSERT public.rabota_earn_statement_v1(pg_temp.employee(2)) @> '{"work":817200,"bonus":150000,"held":967200}';
 PERFORM public.rabota_order_money_v1(job,(SELECT updated_at FROM public.rabota_orders WHERE id=job),gen_random_uuid(),
   'refund','{"total":1634400,"payer":"master","allocation":"original","manager":"keep","reason":"QA return"}');
 ASSERT public.rabota_earn_statement_v1(pg_temp.employee(3)) @> '{"earned":50000,"orders":[{"status":"refunded","earned":50000}]}';
 ASSERT public.rabota_earn_statement_v1(pg_temp.employee(2)) @> '{"earned":0,"work":0,"held":0,"orders":[{"status":"refunded"}]}';
 UPDATE public.rabota_members SET blocked_at=now() WHERE user_id=pg_temp.employee(3);
 PERFORM pg_temp.denied(3,3);
 DELETE FROM auth.sessions WHERE user_id=pg_temp.employee(2);
 PERFORM pg_temp.denied(2,2);
END $$;

ROLLBACK;
