-- Personal order rows for the existing salary and wallet screens. All money
-- exposed by this projection is in kopecks. It never writes a forecast to
-- payroll, allocates a payout or changes the start of mutual settlements.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';

CREATE FUNCTION private.rabota_earn_statement_v1(p_member uuid,p_from date,p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  viewer uuid:=auth.uid();
  actor_role text:=private.rabota_access_actor();
  subject uuid:=coalesce(p_member,viewer);
  subject_role text;
  owner_view boolean:=actor_role='owner';
  rights jsonb:=private.rabota_finance_context();
  holder uuid:=private.rabota_wallet_master();
  today date:=(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date;
  wallet_day constant date:=date '2026-12-20';
  first_day date;
  lower_day date;
  upper_day date:=coalesce(p_to,'infinity'::date);
  visible_orders boolean;
  allocation jsonb:='[]';
  result jsonb;
BEGIN
  IF viewer IS NULL OR actor_role IS NULL OR (NOT owner_view AND subject<>viewer) THEN
    RAISE EXCEPTION 'Нет доступа к личному заработку' USING ERRCODE='42501';
  END IF;
  SELECT m.role INTO subject_role FROM public.rabota_members m
    WHERE m.user_id=subject AND m.role IN ('manager','master') AND
      (owner_view OR (m.active AND m.blocked_at IS NULL AND m.archived_at IS NULL AND m.role=actor_role));
  IF subject_role IS NULL OR (subject_role='master' AND (subject IS DISTINCT FROM holder
      OR (NOT owner_view AND NOT coalesce(rights @> '{"wallet.enabled":true,"wallet.accruals":true}',false))))
    OR (subject_role='manager' AND NOT owner_view AND
      private.rabota_in_ledger(rights,'salary.enabled',subject,NULL) IS DISTINCT FROM true) THEN
    RAISE EXCEPTION 'Нет доступа к личному заработку' USING ERRCODE='42501';
  END IF;
  IF NOT isfinite(p_from) OR NOT isfinite(p_to) OR p_to<p_from THEN
    RAISE EXCEPTION 'Проверьте даты периода' USING ERRCODE='23514';
  END IF;

  -- Archive access is to the employee's own earnings only. The original
  -- restricted order table, wallet journal, reports and other wages stay private.
  IF subject_role='master' THEN
    first_day:=date '2026-12-01';
  ELSE
    SELECT coalesce(
      (SELECT b.work_from FROM private.rabota_payroll_baseline b WHERE b.member_id=subject AND b.role='manager'),
      (SELECT min(r.effective_at AT TIME ZONE 'Europe/Moscow')::date FROM private.rabota_manager_rules r WHERE r.member_id=subject),
      today) INTO first_day;
  END IF;
  lower_day:=greatest(first_day,p_from);
  visible_orders:=owner_view OR coalesce(rights @> '{"orders.enabled":true,"orders.full":true}',false);
  IF subject_role='master' AND today>=wallet_day AND upper_day>=wallet_day AND lower_day<=today THEN
    -- Reuse the existing chronological attribution of held wages, prepaid
    -- travel and payouts. Never infer a historical receiver from the recorder.
    allocation:=private.rabota_payment_holder_statement(subject,false,greatest(wallet_day,lower_day),
      least(today,upper_day))->'orders';
  END IF;

  WITH allocated AS (
    SELECT (a->>'order_id')::uuid AS order_id,a->>'status' AS state,
      (a->>'held')::bigint AS held,(a->>'paid')::bigint AS issued,(a->>'due')::bigint AS due
    FROM jsonb_array_elements(allocation) a
  ), fees AS (
    -- Read the real commission ledger, including refunds and corrections.
    -- The guaranteed minimum is already displayed separately by payment_staff.
    SELECT p.order_id,(sum(p.amount)*100)::bigint AS amount,
      coalesce(max(p.revision) FILTER (WHERE p.kind='order'),max(p.revision)) AS revision
    FROM private.rabota_manager_postings p WHERE subject_role='manager' AND p.member_id=subject
    GROUP BY p.order_id
  ), trips AS (
    SELECT t.order_id,(sum(t.delta)*100)::bigint AS credited
    FROM private.rabota_payroll_travel_events t WHERE subject_role='master' AND t.master_user_id=subject
    GROUP BY t.order_id
  ), scoped AS MATERIALIZED (
    SELECT o.id,o.order_number,o.name,o.service_type,o.service_revision,o.appointment_date,o.paid_at,
      o.status,o.paid,o.assigned_user_id,
      o.status='Выполнен' AND NOT o.paid AND o.service_type='diagnostic'
        AND o.price=0 AND o.travel_amount=0 AS free,
      CASE WHEN o.paid THEN private.rabota_effective_paid_day(o.id,o.paid_at)
           ELSE o.appointment_date END AS day,
      visible_orders AND (owner_view OR CASE rights->>'orders.scope'
        WHEN 'all' THEN true WHEN 'own' THEN o.created_by=viewer
        WHEN 'assigned' THEN o.assigned_user_id=viewer ELSE false END) AS visible,
      coalesce((x.facts->>'service')::bigint,(e.paid_amount*100)::bigint,(o.price*100)::bigint) AS service,
      (o.travel_amount*100)::bigint AS billed_trip,
      (e.earned_amount*100)::bigint AS recorded_labor,e.earned_at,e.rule_version,
      (v.helper_amount*100)::bigint AS actual_helper,
      (x.facts->>'held')::bigint AS saved_held,(x.facts->>'bonus')::bigint AS saved_bonus,(x.facts->>'rate')::numeric AS saved_rate,
      pf.amount AS commission,pf.revision,
      r.order_id IS NOT NULL AS refunded,hold.payroll_on_hold IS TRUE AS on_hold
    FROM public.rabota_orders o
    LEFT JOIN private.rabota_order_earnings e ON subject_role='master' AND e.order_id=o.id
    LEFT JOIN private.rabota_payroll_earnings_v3 v ON v.order_id=e.order_id
    LEFT JOIN private.rabota_order_money_current x ON x.order_id=o.id AND x.wallet
    LEFT JOIN private.rabota_payroll_cutover_holds_v3 hold ON hold.order_id=o.id
    LEFT JOIN private.rabota_payroll_refunds_v3 r ON r.order_id=o.id
    LEFT JOIN fees pf ON pf.order_id=o.id
    WHERE (o.status<>'Отменён' OR (r.order_id IS NOT NULL AND o.paid))
      AND CASE WHEN subject_role='master' THEN
        CASE WHEN o.paid THEN coalesce(e.master_user_id,o.assigned_user_id)=subject ELSE o.assigned_user_id=subject END
        ELSE o.created_by=subject END
      AND ((o.paid AND o.paid_at IS NOT NULL) OR (NOT o.paid AND o.appointment_date BETWEEN lower_day AND upper_day))
  ), terms AS (
    SELECT s.*,a.held,a.issued,a.due,a.state,prior.retained,
      b.cutoff IS NOT NULL AND s.earned_at<b.cutoff AND s.day<wallet_day AND s.saved_held IS NULL AS covered,
      coalesce(trips.credited,0) AS actual_trip,
      CASE WHEN s.service_type='diagnostic' THEN (diagnostic.settings->>'ratePercent')::numeric/100
        WHEN s.paid THEN coalesce(s.saved_rate,CASE WHEN s.rule_version=policy.rule_version THEN policy.rate END)
        ELSE policy.rate END AS rate,
      CASE WHEN s.service_type='diagnostic' THEN 0
        WHEN s.paid THEN coalesce(s.saved_bonus,CASE WHEN s.rule_version=policy.rule_version THEN (policy.bonus*100)::bigint END)
            -coalesce(s.actual_helper,0)
        WHEN h.helper_id IS NULL THEN (policy.bonus*100)::bigint
        WHEN h.confirmed AND h.master_id=subject AND policy.bonus>=1500 THEN (policy.bonus*100)::bigint-150000
        END AS allowance,
      CASE WHEN s.service_type='diagnostic' THEN s.service
        WHEN s.assigned_user_id=holder THEN s.service ELSE s.service+s.billed_trip END AS fee_base,
      (diagnostic.settings->>'managerFee')::numeric AS diagnostic_fee,
      mr.threshold1,mr.threshold2,mr.fee1,mr.fee2,mr.fee3
    FROM scoped s
    LEFT JOIN allocated a ON a.order_id=s.id
    LEFT JOIN trips ON trips.order_id=s.id
    LEFT JOIN private.rabota_payroll_baseline b ON b.member_id=subject AND b.role='master'
    LEFT JOIN private.rabota_prior_receipts prior ON prior.order_id=s.id AND prior.master_id=subject
      AND prior.recorded_payment_at=s.paid_at
    LEFT JOIN private.rabota_business_settings_versions diagnostic ON s.service_type='diagnostic'
      AND diagnostic.section='diagnostic' AND diagnostic.revision=s.service_revision
    LEFT JOIN private.rabota_payroll_policy_v3 policy ON policy.master_user_id=subject AND policy.singleton
    LEFT JOIN private.rabota_helper_assignments h ON h.order_id=s.id
    LEFT JOIN LATERAL (
      SELECT rule.* FROM private.rabota_manager_rules rule
      WHERE subject_role='manager' AND rule.member_id=subject AND CASE WHEN s.paid
        THEN rule.revision=s.revision ELSE rule.effective_at<=statement_timestamp() END
      ORDER BY rule.revision DESC LIMIT 1
    ) mr ON true
    WHERE s.day BETWEEN lower_day AND upper_day
      AND (s.paid OR s.visible)
      AND (subject_role='master' OR s.commission IS NOT NULL OR (NOT s.paid AND mr.member_id IS NOT NULL)
        OR (s.service_type='diagnostic' AND s.service=0))
  ), classify AS (
    SELECT t.*,
      CASE WHEN t.free THEN 'free'
        WHEN NOT t.paid THEN CASE WHEN t.status='Выполнен' THEN 'unpaid' ELSE 'upcoming' END
        WHEN subject_role='master' AND (t.on_hold OR t.recorded_labor IS NULL
          OR (t.day>=wallet_day AND coalesce(t.state,'review')='review')) THEN 'review'
        WHEN t.refunded THEN 'refunded' ELSE 'paid' END AS state_code,
      CASE WHEN t.service_type='diagnostic' THEN CASE WHEN t.service=0 THEN 0 ELSE t.diagnostic_fee END
        WHEN t.fee_base<t.threshold1*100 THEN t.fee1
        WHEN t.fee_base<t.threshold2*100 THEN t.fee2 ELSE t.fee3 END AS fee_forecast,
      CASE WHEN t.service_type='diagnostic' THEN 'Диагностика'
        WHEN t.threshold1 IS NULL THEN 'По условиям заказа'
        WHEN t.fee_base<t.threshold1*100 THEN 'До '||trim_scale(t.threshold1)||' ₽'
        WHEN t.fee_base<t.threshold2*100 THEN 'От '||trim_scale(t.threshold1)||' ₽ до '||trim_scale(t.threshold2)||' ₽'
        ELSE 'От '||trim_scale(t.threshold2)||' ₽' END AS tariff
    FROM terms t
  ), amounts AS (
    SELECT c.*,
      CASE WHEN state_code='review' THEN NULL
        WHEN subject_role='manager' THEN CASE WHEN paid THEN coalesce(commission,0)
          WHEN service IS NULL OR (service=0 AND service_type='flush') THEN NULL ELSE (fee_forecast*100)::bigint END
        WHEN refunded OR free THEN 0
        WHEN paid THEN recorded_labor
        WHEN service IS NULL OR (service=0 AND service_type='flush') OR allowance IS NULL THEN NULL
        ELSE round(service*rate)::bigint+allowance END AS labor,
      CASE WHEN subject_role='master' AND state_code<>'review'
        THEN CASE WHEN paid THEN actual_trip ELSE billed_trip END END AS road,
      CASE WHEN subject_role='master' AND state_code IN ('paid','refunded')
        THEN CASE WHEN day<wallet_day THEN coalesce(retained,saved_held) ELSE held END END AS retained_known
    FROM classify c
  ), computed AS (
    SELECT x.*,
      CASE WHEN subject_role='manager' OR refunded OR free THEN 0
           WHEN labor IS NOT NULL AND allowance BETWEEN 0 AND labor AND round(service*rate)=labor-allowance
             THEN allowance END AS bonus,
      labor+coalesce(road,0) AS earned
    FROM amounts x
  ), rows AS (
    SELECT d.*,state_code IN ('upcoming','unpaid') AS forecast,labor-bonus AS work,
      CASE WHEN subject_role='master' AND day>=wallet_day AND paid AND state_code<>'review' THEN issued END AS paid_separately,
      CASE WHEN subject_role='master' AND paid AND state_code<>'review' THEN
        CASE WHEN day>=wallet_day THEN due WHEN covered OR retained IS NOT NULL THEN 0
             WHEN saved_held IS NOT NULL THEN greatest(0,labor+road-saved_held) END END AS outstanding
    FROM computed d
  )
  SELECT jsonb_build_object(
    'member_id',subject,'role',subject_role,'today',today,'first_day',first_day,
    'from',coalesce(p_from,first_day),'to',coalesce(p_to,greatest(today,max(day),p_from)),
    'work',coalesce(sum(work) FILTER (WHERE NOT forecast),0),
    'bonus',coalesce(sum(bonus) FILTER (WHERE NOT forecast),0),
    'travel',coalesce(sum(road) FILTER (WHERE NOT forecast),0),
    'earned',coalesce(sum(earned) FILTER (WHERE NOT forecast),0),
    'held',coalesce(sum(retained_known),0),'paid',coalesce(sum(paid_separately),0),
    'due',coalesce(sum(outstanding),0),
    'expected',coalesce(sum(earned) FILTER (WHERE forecast),0),
    'expected_work',coalesce(sum(work) FILTER (WHERE forecast),0),
    'orders',coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'day',day,'status',state_code,'work',work,'earned',earned,
      'bonus',CASE WHEN subject_role='master' AND labor IS NOT NULL THEN bonus END,
      'travel',road,'held',retained_known,'paid',paid_separately,'due',outstanding,
      'closed',CASE WHEN covered OR retained IS NOT NULL THEN true END)
      ||CASE WHEN visible THEN jsonb_build_object('order_id',id,'order_number',order_number,'name',name,
        'service_type',service_type,'appointment_date',appointment_date,
        'paid_at',CASE WHEN retained IS NULL THEN paid_at END,
        'service',CASE WHEN state_code<>'review' AND (subject_role='manager' OR owner_view OR
          rights @> '{"wallet.reconcile":true}') THEN service END,
        'rate',CASE WHEN subject_role='master' AND bonus IS NOT NULL AND labor>0 THEN rate*100 END,
        'tariff',CASE WHEN subject_role='manager' THEN tariff END)
      ELSE '{}'::jsonb END)
      ORDER BY day DESC,order_number DESC,id),'[]'))
  INTO result FROM rows;
  RETURN result;
END $$;

CREATE FUNCTION public.rabota_earn_statement_v1(p_member uuid DEFAULT NULL,p_from date DEFAULT NULL,p_to date DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_earn_statement_v1(p_member,p_from,p_to);
REVOKE ALL ON FUNCTION private.rabota_earn_statement_v1(uuid,date,date),public.rabota_earn_statement_v1(uuid,date,date)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_earn_statement_v1(uuid,date,date),public.rabota_earn_statement_v1(uuid,date,date)
  TO authenticated;
COMMIT;
