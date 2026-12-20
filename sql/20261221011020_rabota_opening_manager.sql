-- A personally agreed first month replaces the ordinary earnings for that
-- one period. The source postings and all subsequent rate revisions survive.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';

DO $expected$
DECLARE f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('private.rabota_manager_totals(uuid)', '398644267fc625a71f2982bad78f661a'),
    ('private.rabota_manager_snapshot(uuid)', 'eeda4ec30cd46d22e4be64699e1c0509'),
    ('private.rabota_manager_month_earned(uuid,date)', 'c9d52d044ebac74a33d426d56ec8f60c'),
    ('private.rabota_manager_close_months()', '30e716191812ffc9a8844c59267e8c82'),
    ('private.rabota_manager_costs()', 'bafe11a60e529c9414e7278432511e02'),
    ('private.rabota_payment_later_earnings(uuid,text,timestamptz)', '437ef6b1016348a2b50ada35d199b6cd')
  ) v(sig,digest) LOOP
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f.sig::regprocedure) IS DISTINCT FROM f.digest THEN
      RAISE EXCEPTION 'Review changed payroll function %',f.sig;
    END IF;
  END LOOP;
END $expected$;

-- Identify commissions included in the agreement. Reversals and corrections
-- of these orders remain included even if posted in a later period.
CREATE VIEW private.rabota_manager_classified_postings WITH (security_invoker=true) AS
 SELECT p.*,b.id AS fixed_id
 FROM private.rabota_manager_postings p
 LEFT JOIN private.rabota_payroll_baseline b ON b.role='manager' AND b.member_id=p.member_id
   AND (date_trunc('month',p.occurred_at AT TIME ZONE 'Europe/Moscow')::date=b.month
     OR (p.kind<>'order' AND EXISTS (
       SELECT FROM private.rabota_manager_events a WHERE a.order_id=p.order_id AND a.kind='order'
         AND a.member_id=p.member_id
         AND date_trunc('month',a.occurred_at AT TIME ZONE 'Europe/Moscow')::date=b.month
     )));

CREATE VIEW private.rabota_manager_payable_postings WITH (security_invoker=true) AS
 SELECT order_id,kind,member_id,revision,order_number,gross,amount,occurred_at
 FROM private.rabota_manager_classified_postings WHERE fixed_id IS NULL
 UNION ALL
 SELECT NULL::uuid,'fixed',b.member_id,NULL::integer,NULL::integer,NULL::numeric,
   b.fixed::numeric/100,b.settled_on::timestamp AT TIME ZONE 'Europe/Moscow'
 FROM private.rabota_payroll_baseline b WHERE b.role='manager';

REVOKE ALL ON private.rabota_manager_classified_postings,private.rabota_manager_payable_postings
  FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.rabota_manager_totals(p_member uuid)
RETURNS TABLE(earned numeric,paid numeric) LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT
    coalesce((SELECT sum(amount) FROM private.rabota_manager_payable_postings WHERE member_id=p_member),0)
      +coalesce((SELECT sum(amount) FROM private.rabota_manager_months WHERE member_id=p_member),0),
    coalesce((SELECT sum(amount) FROM public.rabota_finance_operations
      WHERE master_user_id=p_member AND kind='manager_payout' AND voided_at IS NULL),0)
      +coalesce((SELECT b.settled::numeric/100 FROM private.rabota_payroll_baseline b
        WHERE b.member_id=p_member AND b.role='manager'),0)
$$;

-- Retain attribution of commissions to orders and sources. Reclassify the
-- included amounts against the fixed overhead on each original posting date.
-- Cash disbursements, including the opening credit, are never payroll costs.
CREATE OR REPLACE FUNCTION private.rabota_manager_costs() RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $$
  WITH entries AS MATERIALIZED (SELECT * FROM private.rabota_manager_classified_postings)
  SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.occurred_at,x.id),'[]'::jsonb) FROM (
    SELECT e.order_id,o.service_type,e.order_id::text||':'||e.kind AS id,e.amount,e.occurred_at
      FROM entries e JOIN public.rabota_orders o ON o.id=e.order_id
    UNION ALL
    SELECT NULL::uuid,NULL::text,member_id::text||':'||month::text,amount,((month+interval '1 month') AT TIME ZONE 'Europe/Moscow')-interval '1 microsecond'
      FROM private.rabota_manager_months WHERE amount>0
    UNION ALL
    SELECT NULL,NULL,'fixed:'||b.id,b.fixed::numeric/100,b.settled_on::timestamp AT TIME ZONE 'Europe/Moscow'
      FROM private.rabota_payroll_baseline b WHERE b.role='manager' AND b.fixed>0
    UNION ALL
    SELECT NULL,NULL,'included:'||e.order_id||':'||e.kind,-e.amount,e.occurred_at
      FROM entries e WHERE e.fixed_id IS NOT NULL AND e.amount<>0
  ) x
$$;

-- Keep the existing RPCs, locks, cost scopes, payout filters and chronology.
-- Definition guards above ensure we only edit the verified contracts.
DO $adjust$
DECLARE ddl text;
BEGIN
  ddl:=pg_get_functiondef('private.rabota_manager_month_earned(uuid,date)'::regprocedure);
  EXECUTE replace(ddl,'private.rabota_manager_postings','private.rabota_manager_payable_postings');

  ddl:=pg_get_functiondef('private.rabota_manager_close_months()'::regprocedure);
  EXECUTE replace(ddl,$a$WHERE m.role='manager' AND m.active$a$,
    $b$WHERE m.role='manager' AND m.active
    AND NOT EXISTS (SELECT FROM private.rabota_payroll_baseline b
      WHERE b.member_id=m.user_id AND b.role='manager' AND b.month=s.month::date)$b$);

  ddl:=pg_get_functiondef('private.rabota_payment_later_earnings(uuid,text,timestamptz)'::regprocedure);
  EXECUTE replace(ddl,$a$FROM private.rabota_manager_postings p
      WHERE p_role='manager' AND p.member_id=p_member$a$,
    $b$FROM private.rabota_manager_payable_postings p
      WHERE p_role='manager' AND p.member_id=p_member
   UNION ALL
   SELECT p.settled_on::timestamp AT TIME ZONE 'Europe/Moscow',-p.settled::numeric/100
     FROM private.rabota_payroll_baseline p
     WHERE p.role='manager' AND p_role='manager' AND p.member_id=p_member$b$);

  ddl:=pg_get_functiondef('private.rabota_manager_snapshot(uuid)'::regprocedure);
  ddl:=replace(ddl,'m public.rabota_members%ROWTYPE;', 'opening private.rabota_payroll_baseline%ROWTYPE; m public.rabota_members%ROWTYPE;');
  ddl:=replace(ddl,'SELECT * INTO t FROM private.rabota_manager_totals(v_member);',
    $b$SELECT * INTO opening FROM private.rabota_payroll_baseline WHERE member_id=v_member AND role='manager';
  SELECT * INTO t FROM private.rabota_manager_totals(v_member);$b$);
  ddl:=replace(ddl,$a$'paid',t.paid,$a$,
    $b$'paid',t.paid,'opening_paid',coalesce(opening.settled,0)::numeric/100,'opening_day',opening.settled_on,
    'restricted',v_actor=v_member AND v_role='manager' AND NOT (
      private.rabota_finance_allowed('salary.enabled',v_member,'cash') AND
      private.rabota_finance_allowed('salary.enabled',v_member,'card')),$b$);
  ddl:=replace(ddl,'private.rabota_manager_postings event','private.rabota_manager_payable_postings event');
  ddl:=replace(ddl,$a$order_id::text||':'||kind AS id$a$,
    $b$coalesce(order_id::text||':'||kind,'fixed:'||opening.id) AS id$b$);
  ddl:=replace(ddl,$a$CASE WHEN amount<0 THEN 'refund'$a$,
    $b$CASE WHEN kind='fixed' THEN 'minimum' WHEN amount<0 THEN 'refund'$b$);
  ddl:=replace(ddl,'jsonb_agg(to_jsonb(x) ORDER BY x.occurred_at DESC',
    $b$jsonb_agg(to_jsonb(x)||CASE WHEN x.id LIKE 'fixed:%' THEN '{"fixed":true}'::jsonb ELSE '{}'::jsonb END ORDER BY x.occurred_at DESC$b$);
  ddl:=replace(ddl,$a$'minimum',coalesce(c.minimum,mr.minimum),$a$,
    $b$'minimum',coalesce(b.fixed::numeric/100,c.minimum,mr.minimum),
      'fixed',b.fixed::numeric/100,'work_from',b.work_from,$b$);
  ddl:=replace(ddl,$a$'topup',coalesce(c.amount,greatest(mr.minimum-e.earned,0)),$a$,
    $b$'topup',CASE WHEN b.id IS NOT NULL THEN 0 ELSE coalesce(c.amount,greatest(mr.minimum-e.earned,0)) END,$b$);
  ddl:=replace(ddl,$a$'closed',c.month IS NOT NULL,$a$,
    $b$'closed',c.month IS NOT NULL OR (b.id IS NOT NULL AND (s.month+interval '1 month')::date<=v_today),$b$);
  ddl:=replace(ddl,'LEFT JOIN private.rabota_manager_months c ON',
    $b$LEFT JOIN private.rabota_payroll_baseline b ON b.id=opening.id AND b.month=s.month::date
      LEFT JOIN private.rabota_manager_months c ON$b$);
  EXECUTE ddl;
END $adjust$;

COMMIT;
