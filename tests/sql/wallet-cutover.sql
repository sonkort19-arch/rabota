-- Executed after the four migrations on a disposable synthetic schema only.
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
CREATE FUNCTION pg_temp.login(n int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE actor text:='00000000-0000-4000-8000-00000000000'||n;
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',actor,'session_id',actor)::text,true);
END $$;

DO $$
DECLARE
  job uuid;
  disputed uuid;
  attempt uuid:=gen_random_uuid();
  before_row jsonb;
  rev timestamptz;
  paid_moment timestamptz;
  result jsonb;
  seqno int:=0;
BEGIN
 FOREACH paid_moment IN ARRAY ARRAY['2026-12-19 20:59:59.999+00'::timestamptz,'2026-12-19 21:00:00+00'::timestamptz,
    '2027-01-01 02:00:00+03'::timestamptz] LOOP
    seqno:=seqno+1;
    PERFORM pg_temp.login(1);
    INSERT INTO public.rabota_orders(name,master,appointment_date,appointment_time,status,price,radiators,created_at)
      VALUES('QA','QA 2',date '2026-12-01'+seqno,'11:00','В работе',10000,5,'2026-11-15') RETURNING id INTO job;
    IF seqno<>3 THEN PERFORM pg_temp.login(2); END IF;
    PERFORM set_config('rabota.order_payment_intent','payment:'||job,true);
    UPDATE public.rabota_orders SET status='Выполнен',paid=true,payment_amount=10000,paid_at=paid_moment,
      completed_at=paid_moment,paid_by=auth.uid(),payment_received_by=CASE WHEN seqno=3 THEN 'company' ELSE 'master' END,
      payment_method='cash' WHERE id=job;
    PERFORM set_config('rabota.order_payment_intent','',true);
 END LOOP;
 disputed:=job;
 SELECT to_jsonb(o),updated_at INTO before_row,rev FROM public.rabota_orders o WHERE o.id=job;
 PERFORM private.rabota_wallet_import_v1();
 PERFORM private.rabota_wallet_import_v1();
 ASSERT (SELECT count(*)=1 AND sum(delta)=350000 FROM private.rabota_wallet_journal);
 ASSERT (SELECT count(*)=1 AND bool_and(kind='legacy_receiver') FROM private.rabota_wallet_issues);
 PERFORM pg_temp.login(3);
 BEGIN
   PERFORM public.rabota_wallet_resolve_v1(disputed,rev,'master','QA',attempt);
   RAISE EXCEPTION 'Unprivileged approval';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM pg_temp.login(1);
 SET LOCAL ROLE authenticated;
 ASSERT public.rabota_wallet_resolution_v1(attempt) IS NULL;
 BEGIN
   PERFORM public.rabota_wallet_resolve_v1(disputed,rev+interval '1 second','master','QA',attempt);
   RAISE EXCEPTION 'Stale version accepted';
 EXCEPTION WHEN serialization_failure THEN NULL; END;
 result:=public.rabota_wallet_resolve_v1(disputed,rev,'master','QA',attempt);
 ASSERT result=public.rabota_wallet_resolution_v1(attempt);
 ASSERT result=public.rabota_wallet_resolve_v1(disputed,rev,'master','QA',attempt);
 BEGIN
   PERFORM public.rabota_wallet_resolve_v1(disputed,rev,'company','QA',attempt);
   RAISE EXCEPTION 'Changed receiver on retry';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 RESET ROLE;
 PERFORM private.rabota_wallet_import_v1();
 ASSERT (SELECT count(*)=2 AND sum(delta)=700000 FROM private.rabota_wallet_journal);
 ASSERT (SELECT count(*)=0 FROM private.rabota_wallet_issues WHERE resolved_at IS NULL);
 ASSERT (SELECT to_jsonb(o)=before_row FROM public.rabota_orders o WHERE o.id=disputed);
 ASSERT (SELECT count(*)=0 FROM public.rabota_finance_operations);
 ASSERT (SELECT count(*)=0 FROM private.rabota_wallet_notices);
END $$;
ROLLBACK;
