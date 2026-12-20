-- Only in a disposable PostgreSQL replica after access-seed, wallet-settings
-- and migrations through rabota_order_money. Every fixture is rolled back.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$ BEGIN
 IF (SELECT count(*) FROM auth.users)<>6 OR NOT EXISTS(
   SELECT FROM public.rabota_members WHERE user_id='00000000-0000-4000-8000-000000000002' AND master_name='QA 2')
   OR EXISTS(SELECT FROM public.rabota_orders) THEN
   RAISE EXCEPTION 'Isolated fixture required';
 END IF;
END $$;

-- Empty hook configuration. The disposable fixture cannot perform Web Push.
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

INSERT INTO private.rabota_manager_rules(member_id,revision,threshold1,threshold2,fee1,fee2,fee3,minimum,first_day,request_id)
VALUES(pg_temp.employee(3),1,15000,25000,250,500,700,15000,20,gen_random_uuid());

CREATE FUNCTION pg_temp.job(price numeric,trip numeric DEFAULT 0,service text DEFAULT 'flush',creator int DEFAULT 3)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE job_id uuid;
BEGIN
 PERFORM pg_temp.login(creator);
 INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,travel_amount,service_type,radiators)
 VALUES('QA','QA 2',date '2027-01-01'+(SELECT count(*)::int FROM public.rabota_orders),'11:00','В работе',
        price,trip,service,CASE WHEN service='flush' THEN 5 END)
 RETURNING id INTO job_id;
 RETURN job_id;
END $$;

CREATE FUNCTION pg_temp.form(s int,d int DEFAULT 0,c int DEFAULT NULL,receiver text DEFAULT 'master',r int DEFAULT 5)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT jsonb_build_object('service',s,'travel',d,'total',s+d,'cash',coalesce(c,s+d),'card',s+d-coalesce(c,s+d),
                            'receiver',receiver,'radiators',r,'loops',NULL,'discount',0)
$$;
CREATE FUNCTION pg_temp.submit(id uuid,action text,body jsonb,request_id uuid DEFAULT gen_random_uuid())
RETURNS jsonb LANGUAGE sql AS $$
 SELECT public.rabota_order_money_v1($1,(SELECT updated_at FROM public.rabota_orders WHERE rabota_orders.id=$1),$4,$2,$3)
$$;

DO $$
DECLARE
  job uuid;
  request_id uuid:=gen_random_uuid();
  terms jsonb;
  rev timestamptz;
  res jsonb;
  amount int;
  info jsonb;
  totals record;
BEGIN
  job:=pg_temp.job(10000,1000);
  PERFORM pg_temp.login(2);
  terms:=pg_temp.form(1000000,100000);
  SELECT updated_at INTO rev FROM public.rabota_orders WHERE id=job;
  info:=public.rabota_order_money_info_v1(job);
  ASSERT info->>'receiver'='master' AND info->'can_pay'='true' AND info->'can_choose'='false',info::text;
  BEGIN
    PERFORM pg_temp.submit(job,'pay',terms||'{"receiver":"company"}');
    RAISE EXCEPTION 'Recipient override accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM pg_temp.submit(job,'pay',terms||'{"cash":1099999.999}');
    RAISE EXCEPTION 'Fractional cent accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  res:=public.rabota_order_money_v1(job,rev,request_id,'pay',terms);
  ASSERT (res->>'amount')::numeric=11000;
  ASSERT (public.rabota_order_money_v1(job,rev,request_id,'check','{"action":"pay"}')->>'replayed')::boolean;
  ASSERT (public.rabota_order_money_v1(job,rev,request_id,'pay',terms)->>'replayed')::boolean;
  BEGIN
    PERFORM public.rabota_order_money_v1(job,rev,request_id,'pay',terms||'{"cash":0,"card":1100000}');
    RAISE EXCEPTION 'Reused key accepted with new split';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  ASSERT (SELECT count(*)=1 AND sum(delta)=350000 FROM private.rabota_wallet_journal);
  ASSERT (SELECT sum(delta)=1000 FROM private.rabota_payroll_travel_events WHERE order_id=job);
  PERFORM pg_temp.login(1);
  res:=public.rabota_payroll_snapshot_v3();
  ASSERT (res->>'held')::numeric=7500 AND (res->>'paid')::numeric=7500 AND (res->>'due')::numeric=0;
  ASSERT res->'wallet_payments'->0->'held'='750000';
  BEGIN
    PERFORM public.rabota_payroll_payout_v3(1,'cash','QA',gen_random_uuid(),pg_temp.employee(2));
    RAISE EXCEPTION 'Repeated payout accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;

  job:=pg_temp.job(10000,1000);
  terms:=pg_temp.form(1400000,100000,500000,'master',8)||'{"discount":200000}';
  BEGIN
    PERFORM pg_temp.submit(job,'pay',terms);
    RAISE EXCEPTION 'No discount reason accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM pg_temp.submit(job,'pay',terms||'{"discount_reason":"volume"}');
  ASSERT (SELECT delta=550000 AND facts->'held'='950000' AND facts->'manager'='25000'
    AND prior->'radiators'='5' AND facts->'radiators'='8' FROM private.rabota_order_money_current WHERE order_id=job);
  ASSERT (SELECT paid_by=pg_temp.employee(3) AND payment_received_by='master' AND payment_method='mixed'
    FROM public.rabota_orders WHERE id=job);
  FOREACH amount IN ARRAY ARRAY[1499999,1500000,2499999,2500000] LOOP
    job:=pg_temp.job(amount/100.0,1000);
    PERFORM pg_temp.submit(job,'pay',pg_temp.form(amount,100000));
    ASSERT (SELECT facts->'manager'=to_jsonb(CASE WHEN amount<1500000 THEN 25000 WHEN amount<2500000 THEN 50000 ELSE 70000 END)
      FROM private.rabota_order_money_current WHERE order_id=job);
  END LOOP;
  job:=pg_temp.job(3000,0,'diagnostic');
  PERFORM pg_temp.submit(job,'pay',pg_temp.form(300000,0,NULL,'master',NULL));
  ASSERT (SELECT delta=150000 AND facts->'manager'='25000' FROM private.rabota_order_money_current WHERE order_id=job);
  job:=pg_temp.job(0,1000,'diagnostic');
  PERFORM pg_temp.submit(job,'pay',pg_temp.form(0,100000,NULL,'master',NULL));
  ASSERT (SELECT delta=0 AND facts->'held'='100000' AND facts->'manager'='0' FROM private.rabota_order_money_current WHERE order_id=job);
  job:=pg_temp.job(0,0,'diagnostic');
  UPDATE public.rabota_orders SET status='Выполнен' WHERE id=job;
  ASSERT NOT EXISTS(SELECT FROM private.rabota_order_money_current WHERE order_id=job);
  ASSERT NOT EXISTS(SELECT FROM private.rabota_payroll_earnings_v3 WHERE order_id=job);

  job:=pg_temp.job(13000);
  PERFORM pg_temp.login(1);
  PERFORM pg_temp.submit(job,'pay',pg_temp.form(1300000,0,500000,'company'));
  ASSERT (SELECT delta=0 AND facts->'cash'='500000' AND facts->'card'='800000'
    FROM private.rabota_order_money_current WHERE order_id=job);
  ASSERT (public.rabota_payroll_snapshot_v3()->>'due')::numeric=8000;
  PERFORM pg_temp.submit(job,'refund','{"reason":"QA","total":1300000,"manager":"cancel","payer":"company","allocation":"original"}');
  ASSERT (public.rabota_payroll_snapshot_v3()->>'due')::numeric=0;
  ASSERT (SELECT delta=0 AND facts->'manager'='0' FROM private.rabota_order_money_current WHERE order_id=job);
END $$;

SAVEPOINT payment_scope;
SET LOCAL ROLE authenticated;
DO $$
DECLARE s jsonb;
BEGIN
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_set_access_v1(pg_temp.employee(2),
    (public.rabota_access_v1(pg_temp.employee(2))->>'revision')::int,
    '{"salary.enabled":false,"orders.full":false,"payments.enabled":true,"payments.income":true}',gen_random_uuid());
  PERFORM pg_temp.login(2);
  s:=public.rabota_payroll_snapshot_v3();
  ASSERT s->>'state'='not_applicable';
  ASSERT NOT s ?| ARRAY['held','orders','held_events','manager_payroll_costs','wallet_totals','earned','due'];
  ASSERT EXISTS(SELECT FROM jsonb_array_elements(s->'wallet_payments') a
    WHERE a->'cash'='500000' AND a->'card'='1000000' AND a->>'receiver'='master');
  ASSERT NOT EXISTS(SELECT FROM jsonb_array_elements(s->'wallet_payments') a
    WHERE a-ARRAY['order_id','cash','card','receiver']<>'{}'::jsonb);
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_set_access_v1(pg_temp.employee(2),
    (public.rabota_access_v1(pg_temp.employee(2))->>'revision')::int,
    '{"salary.enabled":true,"payments.income":false}',gen_random_uuid());
  PERFORM pg_temp.login(2);
  s:=public.rabota_payroll_snapshot_v3();
  ASSERT s->>'state'='active' AND (s->>'held')::numeric>0;
  ASSERT s->>'payroll_projection'='salary_only';
  ASSERT jsonb_array_length(s->'orders')>0 AND jsonb_array_length(s->'refunds')>0;
  ASSERT NOT EXISTS(SELECT FROM jsonb_array_elements(s->'orders') a
    WHERE a ?| ARRAY['company_share','paid_amount'] OR NOT a?'earned_amount');
  ASSERT NOT EXISTS(SELECT FROM jsonb_array_elements(s->'refunds') a WHERE a?'amount' OR NOT a?'earned_reversed');
  ASSERT NOT s ?| ARRAY['accounting_receipts','accounting_refunds','wallet_payments','wallet_totals'];
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_set_access_v1(pg_temp.employee(2),
    (public.rabota_access_v1(pg_temp.employee(2))->>'revision')::int,
    '{"payments.income":true}',gen_random_uuid());
  PERFORM pg_temp.login(2);
  s:=public.rabota_payroll_snapshot_v3();
  ASSERT s->>'payroll_projection'='salary_receipts' AND s?'accounting_receipts';
  ASSERT NOT EXISTS(SELECT FROM jsonb_array_elements(s->'orders') a
    WHERE a?'company_share' OR NOT a?'paid_amount');
  ASSERT EXISTS(SELECT FROM jsonb_array_elements(s->'refunds') a WHERE (a->>'amount')::numeric=13000);
  -- A delegate receives selected employee totals, never the owner's ledger.
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_set_access_v1(pg_temp.employee(4),
    (public.rabota_access_v1(pg_temp.employee(4))->>'revision')::int,
    jsonb_build_object('salary.enabled',true,'salary.staff',jsonb_build_array(pg_temp.employee(2)),
      'payments.enabled',false,'reports.enabled',false,'wallet.enabled',false),gen_random_uuid());
  PERFORM pg_temp.login(4);
  ASSERT NOT public.rabota_payroll_snapshot_v3() ?| ARRAY['orders','accounting_receipts','wallet_payments','earned'];
  s:=public.rabota_finance_access_v1();
  ASSERT jsonb_array_length(s->'salaries')=1 AND (s#>>'{salaries,0,employee_id}')::uuid=pg_temp.employee(2);
  ASSERT (s#>'{salaries,0}')-ARRAY['employee_id','employee_name','role','earned','paid','due']='{}'::jsonb;
  ASSERT s->'receipts'='[]' AND coalesce(s->'profit','[]')='[]';
END $$;
RESET ROLE;
-- A second master can see receipts before their first payroll event.
-- Do not project salary fields into the non-applicable payroll envelope.
DO $$
DECLARE job uuid; s jsonb;
BEGIN
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_set_access_v1(pg_temp.employee(6),
    (public.rabota_access_v1(pg_temp.employee(6))->>'revision')::int,
    '{"salary.enabled":true,"orders.full":false,"payments.enabled":true,"payments.income":true}',gen_random_uuid());
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,service_type,radiators)
    VALUES('QA','QA 6','2027-07-12','11:00','В работе',13000,'flush',5) RETURNING id INTO job;
  PERFORM pg_temp.submit(job,'pay',pg_temp.form(1300000,0,500000,'company'));
  PERFORM pg_temp.login(6);
  s:=public.rabota_payroll_snapshot_v3();
  ASSERT s->>'state'='not_applicable';
  ASSERT s->'wallet_payments'=jsonb_build_array(jsonb_build_object(
    'order_id',job,'receiver','company','cash',500000,'card',800000));
  PERFORM pg_temp.login(1);
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,service_type)
    VALUES('QA','QA 6','2027-07-14','11:00','В работе',3000,'diagnostic') RETURNING id INTO job;
  PERFORM pg_temp.submit(job,'pay',pg_temp.form(300000,0,100000,'company',NULL));
  PERFORM pg_temp.login(6);
  s:=public.rabota_payroll_snapshot_v3();
  ASSERT s->>'state'='active' AND s->>'payroll_projection'='salary_receipts';
  ASSERT (s->>'earned')::numeric=1500 AND (s->>'due')::numeric=1500;
  ASSERT jsonb_array_length(s->'accounting_receipts')=2;
  ASSERT NOT EXISTS(SELECT FROM jsonb_array_elements(s->'orders') a
    WHERE a?'company_share' OR (a->>'order_id')::uuid<>job);
END $$;
ROLLBACK TO payment_scope;

SAVEPOINT legacy_test;
DO $$
DECLARE
  job uuid;
  rev timestamptz;
  received timestamptz;
  assistant_id uuid:=pg_temp.employee(4);
  receipt jsonb;
  sums jsonb;
  req uuid:=gen_random_uuid();
BEGIN
  job:=pg_temp.job(10000,1000);
  PERFORM pg_temp.login(1);
  SELECT updated_at INTO rev FROM public.rabota_orders WHERE id=job;
  BEGIN
    PERFORM public.rabota_record_order_payment(job,11000,'cash');
    RAISE EXCEPTION 'Legacy owner default accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM public.rabota_record_order_payment(job,11000,'cash','flush',10000);
    RAISE EXCEPTION 'Legacy owner extended payment accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM public.rabota_order_money_v1(job,rev,req,'pay',pg_temp.form(1000000,100000)-'receiver');
    RAISE EXCEPTION 'Missing recipient accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;

  -- Simulate a receipt recorded by the former company-default UI after
  -- a trip paid from payroll. The original order must remain unchanged.
  PERFORM public.rabota_payroll_payout_v3(1000,'cash','QA',gen_random_uuid(),pg_temp.employee(2));
  received:=clock_timestamp();
  PERFORM set_config('rabota.order_payment_intent','payment:'||job,true);
  UPDATE public.rabota_orders SET status='Выполнен',paid=true,payment_amount=11000,paid_at=received,
    completed_at=received,paid_by=auth.uid(),payment_received_by='company',payment_method='cash'
    WHERE id=job RETURNING updated_at INTO rev;
  PERFORM set_config('rabota.order_payment_intent','',true);
  IF to_regprocedure('private.rabota_wallet_import_v1()') IS NOT NULL THEN
    PERFORM private.rabota_wallet_import_v1();
    ASSERT (SELECT kind='legacy_receiver' AND resolved_at IS NULL FROM private.rabota_wallet_issues WHERE id=job);
    BEGIN
      PERFORM public.rabota_payroll_payout_v3(1,'cash','QA',gen_random_uuid(),pg_temp.employee(2));
      RAISE EXCEPTION 'Unresolved receipt paid again';
    EXCEPTION WHEN check_violation THEN NULL; END;
    PERFORM public.rabota_wallet_resolve_v1(job,rev,'master','QA',req);
    PERFORM public.rabota_wallet_resolve_v1(job,rev,'master','QA',req);
    PERFORM private.rabota_wallet_import_v1();
    ASSERT (SELECT resolved_at IS NOT NULL FROM private.rabota_wallet_issues WHERE id=job);
  ELSE
    PERFORM private.rabota_register_paid_order(job,'master');
  END IF;
  ASSERT (SELECT count(*)=1 AND sum(delta)=450000 FROM private.rabota_wallet_journal WHERE order_id=job);
  ASSERT (SELECT payment_received_by='company' AND rev=updated_at FROM public.rabota_orders WHERE id=job);
  sums:=public.rabota_payroll_snapshot_v3();
  ASSERT (sums->>'balance')::numeric=0;
  ASSERT (SELECT sum((x->>'amount')::numeric) FROM jsonb_array_elements(sums->'held_events') x)=(sums->>'held')::numeric;

  -- The manager has received part of her only commission. Cancel just
  -- the remainder. The original paid portion cannot become an overpayment.
  INSERT INTO private.rabota_manager_rules(member_id,revision,threshold1,threshold2,fee1,fee2,fee3,minimum,first_day,request_id)
  VALUES(assistant_id,1,15000,25000,250,500,700,0,20,gen_random_uuid());
  job:=pg_temp.job(10000,0,'flush',4);
  PERFORM pg_temp.login(2);
  receipt:=public.rabota_record_order_payment(job,10000,'cash','flush',10000);
  ASSERT receipt->>'receiver'='master';
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_manager_payroll_payout_v1(assistant_id,100,'cash','QA',gen_random_uuid());
  PERFORM pg_temp.submit(job,'refund','{"total":1000000,"reason":"QA","manager":"cancel","payer":"master","allocation":"original"}');
  ASSERT (SELECT earned=100 AND paid=100 FROM private.rabota_manager_totals(assistant_id));
  ASSERT (SELECT facts->'manager_cancelled'='15000' AND facts->'manager'='10000'
    FROM private.rabota_order_money_current WHERE order_id=job);
END $$;
ROLLBACK TO legacy_test;

SAVEPOINT prepaid_test;
DO $$
DECLARE
  job uuid;
  another uuid;
  amount int;
  info jsonb;
  sums jsonb;
  actor int;
BEGIN
  FOREACH amount IN ARRAY ARRAY[1000,500] LOOP
    job:=pg_temp.job(10000,1000);
    PERFORM pg_temp.login(1);
    PERFORM public.rabota_payroll_payout_v3(amount,'cash','QA',gen_random_uuid(),pg_temp.employee(2));
    ASSERT (SELECT credited=amount*100 FROM private.rabota_trip_payout_links WHERE order_id=job);
    PERFORM pg_temp.login(2);
    PERFORM pg_temp.submit(job,'pay',pg_temp.form(1000000,100000));
    ASSERT (SELECT delta=350000+amount*100 AND facts->'held'=to_jsonb(750000-amount*100)
      AND facts->'prepaid_travel'=to_jsonb(amount*100) FROM private.rabota_order_money_current WHERE order_id=job);
    PERFORM pg_temp.login(1);
    sums:=public.rabota_payroll_snapshot_v3();
    ASSERT (sums->>'due')::numeric=0 AND (sums->>'overpaid')::numeric=0;
    PERFORM pg_temp.submit(job,'refund',jsonb_build_object('total',1100000,'reason','QA','manager','keep',
      'payer','company','allocation','original','travel_taken',amount=1000));
    ASSERT (SELECT delta=CASE WHEN amount=1000 THEN 650000 ELSE 750000 END
      FROM private.rabota_order_money_current WHERE order_id=job);
    ASSERT (public.rabota_payroll_snapshot_v3()->>'balance')::numeric=0;
  END LOOP;
  -- When a booking has been entirely paid out, a later booking cannot
  -- reactivate that first trip's debt to the master.
  job:=pg_temp.job(10000,1000);
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_payroll_payout_v3(1000,'cash','QA',gen_random_uuid(),pg_temp.employee(2));
  another:=pg_temp.job(10000,500);
  PERFORM pg_temp.login(2);
  PERFORM pg_temp.submit(job,'pay',pg_temp.form(1000000,100000));
  PERFORM pg_temp.submit(job,'correct',pg_temp.form(1000000,50000)||'{"reason":"QA"}');
  PERFORM pg_temp.login(1);
  ASSERT (public.rabota_payroll_snapshot_v3()->>'balance')::numeric=500;
  ASSERT (SELECT delta=0 AND facts->'payroll_reallocated'='50000'
    FROM private.rabota_order_money_current WHERE order_id=job);
  PERFORM pg_temp.submit(another,'pay',pg_temp.form(1000000,50000));
  ASSERT (public.rabota_payroll_snapshot_v3()->>'balance')::numeric=0;

  -- Low-price flush: negative contribution is retained, no fictitious
  -- extra income. Half-cent rounding applies to the master's share once.
  job:=pg_temp.job(1000.01);
  PERFORM pg_temp.submit(job,'pay',pg_temp.form(100001));
  ASSERT (SELECT delta=-100000 AND facts->'master'='200001' AND facts->'manager'='25000'
    FROM private.rabota_order_money_current WHERE order_id=job);

  -- Commission belongs to author, not to the employee who records payment.
  job:=pg_temp.job(10000,0,'flush',1);
  PERFORM pg_temp.login(3);
  PERFORM pg_temp.submit(job,'pay',pg_temp.form(1000000));
  ASSERT NOT EXISTS(SELECT FROM private.rabota_manager_events WHERE order_id=job);

  -- Another master's accounting and salary rules are unchanged. Mixed
  -- payment remains a single posting and the original full-refund RPC works.
  PERFORM pg_temp.login(1);
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,service_type)
    VALUES('QA','QA 6','2027-07-12','11:00','В работе',3000,'diagnostic') RETURNING id INTO job;
  PERFORM pg_temp.submit(job,'pay',pg_temp.form(300000,0,110000,'company',NULL));
  ASSERT (SELECT NOT wallet AND delta=0 AND facts->>'method'='mixed'
    FROM private.rabota_order_money_current WHERE order_id=job);
  ASSERT NOT EXISTS (SELECT FROM private.rabota_wallet_journal WHERE order_id=job);
  ASSERT (SELECT earned_amount=1500 FROM private.rabota_payroll_earnings_v3 WHERE order_id=job);
  PERFORM public.rabota_payroll_refund_v3(job,3000,'QA',gen_random_uuid());
  ASSERT (SELECT status='Отменён' AND payment_method='mixed' FROM public.rabota_orders WHERE id=job);
END $$;
ROLLBACK TO prepaid_test;

SAVEPOINT correction_test;
DO $$
DECLARE
  job uuid;
  another uuid;
  terms jsonb;
  transfer jsonb;
  snapshot jsonb;
  due bigint;
  prior_revision bigint;
  manager jsonb;
  id_change uuid:=gen_random_uuid();
  share text;
  payer text;
  refund jsonb;
  expected bigint;
BEGIN
  job:=pg_temp.job(10000);
  PERFORM pg_temp.login(2);
  PERFORM pg_temp.submit(job,'pay',pg_temp.form(1000000));
  BEGIN
    PERFORM pg_temp.submit(job,'correct',pg_temp.form(1500000));
    RAISE EXCEPTION 'Missing reason accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  terms:=pg_temp.form(1500000)||'{"reason":"QA"}';
  PERFORM pg_temp.submit(job,'correct',terms,id_change);
  ASSERT (SELECT delta=250000 AND facts->'master'='900000' AND facts->'manager'='50000'
    FROM private.rabota_order_money_current WHERE order_id=job);
  ASSERT (SELECT earned_amount=6500 FROM private.rabota_payroll_earnings_v3 WHERE order_id=job);
  ASSERT (SELECT earned_amount=9000 FROM private.rabota_order_earnings WHERE order_id=job);
  SELECT sum(delta),max(id) INTO due,prior_revision FROM private.rabota_wallet_journal;
  transfer:=public.rabota_wallet_act_v1('send',jsonb_build_object('amount',due,'revision',prior_revision),gen_random_uuid());
  BEGIN
    PERFORM pg_temp.submit(job,'correct',pg_temp.form(2500000)||'{"reason":"QA"}');
    RAISE EXCEPTION 'Pending order edited';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  another:=pg_temp.job(13000);
  PERFORM pg_temp.login(2);
  PERFORM pg_temp.submit(another,'pay',pg_temp.form(1300000,0,500000));
  ASSERT (public.rabota_order_money_info_v1(another)->>'can_correct')::boolean;
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_wallet_act_v1('reject',transfer||jsonb_build_object('amount',due,'reason','QA'),gen_random_uuid());
  PERFORM pg_temp.login(2);
  PERFORM pg_temp.submit(job,'correct',pg_temp.form(2500000)||'{"reason":"QA"}');
  ASSERT (SELECT facts->'manager'='70000' FROM private.rabota_order_money_current WHERE order_id=job);
  SELECT sum(delta),max(id) INTO due,prior_revision FROM private.rabota_wallet_journal;
  SELECT jsonb_agg(detail ORDER BY id) INTO snapshot FROM private.rabota_wallet_journal WHERE id<=prior_revision;
  transfer:=public.rabota_wallet_act_v1('send',jsonb_build_object('amount',due,'revision',prior_revision),gen_random_uuid());
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_wallet_act_v1('receive',transfer||jsonb_build_object('amount',due,'cash',due),gen_random_uuid());
  ASSERT (SELECT sum(delta)=0 FROM private.rabota_wallet_journal);
  PERFORM pg_temp.login(2);
  BEGIN
    PERFORM pg_temp.submit(job,'correct',terms);
    RAISE EXCEPTION 'Closed order edited by sender';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM pg_temp.login(1);
  PERFORM pg_temp.submit(job,'correct',terms);
  ASSERT (SELECT sum(delta)=-500000 FROM private.rabota_wallet_journal);
  ASSERT (SELECT jsonb_agg(detail ORDER BY id)=snapshot FROM private.rabota_wallet_journal WHERE id<=prior_revision);
  ASSERT (SELECT sum(amount)=500 FROM private.rabota_manager_postings WHERE order_id=job);
  manager:=private.rabota_manager_snapshot(pg_temp.employee(3));
  ASSERT (manager->>'earned')::numeric=(SELECT sum((x->>'amount')::numeric) FROM jsonb_array_elements(manager->'accruals') x);
  ASSERT (public.rabota_payroll_snapshot_v3()->>'due')::numeric=0;
  BEGIN
    PERFORM public.rabota_payroll_refund_v3(job,15000,'QA',gen_random_uuid());
    RAISE EXCEPTION 'Legacy refund bypassed wallet';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  FOREACH payer IN ARRAY ARRAY['master','company'] LOOP
    FOREACH share IN ARRAY ARRAY['original','half','master','company','custom'] LOOP
      job:=pg_temp.job(10000);
      PERFORM pg_temp.login(2);
      PERFORM pg_temp.submit(job,'pay',pg_temp.form(1000000));
      refund:=jsonb_build_object('reason','QA','manager','keep','total',1000000,'master',200000,'company',800000,
        'allocation',share,'payer',payer);
      BEGIN
        PERFORM pg_temp.submit(job,'refund',refund);
        RAISE EXCEPTION 'Master refund not delegated';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      PERFORM pg_temp.login(1);
      BEGIN
        PERFORM pg_temp.submit(job,'refund',refund||'{"total":999999}');
        RAISE EXCEPTION 'Partial refund accepted';
      EXCEPTION WHEN check_violation THEN NULL; END;
      PERFORM pg_temp.submit(job,'refund',refund);
      expected:=CASE share WHEN 'original' THEN 650000 WHEN 'half' THEN 500000 WHEN 'master' THEN 1000000
         WHEN 'company' THEN 0 ELSE 200000 END-CASE WHEN payer='master' THEN 1000000 ELSE 0 END;
      ASSERT (SELECT delta=expected AND facts->'manager'='25000' FROM private.rabota_order_money_current WHERE order_id=job);
      ASSERT (SELECT count(*)=1 FROM private.rabota_payroll_refunds_v3 WHERE order_id=job);
      ASSERT (SELECT sum(amount)=250 FROM private.rabota_manager_postings WHERE order_id=job);
    END LOOP;
  END LOOP;
  job:=pg_temp.job(10000);
  PERFORM pg_temp.login(1);
  PERFORM pg_temp.submit(job,'pay',pg_temp.form(1000000,0,NULL,'company'));
  PERFORM public.rabota_payroll_payout_v3(6500,'cash','QA',gen_random_uuid(),pg_temp.employee(2));
  PERFORM pg_temp.submit(job,'refund','{"reason":"QA","total":1000000,"manager":"keep","payer":"company","allocation":"original"}');
  ASSERT (SELECT delta=650000 AND facts->'payroll_reallocated'='650000'
    FROM private.rabota_order_money_current WHERE order_id=job);
  ASSERT (public.rabota_payroll_snapshot_v3()->>'balance')::numeric=0;
  ASSERT (public.rabota_payroll_snapshot_v3()->>'payroll_reallocated')::numeric=6500;
  ASSERT (SELECT sum((x->>'amount')::numeric)
      FROM jsonb_array_elements(public.rabota_payroll_snapshot_v3()->'payroll_reallocations') x)=6500;
END $$;


-- Under the actual API role both old and new entrances obey revocation.
ROLLBACK TO correction_test;
SELECT pg_temp.job(10000) AS auth_job \gset
SELECT set_config('test.order_id',:'auth_job',true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE job uuid; rev timestamptz; response jsonb;
BEGIN
  PERFORM pg_temp.login(3);
  job:=current_setting('test.order_id')::uuid;
  SELECT updated_at INTO STRICT rev FROM public.rabota_orders WHERE id=job;
  BEGIN
    PERFORM public.rabota_record_order_payment(job,10000,'cash','flush',10000);
    RAISE EXCEPTION 'Stale company assumption accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM pg_temp.login(5);
  BEGIN
    PERFORM public.rabota_order_money_info_v1(job);
    RAISE EXCEPTION 'Helper saw hidden order';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_set_access_v1(pg_temp.employee(3),
    (public.rabota_access_v1(pg_temp.employee(3))->>'revision')::int,'{"orders.pay":false}',gen_random_uuid());
  PERFORM pg_temp.login(3);
  BEGIN
    PERFORM public.rabota_order_money_v1(job,rev,gen_random_uuid(),'pay',pg_temp.form(1000000));
    RAISE EXCEPTION 'Revoked payment permission ignored';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.rabota_record_order_payment(job,10000,'cash');
    RAISE EXCEPTION 'Legacy RPC bypass';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM pg_temp.login(4);
  response:=public.rabota_order_money_v1(job,rev,gen_random_uuid(),'pay',pg_temp.form(1000000));
  ASSERT response->>'receiver'='master';
  PERFORM pg_temp.login(2);
  ASSERT (public.rabota_order_money_info_v1(job)->>'can_correct')::boolean;
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_set_access_v1(pg_temp.employee(2),
    (public.rabota_access_v1(pg_temp.employee(2))->>'revision')::int,'{"wallet.correct":false}',gen_random_uuid());
  PERFORM pg_temp.login(2);
  BEGIN
    PERFORM pg_temp.submit(job,'correct',pg_temp.form(1300000)||'{"reason":"QA"}');
    RAISE EXCEPTION 'Revoked correction permission ignored';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  ASSERT NOT has_function_privilege('authenticated','private.rabota_register_paid_order(uuid,text)','execute');
  ASSERT NOT has_function_privilege('anon','public.rabota_order_money_v1(uuid,timestamptz,uuid,text,jsonb)','execute');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_order_money_events','insert');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_order_money_current','select');
END $$;
RESET ROLE;

-- Old company-valued receipt manually reconciled as received by master.
-- Synthetic fixture only, do not rewrite booked orders to change recipients.
DO $$
DECLARE job uuid; before_row jsonb; received_at timestamptz; seqno int:=0;
BEGIN
  FOREACH received_at IN ARRAY ARRAY['2026-12-19 23:59:59.999+03'::timestamptz,
    '2026-12-20 00:00:00+03'::timestamptz,'2027-01-01 02:00:00+03'::timestamptz] LOOP
    seqno:=seqno+1;
    PERFORM pg_temp.login(1);
    INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,radiators,created_at)
      VALUES('QA','QA 2',date '2026-12-01'+seqno,'11:00','В работе',10000,5,'2026-11-15') RETURNING id INTO job;
    PERFORM set_config('rabota.order_payment_intent','payment:'||job,true);
    UPDATE public.rabota_orders SET status='Выполнен',paid=true,payment_amount=10000,paid_at=received_at,
      completed_at=received_at,paid_by=auth.uid(),payment_received_by='company',payment_method='cash' WHERE id=job;
    PERFORM set_config('rabota.order_payment_intent','',true);
    SELECT to_jsonb(o) INTO before_row FROM public.rabota_orders o WHERE o.id=job;
    IF seqno=1 THEN
      BEGIN PERFORM private.rabota_register_paid_order(job,'master');
        RAISE EXCEPTION 'Accepted old payment';
      EXCEPTION WHEN check_violation THEN NULL; END;
    ELSE
      PERFORM private.rabota_register_paid_order(job,'master');
      PERFORM private.rabota_register_paid_order(job,'master');
      ASSERT (SELECT count(*)=1 AND sum(delta)=350000 FROM private.rabota_wallet_journal WHERE order_id=job);
      ASSERT (public.rabota_order_money_info_v1(job)->>'receiver')='master';
      ASSERT (SELECT to_jsonb(o)=before_row FROM public.rabota_orders o WHERE o.id=job);
      PERFORM pg_temp.submit(job,'correct',pg_temp.form(1200000)||'{"reason":"QA"}');
      ASSERT (SELECT delta=100000 AND facts->>'receiver'='master' FROM private.rabota_order_money_current WHERE order_id=job);
    END IF;
  END LOOP;
END $$;
ROLLBACK;
