-- Administrative import only, never called from a client or automatically.
-- All amounts are kopecks, cutoff is the existing till start, not a payment time.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';

CREATE FUNCTION private.rabota_reconcile_opening(
  p_owner uuid,p_member uuid,p_cutoff timestamptz,p_day date,p_settled bigint,
  p_earned bigint,p_paid bigint,p_basis text,p_start date DEFAULT NULL,p_fixed bigint DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  prior private.rabota_payroll_baseline%ROWTYPE;
  staff record;
  period date:=date_trunc('month',p_start::timestamp)::date;
  result uuid;
  trip record;
  covered bigint:=0;
BEGIN
  PERFORM private.rabota_payments_lock();
  PERFORM pg_advisory_xact_lock(74005205,1);
  PERFORM 1 FROM public.rabota_members WHERE user_id=p_owner AND role='owner'
    AND active AND archived_at IS NULL AND blocked_at IS NULL FOR UPDATE;
  IF NOT FOUND OR p_member IS NOT DISTINCT FROM p_owner THEN
    RAISE EXCEPTION 'Проверьте владельца' USING ERRCODE='42501';
  END IF;
  SELECT * INTO prior FROM private.rabota_payroll_baseline WHERE member_id=p_member;
  IF FOUND THEN
    IF (prior.approved_by,prior.cutoff,prior.settled_on,prior.settled,prior.prior_earned,
        prior.prior_paid,prior.basis,prior.work_from,prior.fixed)
        IS NOT DISTINCT FROM (p_owner,p_cutoff,p_day,p_settled,p_earned,p_paid,p_basis,p_start,p_fixed) THEN
      RETURN prior.id;
    END IF;
    RAISE EXCEPTION 'Сверка уже проведена с другими условиями' USING ERRCODE='23505';
  END IF;
  IF NOT EXISTS(SELECT FROM private.rabota_payment_opening WHERE started_at=p_cutoff AND actor=p_owner)
    OR EXISTS(SELECT FROM private.rabota_payment_actions)
    OR EXISTS(SELECT FROM private.rabota_payment_flows WHERE data->>'before_start'='false')
    OR EXISTS(SELECT FROM private.rabota_order_money_events WHERE at_time>=p_cutoff) THEN
    RAISE EXCEPTION 'Движения кассы изменились. Повторите сверку' USING ERRCODE='40001';
  END IF;
  PERFORM 1 FROM public.rabota_members WHERE user_id=p_member AND role IN ('master','manager')
    AND active AND archived_at IS NULL AND blocked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Сотрудник недоступен' USING ERRCODE='42501'; END IF;
  SELECT * INTO STRICT staff FROM private.rabota_payment_staff_totals() WHERE id=p_member;
  IF (staff.earned,staff.paid) IS DISTINCT FROM (p_earned,p_paid) OR least(p_settled,p_earned,p_paid)<0 THEN
    RAISE EXCEPTION 'Остатки изменились. Повторите сверку' USING ERRCODE='40001';
  END IF;
  IF staff.role='manager' THEN
    IF p_start IS NULL OR p_fixed IS NULL OR p_paid<>0
      OR date_trunc('month',p_cutoff AT TIME ZONE 'Europe/Moscow')::date<>period
      OR NOT EXISTS(SELECT FROM private.rabota_manager_month_rule(p_member,period) WHERE minimum IS NOT NULL)
      OR EXISTS(SELECT FROM private.rabota_manager_months WHERE member_id=p_member)
      OR EXISTS(SELECT FROM private.rabota_manager_postings WHERE member_id=p_member AND
        (occurred_at>=p_cutoff OR occurred_at<(p_start::timestamp AT TIME ZONE 'Europe/Moscow')))
      OR EXISTS(SELECT FROM public.rabota_finance_operations WHERE master_user_id=p_member AND kind='manager_payout') THEN
      RAISE EXCEPTION 'Проверьте первый месяц и предыдущие выплаты' USING ERRCODE='23514';
    END IF;
  ELSIF staff.role<>'master' OR p_member IS DISTINCT FROM private.rabota_wallet_master()
    OR p_fixed IS NOT NULL OR p_start IS NOT NULL OR p_earned-p_paid<>p_settled
    OR EXISTS(SELECT FROM private.rabota_wallet_issues i LEFT JOIN public.rabota_orders o ON o.id=i.id
      WHERE i.resolved_at IS NULL AND (i.kind<>'legacy_receiver' OR o.assigned_user_id IS DISTINCT FROM p_member
        OR o.updated_at IS DISTINCT FROM i.version OR o.paid IS NOT TRUE OR o.paid_at IS NULL OR o.paid_at>=p_cutoff
        OR NOT EXISTS(SELECT FROM private.rabota_order_earnings e
          WHERE e.order_id=i.id AND e.master_user_id=p_member))) THEN
    RAISE EXCEPTION 'Проверьте заказы мастера' USING ERRCODE='23514';
  END IF;
  INSERT INTO private.rabota_payroll_baseline(member_id,role,cutoff,settled_on,settled,work_from,
    fixed,month,approved_by,basis,prior_earned,prior_paid)
  VALUES (p_member,staff.role,p_cutoff,p_day,p_settled,p_start,p_fixed,period,p_owner,p_basis,p_earned,p_paid)
  RETURNING id INTO result;
  IF staff.role='master' THEN
    INSERT INTO private.rabota_payroll_baseline_orders(baseline_id,order_id,disputed,travel)
      SELECT result,id,true,0 FROM private.rabota_wallet_issues WHERE resolved_at IS NULL;
    SELECT coalesce(sum(e.earned_amount+o.travel_amount)*100,0) INTO covered
      FROM private.rabota_payroll_baseline_orders x JOIN public.rabota_orders o ON o.id=x.order_id
      JOIN private.rabota_order_earnings e ON e.order_id=x.order_id AND e.master_user_id=p_member
      WHERE x.baseline_id=result AND x.disputed;
    FOR trip IN
      SELECT t.order_id,o.assigned_user_id,o.travel_amount,sum(t.delta) amount,max(t.occurred_at) latest
      FROM private.rabota_payroll_travel_events t JOIN public.rabota_orders o ON o.id=t.order_id
      WHERE t.master_user_id=p_member AND NOT o.paid
      GROUP BY t.order_id,o.assigned_user_id,o.travel_amount HAVING sum(t.delta)<>0
    LOOP
      IF trip.assigned_user_id IS DISTINCT FROM p_member OR trip.latest>=p_cutoff
        OR trip.amount IS DISTINCT FROM trip.travel_amount OR trip.amount<=0
        OR EXISTS(SELECT FROM private.rabota_trip_payout_links WHERE order_id=trip.order_id) THEN
        RAISE EXCEPTION 'Нужна отдельная сверка дороги' USING ERRCODE='23514';
      END IF;
      INSERT INTO private.rabota_payroll_baseline_orders(baseline_id,order_id,disputed,travel)
        VALUES(result,trip.order_id,false,trip.amount*100);
      covered:=covered+trip.amount*100;
    END LOOP;
    IF covered>p_settled THEN RAISE EXCEPTION 'Нужна сверка частичных выплат' USING ERRCODE='23514'; END IF;
  END IF;
  SELECT * INTO STRICT staff FROM private.rabota_payment_staff_totals() WHERE id=p_member;
  IF (staff.earned,staff.paid,staff.due) IS DISTINCT FROM
    (coalesce(p_fixed,p_earned),p_paid+p_settled,coalesce(p_fixed,p_earned)-p_paid-p_settled) THEN
    RAISE EXCEPTION 'Не сходится итог сверки' USING ERRCODE='23514';
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION private.rabota_reconcile_opening(uuid,uuid,timestamptz,date,bigint,bigint,bigint,text,date,bigint)
  FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
