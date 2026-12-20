-- A personal statement, calculated from existing events. No opening balance,
-- payment allocations or additional earnings are recorded by this migration.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='45s';
SET LOCAL search_path='';

CREATE OR REPLACE FUNCTION private.rabota_raul_earnings_v1(p_from date,p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  viewer uuid:=auth.uid();
  rights jsonb:=private.rabota_my_rights();
  details boolean:=rights->'wallet.reconcile'='true'::jsonb;
  start_at constant timestamptz:='2026-12-20 00:00:00+03';
  activated timestamptz;
  result jsonb;
BEGIN
  IF viewer IS NULL OR viewer IS DISTINCT FROM private.rabota_wallet_master()
    OR private.rabota_access_actor() IS DISTINCT FROM 'master'
    OR rights->'wallet.enabled' IS DISTINCT FROM 'true'::jsonb
    OR rights->'wallet.accruals' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'Нет доступа к личному заработку' USING ERRCODE='42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_to) OR p_from>p_to OR p_from<date '2026-12-20' THEN
    RAISE EXCEPTION 'Выберите период начиная с 20 декабря 2026 года' USING ERRCODE='23514';
  END IF;
  SELECT activated_at INTO STRICT activated FROM private.rabota_payroll_policy_v3 WHERE singleton;

  -- Use the effective corrected earning and the bonus in the original terms.
  -- All monetary fields returned by this RPC are integer kopecks. Apply the
  -- requested date range only AFTER attribution across the entire timeline.
  WITH jobs AS (
    SELECT o.id,o.order_number,o.paid_at,o.service_type,x.facts AS f,
      x.action='refund' AS refunded,
      CASE WHEN x.action='refund' THEN 0 ELSE (e.earned_amount*100)::bigint END AS labor,
      CASE WHEN x.action='refund' THEN 0 ELSE (x.facts->>'bonus')::bigint END AS bonus,
      CASE WHEN x.action='refund' AND x.facts->'travel_taken' IS DISTINCT FROM 'true'::jsonb
        THEN 0 ELSE (x.facts->>'travel')::bigint END AS travel,
      (x.facts->>'prepaid_travel')::bigint AS advance,
      (x.facts->>'held')::bigint AS held,
      (x.facts->>'payroll_reallocated')::bigint AS reversed,
      i.id IS NOT NULL OR x.order_id IS NULL OR e.order_id IS NULL
        OR x.facts->>'receiver' IS NULL OR x.facts->>'held' IS NULL
        OR x.facts->>'bonus' IS NULL OR x.facts->>'prepaid_travel' IS NULL
        OR x.facts->>'payroll_reallocated' IS NULL AS disputed
    FROM public.rabota_orders o
    LEFT JOIN private.rabota_order_money_current x ON x.order_id=o.id AND x.wallet
    LEFT JOIN private.rabota_order_earnings e ON e.order_id=o.id AND e.master_user_id=viewer
    LEFT JOIN private.rabota_wallet_issues i ON i.id=o.id AND i.resolved_at IS NULL
    WHERE o.assigned_user_id=viewer AND o.paid AND o.paid_at>=start_at
  ), claims AS (
    -- What could have been paid out by the company AFTER this client's
    -- payment? Previously paid trips stay with the order. Reversals of a
    -- distributed earning consume the original payout even after a refund.
    SELECT j.*,labor+travel AS earned,
      CASE WHEN disputed THEN 0 ELSE greatest(0,labor+travel-held+reversed-advance) END AS claim
    FROM jobs j
  ), payouts AS (
    SELECT p.id,p.created_at,(100*p.amount)::bigint AS amount
    FROM private.rabota_payroll_operations_v3(viewer,activated) p
    WHERE p.created_at>=start_at AND p.kind='v3' AND p.order_id IS NULL
  ), advances AS (
    -- credited is cumulative for one booking. Never spend the same payout
    -- first as trip money and again as settlement for a paid order.
    SELECT p.id,l.credited-lag(l.credited,1,0) OVER (
      PARTITION BY l.order_id ORDER BY p.created_at,p.id) AS credited
    FROM payouts p JOIN private.rabota_trip_payout_links l ON l.operation_id=p.id
  ), flow AS (
    SELECT paid_at AS at_time,0 AS priority,id,claim AS amount FROM claims WHERE claim>0
    UNION ALL
    SELECT p.created_at,1,p.id,-greatest(0,p.amount-coalesce(a.trips,0))
    FROM payouts p LEFT JOIN (
      SELECT id,sum(greatest(credited,0)) AS trips FROM advances GROUP BY id
    ) a USING(id)
  ), running AS (
    SELECT amount,sum(amount) OVER (ORDER BY at_time,priority,id) AS payable
    FROM flow
  ), bounds AS (
    -- Payouts are aggregate in payroll v3. Upper bound: assign them oldest
    -- first, discarding any surplus paid before a claim existed. Lower bound:
    -- reserve the entire outstanding payroll balance for the new orders.
    -- If an old balance or unallocated advance makes a result ambiguous, it
    -- stays under review. No pre-cutover amount leaves the server. A negative
    -- minimum of the running payable measures the part of payouts that cannot
    -- cover these orders because they happened before the matching earnings.
    SELECT greatest(0,r.claimed-greatest(0,t.earned-t.paid)*100) AS floor_paid,
      r.available AS ceiling_paid,t.paid>t.earned AS excess
    FROM private.rabota_payroll_totals_v3(viewer,activated) t CROSS JOIN (
      SELECT coalesce(sum(amount) FILTER (WHERE amount>0),0) AS claimed,
        coalesce(-sum(amount) FILTER (WHERE amount<0),0)+least(0,min(payable)) AS available
      FROM running
    ) r
  ), ordered AS (
    SELECT c.*,sum(claim) OVER (ORDER BY paid_at,id)-claim AS preceding_claims FROM claims c
  ), attributed AS (
    SELECT o.*,
      least(claim,greatest(0,floor_paid-preceding_claims)) AS minimum_paid,
      least(claim,greatest(0,ceiling_paid-preceding_claims)) AS maximum_paid,
      excess
    FROM ordered o CROSS JOIN bounds
    WHERE (paid_at AT TIME ZONE 'Europe/Moscow')::date BETWEEN p_from AND p_to
  ), settled AS (
    SELECT a.*,minimum_paid+advance-reversed AS paid,
      disputed OR minimum_paid<>maximum_paid OR (excess AND claim>0)
        OR advance+minimum_paid<reversed OR advance+minimum_paid-reversed+held>earned AS review
    FROM attributed a
  ), projected AS (
    SELECT s.*,earned-held-paid AS due,
      CASE WHEN review THEN 'review' WHEN refunded THEN 'refunded'
        WHEN f->>'receiver'='master' THEN 'held'
        WHEN earned=held+paid THEN 'paid'
        WHEN held+paid>0 THEN 'partial' ELSE 'pending' END AS status
    FROM settled s
  )
  SELECT jsonb_build_object(
    'from',p_from,'to',p_to,'today',(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date,
    'work',coalesce(sum(labor-bonus) FILTER (WHERE NOT review),0),
    'bonus',coalesce(sum(bonus) FILTER (WHERE NOT review),0),
    'travel',coalesce(sum(travel) FILTER (WHERE NOT review),0),
    'earned',coalesce(sum(earned) FILTER (WHERE NOT review),0),
    'held',coalesce(sum(held) FILTER (WHERE NOT review),0),
    'paid',coalesce(sum(paid) FILTER (WHERE NOT review),0),
    'received',coalesce(sum(held+paid) FILTER (WHERE NOT review),0),
    'due',coalesce(sum(due) FILTER (WHERE NOT review),0),
    'orders',coalesce(jsonb_agg(
      jsonb_build_object('order_id',id,'order_number',order_number,'paid_at',paid_at,'status',status)
      ||CASE WHEN review THEN '{}'::jsonb ELSE
        jsonb_build_object('service_type',service_type,'receiver',f->'receiver',
          'work',labor-bonus,'bonus',bonus,'travel',travel,'earned',earned,
          'held',held,'paid',paid,'received',held+paid,'due',due)
        ||CASE WHEN details THEN jsonb_build_object(
          'service',f->'service','discount',f->'discount','total',f->'total','billed_travel',f->'travel',
          'transfer',(SELECT sum(j.delta) FROM private.rabota_wallet_journal j WHERE j.order_id=p.id))
          ELSE '{}'::jsonb END
        END ORDER BY paid_at DESC,id DESC),'[]'::jsonb))
  INTO result FROM projected p;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.rabota_raul_earnings_v1(p_from date,p_to date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_raul_earnings_v1(p_from,p_to);
REVOKE ALL ON FUNCTION private.rabota_raul_earnings_v1(date,date),public.rabota_raul_earnings_v1(date,date)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_raul_earnings_v1(date,date),public.rabota_raul_earnings_v1(date,date)
  TO authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;
