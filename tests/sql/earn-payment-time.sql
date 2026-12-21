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

INSERT INTO private.rabota_manager_rules(member_id,revision,threshold1,threshold2,fee1,fee2,fee3,minimum,first_day,request_id)
SELECT pg_temp.employee(3),1,15000,25000,250,500,700,15000,20,gen_random_uuid()
WHERE NOT EXISTS (SELECT FROM private.rabota_manager_rules WHERE member_id=pg_temp.employee(3));

CREATE FUNCTION pg_temp.job(price numeric,trip numeric DEFAULT 0,service text DEFAULT 'flush',master_no int DEFAULT 2)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE job_id uuid;
BEGIN
 PERFORM pg_temp.login(3);
 INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,travel_amount,service_type,radiators)
 VALUES('QA','QA '||master_no,date '2028-01-01'+(SELECT count(*)::int FROM public.rabota_orders),'11:00','В работе',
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
DECLARE who text;
BEGIN
  FOREACH who IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    ASSERT NOT has_table_privilege(who,'private.rabota_payment_policy','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_function_privilege(who,'private.rabota_enable_payment_policy(uuid)','EXECUTE');
    ASSERT NOT has_function_privilege(who,'private.rabota_receipt_settings(uuid,boolean,boolean)','EXECUTE');
    ASSERT NOT has_function_privilege(who,'private.rabota_real_payment_time(jsonb,jsonb,timestamptz)','EXECUTE');
  END LOOP;
  ASSERT NOT has_function_privilege('anon','public.rabota_payment_policy_v1(uuid,integer,uuid,jsonb)','EXECUTE');
  ASSERT NOT has_function_privilege('anon','public.rabota_payment_draft_v1(uuid)','EXECUTE');
END $$;

DO $$
DECLARE
  job uuid:=pg_temp.job(9240.86);
  owner_id uuid:=pg_temp.employee(1);
  master_id uuid:=pg_temp.employee(2);
  manager_id uuid:=pg_temp.employee(3);
  first_request uuid:=gen_random_uuid();
  snap jsonb; form jsonb:=pg_temp.form(924086);
  started timestamptz;
  today date:=(clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date;
  order_rev timestamptz;
  chk uuid:=gen_random_uuid();
  amount bigint;
  prior_revision bigint;
  transfer jsonb;
  actual timestamptz;
  entry_time timestamptz;
  other_job uuid;
  closed_job uuid;
  till jsonb;
  denial jsonb;
  other_manager uuid:=pg_temp.employee(4);
BEGIN
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_payment_action_v1('start',gen_random_uuid(),
    jsonb_build_object('cash',3000000,'card',3900000,'version',public.rabota_payments_v1()->>'version'));
  SELECT started_at INTO STRICT started FROM private.rabota_payment_opening;
  PERFORM private.rabota_reconcile_opening(owner_id,master_id,started,today,0,0,0,'QA master');
  PERFORM private.rabota_reconcile_opening(owner_id,manager_id,started,today,0,0,0,'QA manager',
    date_trunc('month',today::timestamp)::date,1183685);
  ASSERT public.rabota_order_money_info_v1(job) @> '{"can_choose":true,"can_backdate":true}';
  PERFORM private.rabota_enable_payment_policy(owner_id);
  PERFORM private.rabota_enable_payment_policy(owner_id);
  ASSERT (SELECT count(*)=2 FROM private.rabota_payment_policy);
  ASSERT public.rabota_payment_policy_v1(master_id) @> '{"receiver":"master","backdate":true,"revision":1}';
  ASSERT public.rabota_payment_policy_v1(manager_id) @> '{"receiver":"choice","backdate":true,"revision":1}';
  ASSERT public.rabota_payment_policy_v1(other_manager) @> '{"receiver":"choice","backdate":false,"revision":0}';
  ASSERT public.rabota_payment_draft_v1(master_id) @> '{"receiver":"master","can_choose":false,"can_backdate":true}';
  ASSERT public.rabota_order_money_info_v1(job) @> '{"receiver":"master","can_choose":false,"can_backdate":true}';
  BEGIN
    PERFORM pg_temp.submit(job,'pay',form||'{"receiver":"company"}');
    RAISE EXCEPTION 'Owner bypassed fixed policy';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.rabota_record_order_payment(job,9240.86,'cash');
    RAISE EXCEPTION 'Legacy payment bypass';
  EXCEPTION WHEN check_violation OR insufficient_privilege THEN NULL; END;
  PERFORM pg_temp.login(2);
  ASSERT public.rabota_payment_draft_v1(master_id) @> '{"receiver":"master","can_choose":false,"can_backdate":true,"backdate_days":7}';
  BEGIN
    PERFORM public.rabota_payment_draft_v1(pg_temp.employee(6));
    RAISE EXCEPTION 'Other master revealed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM pg_temp.login(4);
  ASSERT public.rabota_order_money_info_v1(job) @> '{"can_backdate":false,"can_choose":false}';
  BEGIN
    PERFORM public.rabota_payment_policy_v1(manager_id,1,gen_random_uuid(),'{"backdate":true}');
    RAISE EXCEPTION 'Manager granted access';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM pg_temp.submit(job,'pay',form||jsonb_build_object('paid_at',clock_timestamp()-interval '1 minute'));
    RAISE EXCEPTION 'Missing personal grant';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM pg_temp.login(3);
  ASSERT public.rabota_order_money_info_v1(job) @> '{"can_backdate":true,"backdate_days":7,"can_choose":false}';
  FOREACH denial IN ARRAY ARRAY[
     '{"paid_at":"2026-02-31T12:15:00+03:00"}'::jsonb,
     '{"paid_at":"infinity"}'::jsonb,
     '{"paid_at":null}'::jsonb,
     '{"paid_at":"2027-01-15T12:15:00"}'::jsonb,
     '{"before_opening":true}'::jsonb,
     jsonb_build_object('paid_at',clock_timestamp()+interval '1 hour'),
     jsonb_build_object('paid_at',((today-8)::timestamp AT TIME ZONE 'Europe/Moscow'))
  ] LOOP
    BEGIN
      PERFORM pg_temp.submit(job,'pay',form||denial);
      RAISE EXCEPTION 'Invalid date accepted';
    EXCEPTION WHEN check_violation THEN NULL; END;
  END LOOP;
  -- 7-day inclusive boundary in Moscow, the previous UTC day for 00:00.
  ASSERT private.rabota_real_payment_time('{"paid_at":"2027-01-02T21:00:00Z","receiver":"master"}',
    '{"can_backdate":true,"backdate_days":7,"wallet":true}','2027-01-10 23:59:59+03')='2027-01-03 00:00:00+03'::timestamptz;
  BEGIN
    PERFORM private.rabota_real_payment_time('{"paid_at":"2027-01-02T20:59:59Z","receiver":"master"}',
      '{"can_backdate":true,"backdate_days":7,"wallet":true}','2027-01-10 00:00:01+03');
    RAISE EXCEPTION 'Eighth day accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM pg_temp.login(1);
  snap:=public.rabota_payment_policy_v1(manager_id,1,first_request,'{"backdate":false}');
  ASSERT snap @> '{"backdate":false,"revision":2}' AND jsonb_array_length(snap->'audit')=2;
  ASSERT public.rabota_payment_policy_v1(manager_id,1,first_request,'{"backdate":false}')=snap;
  BEGIN
    PERFORM public.rabota_payment_policy_v1(manager_id,1,first_request,'{"backdate":true}');
    RAISE EXCEPTION 'Changed retry accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    PERFORM public.rabota_payment_policy_v1(manager_id,1,gen_random_uuid(),'{"backdate":true}');
    RAISE EXCEPTION 'Stale permissions';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  PERFORM private.rabota_enable_payment_policy(owner_id);
  PERFORM pg_temp.login(3);
  BEGIN
    PERFORM pg_temp.submit(job,'pay',form||jsonb_build_object('paid_at',clock_timestamp()-interval '1 minute'));
    RAISE EXCEPTION 'Stale UI bypassed revocation';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  ASSERT (SELECT NOT paid FROM public.rabota_orders WHERE id=job);
  PERFORM pg_temp.submit(job,'pay',form);
  PERFORM pg_temp.login(2);
  SELECT sum(delta),max(id) INTO amount,prior_revision FROM private.rabota_wallet_journal;
  transfer:=public.rabota_wallet_act_v1('send',jsonb_build_object('amount',amount,'revision',prior_revision),gen_random_uuid());
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_wallet_act_v1('receive',transfer||jsonb_build_object('amount',amount,'cash',amount),gen_random_uuid());
  ASSERT (SELECT sum(delta)=0 FROM private.rabota_wallet_journal);
  PERFORM public.rabota_payment_policy_v1(manager_id,2,gen_random_uuid(),'{"backdate":true}');
  -- Inserted after confirmation but paid before it. Must go to the next period.
  other_job:=pg_temp.job(9240.86);
  actual:=started-interval '2 seconds';
  entry_time:=clock_timestamp();
  SELECT updated_at INTO STRICT order_rev FROM public.rabota_orders WHERE id=other_job;
  PERFORM public.rabota_order_money_v1(other_job,order_rev,chk,'pay',form||jsonb_build_object('paid_at',actual));
  ASSERT public.rabota_order_money_v1(other_job,order_rev,chk,'pay',form||jsonb_build_object('paid_at',actual))
    @> '{"replayed":true}';
  ASSERT public.rabota_order_money_v1(other_job,order_rev,chk,'check','{"action":"pay"}') @> '{"replayed":true}';
  BEGIN
    PERFORM public.rabota_order_money_v1(other_job,order_rev,chk,'pay',form);
    RAISE EXCEPTION 'Changed date accepted on retry';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  ASSERT (SELECT paid_at=actual AND paid_by=manager_id AND payment_received_by='master' FROM public.rabota_orders WHERE id=other_job);
  ASSERT (SELECT at_time=actual AND facts->>'backdated'='true' AND (facts->>'recorded_at')::timestamptz>=entry_time
    FROM private.rabota_order_money_events WHERE order_id=other_job);
  ASSERT (SELECT earned_at=actual FROM private.rabota_payroll_earnings_v3 WHERE order_id=other_job);
  IF EXISTS(SELECT FROM private.rabota_manager_rules WHERE member_id=manager_id AND effective_at<=actual) THEN
    ASSERT (SELECT occurred_at=actual FROM private.rabota_manager_events WHERE order_id=other_job);
  END IF;
  ASSERT (SELECT sum(delta)=amount FROM private.rabota_wallet_journal);
  ASSERT private.rabota_wallet_order_status(job)='confirmed';
  ASSERT private.rabota_wallet_order_status(other_job)='open';
  ASSERT (SELECT count(*)=1 FROM private.rabota_wallet_notices
    WHERE recipient=owner_id AND detail->>'event'='earn_backdated' AND source_id=other_job);
  PERFORM pg_temp.login(1);
  ASSERT public.rabota_order_money_info_v1(other_job) @> '{"backdated":true}';
  ASSERT public.rabota_payment_policy_v1(master_id,1,gen_random_uuid(),'{"receiver":"company"}')
    @> '{"receiver":"company","revision":2}';
  closed_job:=pg_temp.job(9240.86);
  ASSERT public.rabota_order_money_info_v1(closed_job) @> '{"receiver":"company","can_choose":false}';
  BEGIN
    PERFORM pg_temp.submit(closed_job,'pay',form||jsonb_build_object('receiver','company','paid_at',actual,'before_opening',true));
    RAISE EXCEPTION 'Staff attempted to skip receipt';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM pg_temp.login(1);
  BEGIN
    PERFORM pg_temp.submit(closed_job,'pay',form||jsonb_build_object('receiver','company','paid_at',actual));
    RAISE EXCEPTION 'Owner did not acknowledge opening';
  EXCEPTION WHEN check_violation THEN NULL; END;
  till:=private.rabota_payments_stock();
  PERFORM pg_temp.submit(closed_job,'pay',form||jsonb_build_object('receiver','company','paid_at',actual,'before_opening',true));
  ASSERT (SELECT count(*)=1 FROM private.rabota_payment_existing WHERE source=closed_job AND origin='receipt');
  ASSERT private.rabota_payments_stock()->'cash'=till->'cash';
  ASSERT (SELECT sum(delta)=amount FROM private.rabota_wallet_journal);
  closed_job:=pg_temp.job(9240.86);
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_payment_policy_v1(master_id,2,gen_random_uuid(),'{"receiver":"choice"}');
  ASSERT public.rabota_order_money_info_v1(closed_job) @> '{"receiver":"master","can_choose":true}';
  PERFORM pg_temp.submit(closed_job,'pay',form||'{"paid_at":"2026-12-19T23:59:59+03:00","before_opening":true}');
  ASSERT (SELECT delta=0 FROM private.rabota_order_money_events WHERE order_id=closed_job);
  ASSERT NOT EXISTS(SELECT FROM private.rabota_wallet_journal WHERE order_id=closed_job);
  ASSERT (SELECT sum(delta)=amount FROM private.rabota_wallet_journal);
  ASSERT private.rabota_payments_stock()->'cash'=till->'cash';
END $$;
ROLLBACK;
