-- An owner-confirmed opening credit closes existing earnings without creating
-- a payout, changing the client receipt, or moving any cash. All units in the
-- helpers below are kopecks, including the immutable facts of imported orders.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';

DO $expected$
DECLARE f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('private.rabota_payroll_totals_v3(uuid,timestamptz)', '363b7c02b474bdc49c469a70121d92b5'),
    ('private.rabota_payroll_member_v3(uuid,timestamptz,boolean)', 'a912e68da2c38534c63da146b2041569'),
    ('private.rabota_payment_holder_statement(uuid,boolean,date,date)', '7120d20f53d00437dafd7b8a7ab49cff'),
    ('private.rabota_order_pay_facts(public.rabota_orders,jsonb)', 'c987c738612eee1100aab4829e44efb0'),
    ('private.rabota_mark_prepaid_trips()', '06331b7266b802155c92685054dc3a3a')
  ) v(sig,digest) LOOP
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f.sig::regprocedure) IS DISTINCT FROM f.digest THEN
      RAISE EXCEPTION 'Review changed payroll function %',f.sig;
    END IF;
  END LOOP;
END $expected$;

-- Resolve only listed historical receipts. If the money was held by the
-- master it is already counted by rabota_order_held. Subtract the ORIGINAL
-- amount from the credit, so later corrections and refunds still take effect.
CREATE OR REPLACE FUNCTION private.rabota_opening_paid(p_member uuid) RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE credit bigint;
BEGIN
  SELECT b.settled-CASE WHEN b.role='master' THEN coalesce((
    SELECT sum((e.facts->>'held')::bigint-(e.facts->>'payroll_reallocated')::bigint)
      FROM private.rabota_payroll_baseline_orders x
      JOIN private.rabota_order_money_events e ON e.order_id=x.order_id
      WHERE x.baseline_id=b.id AND x.disputed AND e.wallet AND e.action='pay'
        AND e.at_time<=b.cutoff AND e.params->>'source'='cutover' AND e.facts->>'receiver'='master'
  ),0)::bigint ELSE 0 END INTO credit
  FROM private.rabota_payroll_baseline b WHERE b.member_id=p_member;
  IF credit<0 THEN
    RAISE EXCEPTION 'Проверьте входящий расчёт и удержанные начисления мастера' USING ERRCODE='23514';
  END IF;
  RETURN coalesce(credit,0);
END $$;

-- If the company received that payment, the original labor and unpaid
-- travel were covered by the opening credit instead. Keep them attributable
-- to their order in the personal statement and the full-refund calculation.
CREATE FUNCTION private.rabota_opening_claim(p_master uuid,p_order uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN (
  SELECT (e.facts->>'master')::bigint+(e.facts->>'travel')::bigint-(e.facts->>'prepaid_travel')::bigint
    FROM private.rabota_payroll_baseline b
    JOIN private.rabota_payroll_baseline_orders x ON x.baseline_id=b.id
    JOIN private.rabota_order_money_events e ON e.order_id=x.order_id
    WHERE b.role='master' AND b.member_id=p_master AND x.order_id=p_order AND x.disputed
      AND e.wallet AND e.action='pay' AND e.at_time<=b.cutoff
      AND e.params->>'source'='cutover' AND e.facts->>'receiver'='company'
);

-- Only an identified, already earned trip is prepaid. A subsequent increase
-- remains payable, a decrease retains at most the current allowance, and a
-- reassignment cannot transfer this credit to a different master.
CREATE FUNCTION private.rabota_opening_trip(p_master uuid,p_order uuid,p_at timestamptz DEFAULT 'infinity')
RETURNS bigint LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN (
  SELECT least(x.travel,greatest(0,(sum(t.delta)*100)::bigint))
    FROM private.rabota_payroll_baseline b
    JOIN private.rabota_payroll_baseline_orders x ON x.baseline_id=b.id
    JOIN private.rabota_payroll_travel_events t ON t.order_id=x.order_id AND t.master_user_id=b.member_id
    WHERE b.role='master' AND b.member_id=p_master AND x.order_id=p_order
      AND NOT x.disputed AND x.travel>0 AND b.cutoff<=p_at AND t.occurred_at<=p_at
    GROUP BY x.travel,b.cutoff
    HAVING sum(t.delta) FILTER (WHERE t.occurred_at<=b.cutoff)*100=x.travel
);

-- Return zero rows if no credit is known. A real, but ambiguous (NULL)
-- payout link always wins over a prior credit and still requires review.
CREATE FUNCTION private.rabota_trip_credit(p_master uuid,p_order uuid)
RETURNS TABLE(operation_id uuid,credited bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  WITH latest AS MATERIALIZED (
    SELECT x.operation_id,x.credited FROM private.rabota_trip_payout_links x
    JOIN public.rabota_finance_operations f ON f.id=x.operation_id AND f.voided_at IS NULL
    WHERE x.order_id=p_order AND f.master_user_id=p_master ORDER BY f.created_at DESC,f.id DESC LIMIT 1
  ), opening AS MATERIALIZED (
    SELECT private.rabota_opening_trip(p_master,p_order) AS amount WHERE NOT EXISTS (SELECT FROM latest)
  )
  SELECT * FROM latest UNION ALL SELECT NULL::uuid,amount FROM opening WHERE amount IS NOT NULL
$$;

REVOKE ALL ON FUNCTION private.rabota_opening_paid(uuid),private.rabota_opening_claim(uuid,uuid),
  private.rabota_opening_trip(uuid,uuid,timestamptz),private.rabota_trip_credit(uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;

-- These are the existing payroll and payout limits. Keep cash operations
-- separate from the credit, including in the former payroll snapshot RPC.
DO $adjust$
DECLARE ddl text;
BEGIN
  ddl:=pg_get_functiondef('private.rabota_payroll_totals_v3(uuid,timestamptz)'::regprocedure);
  EXECUTE replace(ddl,'private.rabota_order_held(p_master_user_id)',
    'private.rabota_opening_paid(p_master_user_id)::numeric/100 + private.rabota_order_held(p_master_user_id)');

  ddl:=pg_get_functiondef('private.rabota_payroll_member_v3(uuid,timestamptz,boolean)'::regprocedure);
  EXECUTE replace(ddl,$a$'paid',t.paid,$a$,
    $b$'paid',t.paid,'opening_paid',private.rabota_opening_paid(p_master)::numeric/100,
      'opening_day',(SELECT settled_on FROM private.rabota_payroll_baseline WHERE member_id=p_master AND role='master'),$b$);

  ddl:=pg_get_functiondef('private.rabota_payment_holder_statement(uuid,boolean,date,date)'::regprocedure);
  ddl:=replace(ddl,$a$(x.facts->>'prepaid_travel')::bigint AS advance,$a$,
    $b$(x.facts->>'prepaid_travel')::bigint+coalesce(private.rabota_opening_claim(viewer,o.id),0) AS advance,$b$);
  -- Trip links are cumulative. Only the increase consumes the first real
  -- payout after the opening, even if it also covers another paid order.
  EXECUTE replace(ddl,'lag(l.credited,1,0)',
    'lag(l.credited,1,coalesce(private.rabota_opening_trip(viewer,l.order_id,p.created_at),0))');

  -- The payout trigger and client-payment snapshot must agree on which
  -- trips were paid in advance. No synthetic operation ID or link is needed.
  ddl:=pg_get_functiondef('private.rabota_order_pay_facts(public.rabota_orders,jsonb)'::regprocedure);
  EXECUTE replace(ddl,
    $a$FROM private.rabota_trip_payout_links x
      JOIN public.rabota_finance_operations f ON f.id=x.operation_id AND f.voided_at IS NULL
      WHERE x.order_id=o.id ORDER BY f.created_at DESC,f.id DESC LIMIT 1$a$,
    $b$FROM private.rabota_trip_credit(o.assigned_user_id,o.id) x$b$);

  ddl:=pg_get_functiondef('private.rabota_mark_prepaid_trips()'::regprocedure);
  EXECUTE replace(ddl,
    $a$FROM private.rabota_trip_payout_links x
      JOIN public.rabota_finance_operations f ON f.id=x.operation_id AND f.voided_at IS NULL
      WHERE x.order_id=o.id ORDER BY f.created_at DESC,f.id DESC LIMIT 1$a$,
    $b$FROM private.rabota_trip_credit(NEW.master_user_id,o.id) x$b$);
END $adjust$;
COMMIT;
