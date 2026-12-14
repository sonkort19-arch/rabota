-- Disposable payroll cluster only. Includes real staff, payment, refund and service migrations.
\set ON_ERROR_STOP on
CREATE FUNCTION pg_temp.source_history() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_array(
    (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM public.rabota_orders o),
    (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.order_id) FROM private.rabota_payroll_earnings_v3 e),
    (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.order_id) FROM private.rabota_payroll_refunds_v3 e),
    (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_finance_operations e),
    (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.rabota_cashbook_entries e)
  )
$$;
CREATE TEMP TABLE pre_sources AS SELECT pg_temp.source_history() AS history;
\ir ../../sql/20261214180000_rabota_order_sources.sql

BEGIN;
DO $pre$
BEGIN
  ASSERT (SELECT history FROM pre_sources)=pg_temp.source_history();
  ASSERT NOT EXISTS (SELECT FROM private.rabota_order_cancellations);
  ASSERT NOT has_function_privilege('anon','public.rabota_order_sources_v1()','EXECUTE');
  ASSERT NOT has_function_privilege('anon','private.rabota_order_sources_v1()','EXECUTE');
  ASSERT NOT has_function_privilege('authenticated','private.rabota_capture_order_cancellation()','EXECUTE');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_order_cancellations','SELECT,INSERT,UPDATE,DELETE');
  ASSERT NOT has_table_privilege('anon','private.rabota_order_cancellations','SELECT,INSERT,UPDATE,DELETE');
END
$pre$;
SET LOCAL TIME ZONE 'America/Los_Angeles';

INSERT INTO public.rabota_members(user_id,role,active) VALUES
  ('e6000000-0000-4000-8000-000000000001','helper',true),
  ('e6000000-0000-4000-8000-000000000002','manager',false),
  ('e6000000-0000-4000-8000-000000000003','manager',true);
INSERT INTO public.rabota_module_visibility(user_id,hidden_modules,shown_modules) VALUES
  ('e6000000-0000-4000-8000-000000000002','{}','{reports}'),
  ('e6000000-0000-4000-8000-000000000003','{orders}','{reports}'),
  ('00000000-0000-4000-8000-000000000003','{reports}','{}'),
  ('00000000-0000-4000-8000-000000000004','{orders}','{}');
SET LOCAL ROLE authenticated;
DO $denied$
DECLARE actor text;
BEGIN
  FOREACH actor IN ARRAY ARRAY['e6000000-0000-4000-8000-000000000001',
      'e6000000-0000-4000-8000-000000000002','e6000000-0000-4000-8000-000000000003',
      '00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003',
      '00000000-0000-4000-8000-000000000004',gen_random_uuid()::text,''] LOOP
    PERFORM set_config('request.jwt.claim.sub',actor,true);
    BEGIN
      PERFORM public.rabota_order_sources_v1();
      RAISE EXCEPTION 'Unauthorized access to source report';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
END
$denied$;
RESET ROLE;
INSERT INTO public.rabota_module_visibility(user_id,shown_modules)
  VALUES('00000000-0000-4000-8000-000000000002','{reports}');
UPDATE public.rabota_module_visibility SET hidden_modules='{}';

SET LOCAL ROLE authenticated;
DO $sources$
DECLARE
  owner_id constant text:='00000000-0000-4000-8000-000000000001';
  manager_id constant text:='00000000-0000-4000-8000-000000000002';
  master_id constant text:='00000000-0000-4000-8000-000000000003';
  other_id constant text:='00000000-0000-4000-8000-000000000004';
  paid_order constant uuid:=gen_random_uuid();
  cancelled constant uuid:=gen_random_uuid();
  returned constant uuid:=gen_random_uuid();
  imported constant uuid:=gen_random_uuid();
  refund_id constant uuid:=gen_random_uuid();
  snapshot jsonb;
  rows jsonb;
  refund jsonb;
  cancelled_time timestamptz;
  started_at timestamptz:=clock_timestamp();
BEGIN
  PERFORM set_config('request.jwt.claim.sub',owner_id,true);
  rows:=public.rabota_order_sources_v1()->'orders';
  ASSERT jsonb_array_length(rows)=(SELECT count(*) FROM public.rabota_orders);
  ASSERT jsonb_array_length(rows)=(SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(rows) x);
  ASSERT rows @> '[{"id":"10000000-0000-4000-8000-000000000030","amount":10000,"paid_at":null},
    {"id":"10000000-0000-4000-8000-000000000043","amount":null,"paid_at":null},
    {"id":"10000000-0000-4000-8000-000000000044","status":"Отменён","cancelled_at":null}]';
  ASSERT rows @> jsonb_build_array(jsonb_build_object('id','10000000-0000-4000-8000-000000000040',
    'amount',NULL,'paid_at',NULL,'status','Отменён','cancelled_at',(
      SELECT f->>'refunded_at' FROM jsonb_array_elements(public.rabota_payroll_snapshot_v3()->'accounting_refunds') f
      WHERE f->>'order_id'='10000000-0000-4000-8000-000000000040')));
  INSERT INTO public.rabota_orders(id,name,master,price,status,legacy_id)
    VALUES(imported,'Phone import','Рауль',5000,'Отменён','rabota-local-1024');
  INSERT INTO public.rabota_orders(id,name,master,price,status)
    VALUES(returned,'Refund','Другой',1800,'В работе');
  PERFORM public.rabota_record_order_payment(returned,1800,'cash');
  refund:=public.rabota_payroll_refund_v3(returned,1800,'Fixture reversal',refund_id);
  ASSERT (public.rabota_payroll_refund_v3(returned,1800,'Fixture reversal',refund_id)->>'replayed')::boolean;
  rows:=public.rabota_order_sources_v1()->'orders';
  ASSERT rows @> jsonb_build_array(jsonb_build_object('id',returned,'amount',NULL,'paid_at',NULL,
    'cancelled_at',refund->>'refunded_at'),jsonb_build_object('id',imported,'cancelled_at',NULL));
  ASSERT public.rabota_payroll_snapshot_v3()->'accounting_receipts' @>
    jsonb_build_array(jsonb_build_object('order_id',returned,'amount',1800));

  PERFORM set_config('request.jwt.claim.sub',manager_id,true);
  INSERT INTO public.rabota_orders(id,order_number,name,master,price,travel_amount,client_source,created_at,status)
    VALUES(paid_order,96101,'Manager A','Рауль',10000.23,500,'avito',current_date-15,'В работе'),
          (cancelled,96102,'Manager B','Другой',9000,0,'',current_date-20,'Записан');
  BEGIN
    PERFORM public.rabota_record_order_payment(paid_order,10000.23,'cash');
    RAISE EXCEPTION 'Accepted a partial payment';
  EXCEPTION WHEN check_violation THEN NULL; END;
  ASSERT public.rabota_order_sources_v1()->'orders' @>
    jsonb_build_array(jsonb_build_object('id',paid_order,'amount',NULL,'paid_at',NULL));
  PERFORM public.rabota_record_order_payment(paid_order,10500.23,'cash');
  UPDATE public.rabota_orders SET status='Отменён' WHERE id=cancelled;
  SELECT (x->>'cancelled_at')::timestamptz INTO STRICT cancelled_time
    FROM jsonb_array_elements(public.rabota_order_sources_v1()->'orders') x WHERE x->>'id'=cancelled::text;
  ASSERT cancelled_time BETWEEN started_at AND clock_timestamp();
  UPDATE public.rabota_orders SET status='Отменён',details='Retry' WHERE id=cancelled;
  snapshot:=public.rabota_order_sources_v1();
  ASSERT snapshot=public.rabota_order_sources_v1();
  ASSERT snapshot-'orders'=jsonb_build_object('role','manager','user_id',manager_id);
  rows:=snapshot->'orders';
  ASSERT jsonb_array_length(rows)=(SELECT count(*) FROM public.rabota_orders WHERE created_by=auth.uid());
  ASSERT NOT EXISTS (SELECT FROM jsonb_array_elements(rows) x WHERE NOT EXISTS (
    SELECT FROM public.rabota_orders o WHERE o.id=(x->>'id')::uuid AND o.created_by=auth.uid()));
  ASSERT rows @> jsonb_build_array(
    jsonb_build_object('id',paid_order,'client_source','avito','amount',10500.23,'paid_at',
      (SELECT paid_at FROM public.rabota_orders WHERE id=paid_order)),
    jsonb_build_object('id',cancelled,'client_source','','cancelled_at',cancelled_time));
  ASSERT NOT EXISTS (SELECT FROM jsonb_array_elements(rows) x WHERE
    x-ARRAY['id','client_source','status','created_at','amount','paid_at','cancelled_at']<>'{}'::jsonb);
  UPDATE public.rabota_orders SET status='Записан' WHERE id=cancelled;
  ASSERT public.rabota_order_sources_v1()->'orders' @>
    jsonb_build_array(jsonb_build_object('id',cancelled,'cancelled_at',NULL));
  UPDATE public.rabota_orders SET status='Отменён' WHERE id=cancelled;
  ASSERT (SELECT (x->>'cancelled_at')::timestamptz > cancelled_time
    FROM jsonb_array_elements(public.rabota_order_sources_v1()->'orders') x WHERE x->>'id'=cancelled::text);

  PERFORM set_config('request.jwt.claim.sub',master_id,true);
  snapshot:=public.rabota_order_sources_v1();
  ASSERT snapshot-'orders'=jsonb_build_object('role','master','user_id',master_id);
  rows:=snapshot->'orders';
  ASSERT jsonb_array_length(rows)=(SELECT count(*) FROM public.rabota_orders WHERE assigned_user_id=auth.uid());
  ASSERT NOT EXISTS (SELECT FROM jsonb_array_elements(rows) x WHERE NOT EXISTS (
    SELECT FROM public.rabota_orders o WHERE o.id=(x->>'id')::uuid AND o.assigned_user_id=auth.uid()));
  ASSERT rows @> jsonb_build_array(jsonb_build_object('id',paid_order,'amount',10500.23));
  ASSERT NOT EXISTS (SELECT FROM jsonb_array_elements(rows) x WHERE
    x-ARRAY['id','client_source','status','created_at','amount','paid_at','cancelled_at']<>'{}'::jsonb);
  PERFORM set_config('request.jwt.claim.sub',other_id,true);
  rows:=public.rabota_order_sources_v1()->'orders';
  ASSERT rows @> jsonb_build_array(jsonb_build_object('id',cancelled),jsonb_build_object('id',returned));
  ASSERT NOT rows @> jsonb_build_array(jsonb_build_object('id',paid_order));
  PERFORM set_config('request.jwt.claim.sub','e6000000-0000-4000-8000-000000000003',true);
  ASSERT public.rabota_order_sources_v1()->'orders'='[]'::jsonb;
END
$sources$;
ROLLBACK;
\echo 'PASS: scoped order sources, grants, full receipts, refund history, missing dates and repeat cancellation'
