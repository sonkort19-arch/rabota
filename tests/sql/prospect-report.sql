-- Synthetic data in the disposable cluster only (tests/prospects-local.sh).
BEGIN;
SET LOCAL request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
DO $$
DECLARE
  owner_id uuid := auth.uid();
  manager_id uuid := '00000000-0000-0000-0000-000000000002';
  client_id uuid;
  inquiry_id uuid;
  visit_id uuid;
BEGIN
  ASSERT jsonb_array_length(public.rabota_prospect_report()->'inquiries')=0;
  ASSERT NOT has_function_privilege('anon','public.rabota_prospect_report()','EXECUTE');
  ASSERT NOT has_function_privilege('service_role','private.rabota_prospect_report()','EXECUTE');
  INSERT INTO private.rabota_prospects(phone,created_by) VALUES ('79990000079',manager_id)
    RETURNING id INTO client_id;
  INSERT INTO private.rabota_prospect_inquiries(prospect_id,created_by,source,status,reason,closed_at,mode,next_date,is_current)
    VALUES (client_id,manager_id,'avito','declined','expensive',now(),'call',current_date,false)
    RETURNING id INTO inquiry_id;
  INSERT INTO private.rabota_prospect_events(prospect_id,inquiry_id,actor_id,action,source,reason,call_attempt,comment)
    VALUES (client_id,inquiry_id,owner_id,'decline','avito','expensive',true,'Excluded from summary');
  INSERT INTO private.rabota_prospect_inquiries(prospect_id,created_by,source,status,closed_at,mode,next_date,is_repeat)
    VALUES (client_id,manager_id,'vk','booked',now(),'client',current_date,true)
    RETURNING id INTO inquiry_id;
  INSERT INTO public.rabota_orders(name,phone,client_source,status,paid,price)
    VALUES ('Fixture','79990000079','vk','Выполнен',true,123.45)
    RETURNING id INTO visit_id;
  INSERT INTO private.rabota_prospect_orders(order_id,inquiry_id,created_by,payload_hash)
    VALUES (visit_id,inquiry_id,owner_id,'');
  INSERT INTO private.fixture_receipts VALUES (visit_id,'2027-01-04T21:00:00Z',123.45);
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE
  snapshot jsonb := public.rabota_prospect_report();
BEGIN
  ASSERT snapshot->>'role'='owner' AND snapshot->>'user_id'=auth.uid()::text;
  ASSERT jsonb_array_length(snapshot->'inquiries')=2;
  ASSERT (snapshot->'inquiries') @> '[{"client":"79990000079","is_repeat":true,"source":"vk","created_by":"00000000-0000-0000-0000-000000000002"}]';
  ASSERT jsonb_array_length(snapshot->'events')=1;
  ASSERT snapshot->'events'->0->>'reason'='expensive' AND NOT (snapshot->'events'->0 ? 'comment');
  ASSERT jsonb_array_length(snapshot->'orders')=1;
  ASSERT snapshot->'orders'->0->>'created_by'=auth.uid()::text;
  ASSERT (snapshot->'orders'->0->>'paid_at')::timestamptz='2027-01-04T21:00:00Z'::timestamptz;
  ASSERT (snapshot->'orders'->0->>'amount')::numeric=123.45;
  FOR i IN 2..6 LOOP
    PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000'||i,true);
    BEGIN
      PERFORM public.rabota_prospect_report();
      RAISE EXCEPTION 'non-owner can read report';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
END $$;

RESET ROLE;
SET LOCAL request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
INSERT INTO private.rabota_payroll_refunds_v3
  SELECT order_id,now() FROM private.rabota_prospect_orders;
DO $$
DECLARE
  snapshot jsonb := public.rabota_prospect_report();
BEGIN
  ASSERT snapshot->'orders'->0->>'amount' IS NULL;
  ASSERT snapshot->'orders'->0->>'cancelled_at' IS NOT NULL;
  UPDATE private.rabota_prospects SET archived_at=now() WHERE phone='79990000079';
  snapshot:=public.rabota_prospect_report();
  ASSERT (snapshot->'inquiries')='[]' AND (snapshot->'orders')='[]' AND (snapshot->'events')='[]';
  ASSERT (SELECT count(*) FROM private.rabota_prospect_orders)=1;
  UPDATE public.rabota_members SET active=false WHERE user_id=auth.uid();
  BEGIN
    PERFORM public.rabota_prospect_report();
    RAISE EXCEPTION 'inactive owner can read report';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;
\echo 'PASS: owner-only prospect report, dates, actor separation, receipts, reversals, archive'
