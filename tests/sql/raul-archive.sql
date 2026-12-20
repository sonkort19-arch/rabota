-- A disposable, synthetic fixture with access-seed, wallet-settings and wallet migrations.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6 OR NOT EXISTS(
   SELECT FROM public.rabota_members WHERE user_id='00000000-0000-4000-8000-000000000002' AND master_name='QA 2')
   OR EXISTS(SELECT FROM public.rabota_orders) THEN RAISE EXCEPTION 'Isolated fixture required'; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS vault;
CREATE TABLE IF NOT EXISTS vault.decrypted_secrets(name text,decrypted_secret text,created_at timestamptz);
DO $$ BEGIN IF EXISTS(SELECT FROM vault.decrypted_secrets) THEN RAISE EXCEPTION 'Unexpected webhook settings'; END IF; END $$;

CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int,s int DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),
   'session_id',pg_temp.employee(coalesce(s,n)))::text,true);
END $$;
CREATE FUNCTION pg_temp.apply_scope(changes jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE target uuid:=pg_temp.employee(2);
BEGIN
 PERFORM pg_temp.login(1);
 PERFORM public.rabota_set_access_v1(target,(public.rabota_access_v1(target)->>'revision')::int,
   '{"orders.full":true,"orders.enabled":true,"orders.scope":"assigned","orders.edit":true,
     "orders.pay":true,"orders.reschedule":true,"orders.cancel":true,"payments.enabled":false,
     "salary.enabled":false,"reports.enabled":false,"reminders.enabled":false,"expenses.enabled":false,
     "wallet.enabled":true,"wallet.accruals":true,"wallet.reconcile":true}'::jsonb||changes,gen_random_uuid());
 PERFORM pg_temp.login(2);
END $$;
CREATE FUNCTION pg_temp.denied(q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 EXECUTE q;
 RAISE EXCEPTION 'Access check missing';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;

DO $$
DECLARE
  job uuid;
  stamp timestamptz;
  n integer:=0;
BEGIN
  ASSERT NOT has_function_privilege('anon','public.rabota_raul_archive_v1()','execute');
  ASSERT NOT has_function_privilege('authenticated','private.rabota_raul_history_note(text)','execute');
  ASSERT private.rabota_before_wallet(NULL,true,NULL,'Выполнен',NULL,NULL,now(),1);
  ASSERT private.rabota_raul_history_note('[rabota-notes:1]{malformed')='';
  ASSERT private.rabota_raul_history_note('Legacy private text')='';
  ASSERT private.rabota_raul_history_note('[rabota-notes:1]{"m":"ДЕСЯТЬ ТЫСЯЧ РУБЛЕЙ","i":""}')='';

  -- Two old visits on opposite sides of the payment boundary, one microsecond apart.
  PERFORM pg_temp.login(1);
  FOREACH stamp IN ARRAY ARRAY[timestamptz '2026-12-19 20:59:59.999999+00',timestamptz '2026-12-19 21:00:00+00'] LOOP
    n:=n+1;
    INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,radiators,created_at,details)
      VALUES('Paid '||n,'QA 2',date '2026-12-01'+n,'11:00','В работе',12345,5,'2026-11-15',
        CASE WHEN n=1 THEN '[rabota-notes:1]{"m":"У ворот собака\n12 345 ₽ наличными","i":"internal","salary":77777}' ELSE '' END)
      RETURNING id INTO job;
    PERFORM set_config('rabota.order_payment_intent','payment:'||job,true);
    UPDATE public.rabota_orders SET status='Выполнен',paid=true,payment_amount=12345,paid_at=stamp,
      completed_at=stamp,paid_by=auth.uid(),payment_received_by='company',payment_method='cash' WHERE id=job;
    PERFORM set_config('rabota.order_payment_intent','',true);
  END LOOP;
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,radiators,created_at)
    VALUES('Active','QA 2','2026-12-04','11:00','В работе',12345,5,'2026-11-15'),
          ('Cancelled','QA 2','2026-12-05','11:00','Отменён',12345,5,'2026-11-15'),
          ('Other','QA 6','2026-12-05','11:00','Отменён',34567,5,'2026-11-15'),
          ('Unpaid','QA 2','2026-12-06','11:00','Выполнен',12345,5,'2026-11-15');
  UPDATE private.rabota_order_cancellations SET cancelled_at='2026-12-05 13:15+03'
    WHERE order_id IN (SELECT id FROM public.rabota_orders WHERE name IN ('Cancelled','Other'));
  INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,
                                    service_type,completed_at,created_at)
    VALUES('Free','QA 2','2026-12-09','11:00','Выполнен',0,'diagnostic','2026-12-09','2026-11-15');
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE
  archive jsonb;
  row_data jsonb;
  old_id uuid;
  fresh_id uuid;
  cancelled_id uuid;
  other_id uuid;
  rev timestamptz;
  n int;
BEGIN
  PERFORM pg_temp.login(1);
  SELECT id,updated_at INTO STRICT old_id,rev FROM public.rabota_orders WHERE name='Paid 1';
  SELECT id INTO STRICT fresh_id FROM public.rabota_orders WHERE name='Paid 2';
  SELECT id INTO STRICT cancelled_id FROM public.rabota_orders WHERE name='Cancelled';
  SELECT id INTO STRICT other_id FROM public.rabota_orders WHERE name='Other';
  ASSERT (SELECT count(*)=7 FROM public.rabota_orders);
  ASSERT public.rabota_order_money_info_v1(old_id)->'total'='1234500';
  FOREACH n IN ARRAY ARRAY[1,3,4,5,6] LOOP
    PERFORM pg_temp.login(n);
    PERFORM pg_temp.denied('SELECT public.rabota_raul_archive_v1()');
  END LOOP;
  ASSERT (SELECT price=34567 FROM public.rabota_orders WHERE id=other_id);
  PERFORM pg_temp.apply_scope('{}');
  ASSERT (SELECT array_agg(name ORDER BY name)=ARRAY['Active','Paid 2','Unpaid'] FROM public.rabota_orders);
  ASSERT public.rabota_order_money_info_v1(fresh_id)->'total'='1234500';
  ASSERT (SELECT (public.rabota_order_money_info_v1(id)->>'can_pay')::boolean FROM public.rabota_orders WHERE name='Unpaid');
  archive:=public.rabota_raul_archive_v1();
  ASSERT archive->>'user_id'=auth.uid()::text;
  ASSERT jsonb_array_length(archive->'orders')=3;
  ASSERT (SELECT array_agg(v->>'name' ORDER BY v->>'name')=ARRAY['Cancelled','Free','Paid 1']
    FROM jsonb_array_elements(archive->'orders') v);
  FOR row_data IN SELECT value FROM jsonb_array_elements(archive->'orders') LOOP
    ASSERT row_data->'archived_finance'='true';
    ASSERT row_data->>'assigned_user_id'=auth.uid()::text;
    ASSERT NOT row_data ?| ARRAY['payment_method','payment_amount','price','paid','paid_at','paid_by',
      'payment_received_by','travel_amount','travel_taken','salary','legacy_id','created_by'];
    IF row_data->>'id'=old_id::text THEN
      ASSERT row_data->>'details' LIKE '%У ворот собака%';
      ASSERT row_data->>'details' !~ '(345|77777|₽|internal)';
    END IF;
  END LOOP;
  ASSERT NOT EXISTS(SELECT FROM public.rabota_orders WHERE id=old_id);
  UPDATE public.rabota_orders SET name='Hidden write' WHERE id=old_id;
  ASSERT NOT FOUND;
  PERFORM pg_temp.denied(format('SELECT public.rabota_order_money_info_v1(%L)',old_id));
  PERFORM pg_temp.denied(format('SELECT public.rabota_order_money_info_v1(%L)',other_id));
  PERFORM pg_temp.denied(format('SELECT public.rabota_order_money_v1(%L,%L,gen_random_uuid(),''check'',''{"action":"pay"}'')',old_id,rev));
  PERFORM pg_temp.denied(format('SELECT public.rabota_record_order_payment(%L,12345,''cash'')',old_id));
  PERFORM pg_temp.denied(format('SELECT public.rabota_record_order_payment(%L,0,''cash'',''flush'',0)',old_id));
  PERFORM pg_temp.denied('SELECT public.rabota_finance_access_v1()');
  PERFORM pg_temp.denied('SELECT public.rabota_order_sources_v1()');
  ASSERT NOT public.rabota_payroll_snapshot_v3() ?| ARRAY['accounting_receipts','orders','wallet_payments','wallet_totals','payouts'];

  -- A direct caller cannot infer another scope's cancellation time by
  -- presenting a fabricated future appointment to the policy function.
  ASSERT private.rabota_before_wallet(cancelled_id,false,NULL,'Отменён',NULL,'2027-01-01','2027-01-01',0);
  PERFORM pg_temp.apply_scope('{"orders.scope":"own"}');
  ASSERT NOT private.rabota_before_wallet(cancelled_id,false,NULL,'Отменён',NULL,'2027-01-01','2027-01-01',0);
  ASSERT public.rabota_raul_archive_v1()->'orders'='[]'::jsonb;
  PERFORM pg_temp.apply_scope('{"orders.enabled":false}');
  PERFORM pg_temp.denied('SELECT public.rabota_raul_archive_v1()');
  PERFORM pg_temp.apply_scope('{}');
  PERFORM pg_temp.login(2,3);
  PERFORM pg_temp.denied('SELECT public.rabota_raul_archive_v1()');
  PERFORM pg_temp.login(1);
  ASSERT (SELECT price=12345 AND name='Paid 1' AND updated_at=rev FROM public.rabota_orders WHERE id=old_id);
END $$;
ROLLBACK;
