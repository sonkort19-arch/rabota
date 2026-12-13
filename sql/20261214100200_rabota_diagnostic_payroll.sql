-- Install after service types and before opening diagnostic booking. No history is posted or revised.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path='';

-- Refuse deployment on a divergent database, including a partial payroll migration.
DO $preflight$
DECLARE changed text;
BEGIN
  SELECT string_agg(b.signature, ', ') INTO changed FROM (VALUES
      ('private.rabota_paid_order_guard()', 'b683a22f4023885c54d919fcbd147a6e', false),
      ('private.rabota_capture_payroll_payment_v3()', 'b5bb1e79080b8039b0b1f2db16e307dc', true),
      ('private.rabota_manager_capture_order()', '5c02aabff6c945244df0415f74241dbf', true),
      ('private.rabota_capture_travel_payroll()', '7892b5f008e7beb14764d680f79baf65', true),
      ('private.rabota_manager_snapshot(uuid)', '80e018be9243e24995700d508f5c4efe', true),
      ('private.rabota_manager_costs()', 'a45be3ba2045d85fa98fc21fc80f2e52', false),
      ('private.rabota_staff_payroll_view(uuid,boolean)', 'c173e7301a048790c84f5a6e8efc72a7', true),
      ('public.rabota_payroll_snapshot_v3()', '94c1184155cd48e71045de24898a909f', true),
      ('public.rabota_payroll_refund_v3(uuid,numeric,text,uuid,boolean)', '9b05de86fe390a4dd5ea5660f96743da', true),
      ('public.rabota_payroll_payout_v3(numeric,text,text,uuid,uuid)', 'dd031a45f78f56626c9370fcf43c8290', true),
      ('public.rabota_record_order_payment(uuid,numeric,text)', '818113d85dcb881b1ff17f9b0fbaee58', true)
    ) AS b(signature,source_md5,definer)
    LEFT JOIN pg_proc p ON p.oid=to_regprocedure(b.signature)
    WHERE md5(p.prosrc) IS DISTINCT FROM b.source_md5
       OR p.proowner IS DISTINCT FROM CURRENT_USER::regrole::oid
       OR p.prosecdef IS DISTINCT FROM b.definer
       OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""'];
  IF changed IS NOT NULL THEN
    RAISE EXCEPTION 'Payroll definitions changed. Review before migration: %', changed;
  END IF;
  IF EXISTS (
    SELECT FROM (VALUES
      ('public.rabota_orders','rabota_manager_capture_order'),
      ('public.rabota_orders','rabota_capture_payroll_payment_v3'),
      ('public.rabota_orders','rabota_order_service_guard'),
      ('public.rabota_orders','rabota_paid_order_guard_trigger'),
      ('private.rabota_payroll_refunds_v3','rabota_manager_capture_refund')
    ) AS expected(relation,trigger_name)
    WHERE NOT EXISTS (SELECT FROM pg_trigger t WHERE t.tgrelid=expected.relation::regclass
      AND t.tgname=expected.trigger_name AND t.tgenabled='O')
  ) THEN
    RAISE EXCEPTION 'Missing or disabled order/payment triggers';
  END IF;
  IF NOT EXISTS (SELECT FROM private.rabota_payroll_policy_v3)
    OR NOT EXISTS (SELECT FROM private.rabota_business_settings_versions WHERE section='diagnostic')
    OR EXISTS (SELECT FROM public.rabota_orders WHERE service_type='diagnostic') THEN
    RAISE EXCEPTION 'Check v3 activation, diagnostic settings and pre-existing diagnostic orders';
  END IF;
END;
$preflight$;

-- A paid trip can have a zero service base. Keep that evidence for refunds,
-- but never create an entry for a visit with no customer payment at all.
ALTER TABLE private.rabota_payroll_earnings_v3
  DROP CONSTRAINT rabota_payroll_earnings_v3_paid_amount_check,
  ADD CONSTRAINT rabota_payroll_earnings_v3_paid_amount_check CHECK (
    paid_amount BETWEEN 0.01 AND 10000000 OR
    (paid_amount=0 AND rule_version ~ '^diagnostic-[1-9][0-9]*$'
      AND earned_amount=0 AND company_share=0 AND helper_id IS NULL)
  );

-- Preserve all existing RPC security, ownership, intent and transition checks.
-- Only change the service-price predicate for a verified trip-only payment.
DO $guard$
DECLARE ddl text := pg_get_functiondef('private.rabota_paid_order_guard()'::regprocedure);
BEGIN
  EXECUTE replace(ddl, 'AND NEW.price > 0 AND NEW.price <= 10000000',
    $patch$AND NEW.price <= 10000000
    AND (NEW.price>0 OR (OLD.service_type='diagnostic' AND NEW.price=0 AND NEW.travel_amount>0))
    AND NEW.service_type=OLD.service_type
    AND NEW.service_revision IS NOT DISTINCT FROM OLD.service_revision
    AND NEW.service_minutes IS NOT DISTINCT FROM OLD.service_minutes$patch$);
END;
$guard$;

CREATE OR REPLACE FUNCTION private.rabota_capture_payroll_payment_v3()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $capture$
DECLARE
  v_policy private.rabota_payroll_policy_v3%rowtype;
  v_earned numeric(14,2);
  v_assignment private.rabota_helper_assignments%rowtype;
  v_helper uuid;
  v_helper_amount numeric(12,2):=0;
BEGIN
  SELECT * INTO v_policy FROM private.rabota_payroll_policy_v3;
  IF NOT FOUND OR NEW.paid IS NOT TRUE OR NEW.status<>'Выполнен'
    OR NEW.payment_amount IS NULL OR NEW.payment_amount<=0
    OR NEW.payment_amount IS DISTINCT FROM NEW.price+NEW.travel_amount THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_assignment FROM private.rabota_helper_assignments WHERE order_id=NEW.id;
  IF FOUND AND v_assignment.helper_id IS NOT NULL THEN
    IF NEW.assigned_user_id IS DISTINCT FROM v_policy.master_user_id OR
       v_assignment.master_id IS DISTINCT FROM NEW.assigned_user_id OR NOT v_assignment.confirmed
       OR v_policy.bonus<1500 THEN
      RAISE EXCEPTION 'Подтвердите участие помощника или снимите назначение до оплаты' USING ERRCODE='23514';
    END IF;
    -- Serialize confirmed accruals and refunds with helper payouts.
    PERFORM pg_advisory_xact_lock(74005206,1);
    v_helper:=v_assignment.helper_id;
    v_helper_amount:=1500;
  END IF;
  IF NEW.service_type='diagnostic' THEN
    IF NEW.assigned_user_id IS NULL OR v_helper IS NOT NULL THEN
      RAISE EXCEPTION 'Проверьте назначение мастера на диагностику' USING ERRCODE='23514';
    END IF;
    SELECT (settings->>'ratePercent')::numeric/100 INTO STRICT v_policy.rate
      FROM private.rabota_business_settings_versions
      WHERE section=NEW.service_type AND revision=NEW.service_revision;
    v_policy.bonus:=0;
    v_policy.rule_version:=NEW.service_type||'-'||NEW.service_revision;
  END IF;
  IF NEW.service_type='diagnostic' OR NEW.assigned_user_id=v_policy.master_user_id THEN
    v_earned:=round(NEW.price*v_policy.rate,2)+v_policy.bonus-v_helper_amount;
    INSERT INTO private.rabota_payroll_earnings_v3(
      order_id,master_user_id,paid_amount,earned_amount,company_share,earned_at,rule_version,helper_id,helper_amount
    ) VALUES(
      NEW.id,NEW.assigned_user_id,NEW.price,v_earned,NEW.price-v_earned-v_helper_amount,
      clock_timestamp(),v_policy.rule_version,v_helper,v_helper_amount
    );
  END IF;
  RETURN NEW;
END;
$capture$;

CREATE OR REPLACE FUNCTION private.rabota_manager_capture_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r private.rabota_manager_rules%ROWTYPE; v_now timestamptz; v_amount numeric; v_base numeric:=NEW.payment_amount;
BEGIN
  IF NEW.created_by IS NULL OR NEW.status<>'Выполнен' OR NEW.paid IS NOT TRUE OR
     NEW.payment_amount IS NULL OR NEW.payment_amount<=0 OR
     NEW.payment_amount IS DISTINCT FROM NEW.price+NEW.travel_amount THEN RETURN NEW; END IF;
  -- Same lock as rule writes, monthly closing, refunds and manager payouts.
  PERFORM pg_advisory_xact_lock(74005205,1);
  v_now:=clock_timestamp();
  SELECT * INTO r FROM private.rabota_manager_rules
    WHERE member_id=NEW.created_by AND effective_at<=v_now ORDER BY revision DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NEW.service_type='diagnostic' THEN
    IF NEW.price=0 THEN RETURN NEW; END IF;
    v_base:=NEW.price;
    SELECT (settings->>'managerFee')::numeric INTO STRICT v_amount
      FROM private.rabota_business_settings_versions
      WHERE section=NEW.service_type AND revision=NEW.service_revision;
  ELSE
    v_amount:=CASE WHEN NEW.payment_amount<r.threshold1 THEN r.fee1 WHEN NEW.payment_amount<r.threshold2 THEN r.fee2 ELSE r.fee3 END;
  END IF;
  INSERT INTO private.rabota_manager_events(order_id,kind,member_id,revision,order_number,gross,amount,occurred_at)
    VALUES(NEW.id,'order',r.member_id,r.revision,NEW.order_number,v_base,v_amount,v_now)
    ON CONFLICT(order_id,kind) DO NOTHING;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION private.rabota_capture_travel_payroll()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $capture$
DECLARE
  previous_amount numeric := 0;
  current_amount numeric;
  payroll_master uuid;
  previous_master uuid;
  current_master uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM private.rabota_payroll_travel_events e WHERE e.order_id=OLD.id) THEN
      RAISE EXCEPTION 'Заказ с начислениями за дорогу нельзя удалить. Отмените его с сохранением истории'
        USING ERRCODE='23514';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND (OLD.status IS DISTINCT FROM 'Отменён' OR OLD.travel_taken IS TRUE) THEN
    previous_amount := OLD.travel_amount;
  END IF;
  current_amount := CASE WHEN NEW.status IS DISTINCT FROM 'Отменён' OR NEW.travel_taken IS TRUE
                         THEN NEW.travel_amount ELSE 0 END;
  IF current_amount=0 AND previous_amount=0 THEN RETURN NULL; END IF;

  SELECT master_user_id INTO payroll_master FROM private.rabota_payroll_policy_v3;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Для начисления дороги сначала настройте зарплату Рауля' USING ERRCODE='23514';
  END IF;
  previous_master:=CASE WHEN OLD.service_type='diagnostic' THEN OLD.assigned_user_id ELSE payroll_master END;
  current_master:=CASE WHEN NEW.service_type='diagnostic' THEN NEW.assigned_user_id ELSE payroll_master END;
  -- When a diagnostic visit is reassigned, cancel the old allowance before
  -- crediting the new master. A price-only change posts just its delta.
  IF previous_amount<>0 AND previous_master IS DISTINCT FROM current_master THEN
    INSERT INTO private.rabota_payroll_travel_events(order_id,order_number,master_user_id,delta)
    VALUES(NEW.id,NEW.order_number,previous_master,-previous_amount);
    previous_amount:=0;
  END IF;
  IF current_amount<>previous_amount THEN
    INSERT INTO private.rabota_payroll_travel_events(order_id,order_number,master_user_id,delta)
    VALUES(NEW.id,NEW.order_number,current_master,current_amount-previous_amount);
  END IF;
  RETURN NULL;
END;
$capture$;

-- Serialize travel adjustments with the existing payroll lock, also for
-- visits whose employee changes through a staff name or service update.
CREATE OR REPLACE TRIGGER rabota_lock_travel_payroll
BEFORE INSERT OR UPDATE OF travel_amount,travel_taken,master,assigned_user_id,service_type ON public.rabota_orders
FOR EACH STATEMENT EXECUTE FUNCTION private.rabota_lock_travel_payroll();
CREATE OR REPLACE TRIGGER rabota_capture_travel_payroll
AFTER INSERT OR UPDATE OF travel_amount,travel_taken,master,assigned_user_id,service_type ON public.rabota_orders
FOR EACH ROW EXECUTE FUNCTION private.rabota_capture_travel_payroll();

-- The singleton remains the washing policy. Other masters have a balance
-- only after their first visit or travel credit in this same ledger.
CREATE FUNCTION private.rabota_additional_payroll_masters()
RETURNS TABLE(master_id uuid) LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT t.master_user_id FROM (
    SELECT master_user_id FROM private.rabota_payroll_earnings_v3
    UNION
    SELECT master_user_id FROM private.rabota_payroll_travel_events
  ) t WHERE t.master_user_id<>(SELECT master_user_id FROM private.rabota_payroll_policy_v3)
$$;
REVOKE ALL ON FUNCTION private.rabota_additional_payroll_masters() FROM PUBLIC,anon,authenticated,service_role;

-- Scope existing salary RPCs by master. Keep the same request IDs, journal,
-- protected historical payouts and owner-only authorization. The canonical
-- row lock serializes all payouts and refunds against travel corrections.
DO $scope$
DECLARE ddl text;
BEGIN
  ddl:=pg_get_functiondef('public.rabota_payroll_payout_v3(numeric,text,text,uuid,uuid)'::regprocedure);
  ddl:=replace(ddl,'IF NOT FOUND OR p_master_user_id IS DISTINCT FROM v_policy.master_user_id THEN',
    $patch$IF NOT FOUND OR (p_master_user_id IS DISTINCT FROM v_policy.master_user_id AND
    NOT EXISTS (SELECT FROM private.rabota_additional_payroll_masters() WHERE master_id=p_master_user_id)) THEN$patch$);
  EXECUTE replace(ddl,'WHERE user_id=p_master_user_id AND active',
    $patch$WHERE user_id=v_policy.master_user_id FOR UPDATE;
  PERFORM 1 FROM public.rabota_members WHERE user_id=p_master_user_id AND active$patch$);

  ddl:=pg_get_functiondef('public.rabota_payroll_refund_v3(uuid,numeric,text,uuid,boolean)'::regprocedure);
  ddl:=replace(ddl,'IF v_earning.master_user_id IS DISTINCT FROM v_policy.master_user_id',
    $patch$IF (v_order.service_type='flush' AND v_earning.master_user_id IS DISTINCT FROM v_policy.master_user_id)$patch$);
  ddl:=replace(ddl,'private.rabota_payroll_totals_v3(v_policy.master_user_id,',
    'private.rabota_payroll_totals_v3(v_earning.master_user_id,');
  EXECUTE replace(ddl,'ELSIF v_order.assigned_user_id IS NOT DISTINCT FROM v_policy.master_user_id THEN',
    $patch$ELSIF v_order.service_type='diagnostic' OR v_order.assigned_user_id IS NOT DISTINCT FROM v_policy.master_user_id THEN$patch$);

  ddl:=pg_get_functiondef('private.rabota_staff_payroll_view(uuid,boolean)'::regprocedure);
  EXECUTE replace(ddl,'IF p_history AND terms IS NULL THEN',
    $patch$IF terms IS NULL AND employee.role='master'
      AND EXISTS(SELECT FROM private.rabota_additional_payroll_masters() WHERE master_id=p_member_id) THEN
    SELECT jsonb_build_object('diagnostic',true,'rate_percent',(settings->>'ratePercent')::numeric,
      'bonus',0,'activated_at',(SELECT activated_at FROM private.rabota_payroll_policy_v3))
    INTO STRICT terms FROM private.rabota_business_settings_versions
    WHERE section='diagnostic' ORDER BY revision DESC LIMIT 1;
  END IF;
  IF p_history AND terms IS NULL THEN$patch$);

  ddl:=pg_get_functiondef('private.rabota_manager_snapshot(uuid)'::regprocedure);
  ddl:=replace(ddl,'gross,amount,occurred_at FROM private.rabota_manager_events',
    $patch$gross,amount,occurred_at,
        (SELECT o.service_type FROM public.rabota_orders o WHERE o.id=event.order_id) AS service_type
      FROM private.rabota_manager_events event$patch$);
  EXECUTE replace(ddl,$old$interval '1 microsecond'
      FROM private.rabota_manager_months$old$,
    $patch$interval '1 microsecond',NULL::text
      FROM private.rabota_manager_months$patch$);
END;
$scope$;

CREATE OR REPLACE FUNCTION private.rabota_manager_costs() RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.occurred_at,x.id),'[]'::jsonb) FROM (
    SELECT e.order_id,o.service_type,e.order_id::text||':'||e.kind AS id,e.amount,e.occurred_at
      FROM private.rabota_manager_events e JOIN public.rabota_orders o ON o.id=e.order_id
    UNION ALL
    SELECT NULL::uuid,NULL::text,member_id::text||':'||month::text,amount,((month+interval '1 month') AT TIME ZONE 'Europe/Moscow')-interval '1 microsecond'
      FROM private.rabota_manager_months WHERE amount>0
  ) x
$$;

-- Reuse the same per-employee projection for the owner and the master.
CREATE FUNCTION private.rabota_payroll_member_v3(p_master uuid,p_activated timestamptz,p_owner boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $member$
    SELECT jsonb_build_object(
      'version',3,'state','active','master_id',p_master,
      'master_name',(SELECT master_name FROM public.rabota_members WHERE user_id=p_master),'activated_at',p_activated,
      'earned',t.earned,'paid',t.paid,'due',greatest(t.earned-t.paid,0),
      'balance',t.earned-t.paid,'overpaid',greatest(t.paid-t.earned,0),
      'travel_earned',travel.earned,'travel_events',travel.events,
      'orders',coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'order_id',e.order_id,'earned_amount',e.earned_amount,'paid_amount',e.paid_amount,
          'company_share',e.company_share,'earned_at',e.earned_at,'rule_version',e.rule_version,'service_type',o.service_type
        ) ORDER BY e.earned_at DESC,e.order_id)
        FROM private.rabota_payroll_earnings_v3 e JOIN public.rabota_orders o ON o.id=e.order_id
        WHERE e.master_user_id=p_master
          AND NOT EXISTS(SELECT 1 FROM private.rabota_payroll_cutover_holds_v3 h
                         WHERE h.order_id=e.order_id AND h.payroll_on_hold)
          AND NOT EXISTS(SELECT 1 FROM private.rabota_payroll_refunds_v3 r WHERE r.order_id=e.order_id)
      ),'[]'::jsonb),
      'payouts',coalesce((
        SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at DESC,p.id)
        FROM private.rabota_payroll_operations_v3(p_master,p_activated) p
      ),'[]'::jsonb),
      'refunds',coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'order_id',r.order_id,'amount',r.amount,'refunded_at',r.refunded_at,
          'earned_reversed',e.earned_amount,'earned_at',e.earned_at
        ) ORDER BY r.refunded_at DESC,r.order_id)
        FROM private.rabota_payroll_refunds_v3 r
        JOIN private.rabota_payroll_earnings_v3 e ON e.order_id=r.order_id
        WHERE e.master_user_id=p_master
      ),'[]'::jsonb),
      'holds',CASE WHEN p_owner THEN coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'order_id',h.order_id,'order_number',o.order_number,
          'payroll_on_hold',h.payroll_on_hold,'cash_on_hold',h.cash_on_hold,
          'reason',h.reason,
          'earned_amount',CASE WHEN h.payroll_on_hold THEN e.earned_amount END,
          'credited_amount',CASE WHEN h.payroll_on_hold THEN coalesce((
            SELECT sum((r.allocations->>(h.order_id::text))::numeric)
            FROM private.rabota_payroll_payout_review_v3 r
            JOIN public.rabota_finance_operations f ON f.id=r.operation_id
            WHERE f.master_user_id=p_master AND f.voided_at IS NULL
              AND f.kind IN ('raul_payout','timur_payout')
          ),0) END,
          'linked_recorded_amount',CASE WHEN h.payroll_on_hold THEN coalesce((
            SELECT sum(f.amount) FROM public.rabota_finance_operations f
            WHERE f.order_id=h.order_id AND f.master_user_id=p_master
              AND f.voided_at IS NULL AND f.kind IN ('raul_payout','timur_payout')
          ),0) END,
          'payment_amount',CASE WHEN h.cash_on_hold THEN e.paid_amount END
        ) ORDER BY e.earned_at DESC,h.order_id)
        FROM private.rabota_payroll_cutover_holds_v3 h
        JOIN private.rabota_payroll_earnings_v3 e ON e.order_id=h.order_id
        JOIN public.rabota_orders o ON o.id=h.order_id
        WHERE e.master_user_id=p_master
      ),'[]'::jsonb) ELSE '[]'::jsonb END
    )
    FROM private.rabota_payroll_totals_v3(p_master,p_activated) t
    CROSS JOIN LATERAL (
      SELECT coalesce(sum(e.delta),0) AS earned,coalesce(jsonb_agg(jsonb_build_object(
        'id',e.id,'order_id',e.order_id,'order_number',e.order_number,'delta',e.delta,'occurred_at',e.occurred_at
      ) ORDER BY e.occurred_at DESC,e.id),'[]'::jsonb) AS events
      FROM private.rabota_payroll_travel_events e WHERE e.master_user_id=p_master
    ) travel
$member$;
REVOKE ALL ON FUNCTION private.rabota_payroll_member_v3(uuid,timestamptz,boolean)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.rabota_payroll_snapshot_v3()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $snapshot$
DECLARE
  v_actor uuid:=auth.uid();
  v_role text:=(SELECT private.rabota_my_role());
  v_policy private.rabota_payroll_policy_v3%rowtype;
  v_accounting jsonb:=jsonb_build_object('accounting_version',1);
BEGIN
  IF v_actor IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'Нет доступа к расчётам' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_policy FROM private.rabota_payroll_policy_v3;
  IF NOT FOUND THEN RETURN jsonb_build_object('version',3,'state','inactive'); END IF;
  IF v_role IN ('owner','master') THEN
    v_accounting:=v_accounting || jsonb_build_object('accounting_receipts',coalesce((
      SELECT jsonb_agg(to_jsonb(r) || jsonb_build_object('travel_amount',o.travel_amount,'service_type',o.service_type)
                       ORDER BY r.occurred_at DESC NULLS LAST,r.order_id)
      FROM private.rabota_accounting_receipts_v1(CASE WHEN v_role='owner' THEN NULL::uuid ELSE v_actor END) r
      JOIN public.rabota_orders o ON o.id=r.order_id
    ),'[]'::jsonb),'accounting_refunds',coalesce((
      SELECT jsonb_agg(jsonb_build_object('order_id',r.order_id,'amount',r.amount,'refunded_at',r.refunded_at,
                                          'travel_amount',o.travel_amount,'service_type',o.service_type)
                       ORDER BY r.refunded_at DESC,r.order_id)
      FROM private.rabota_payroll_refunds_v3 r
      JOIN public.rabota_orders o ON o.id=r.order_id
      WHERE v_role='owner' OR o.assigned_user_id=v_actor
    ),'[]'::jsonb));
  END IF;
  IF v_role='owner' THEN
    v_accounting:=v_accounting || jsonb_build_object('manager_payroll_costs',private.rabota_manager_costs());
    v_accounting:=v_accounting || jsonb_build_object('accounting_payouts',coalesce((
      SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at DESC,p.id)
      FROM private.rabota_accounting_payouts_v1(v_policy.activated_at) p
    ),'[]'::jsonb));
    v_accounting:=v_accounting || jsonb_build_object('additional_masters',coalesce((
      SELECT jsonb_agg(private.rabota_payroll_member_v3(m.master_id,v_policy.activated_at,true) ORDER BY m.master_id)
      FROM private.rabota_additional_payroll_masters() m
    ),'[]'::jsonb));
  ELSIF v_role='master' AND (v_actor=v_policy.master_user_id OR EXISTS(
      SELECT FROM private.rabota_additional_payroll_masters() WHERE master_id=v_actor)) THEN
    v_policy.master_user_id:=v_actor;
  ELSE
    RETURN jsonb_build_object('version',3,'state','not_applicable','activated_at',v_policy.activated_at)
      || v_accounting;
  END IF;
  RETURN private.rabota_payroll_member_v3(v_policy.master_user_id,v_policy.activated_at,v_role='owner') || v_accounting;
END;
$snapshot$;

-- A service edit can keep the grand total identical. The existing RPC locks
-- the order and enforces the actor, receiver, amount and state. Verify the
-- confirmed split while still holding that lock, rolling back all postings
-- on a mismatch. Older clients keep the original three-argument signature.
CREATE FUNCTION public.rabota_record_order_payment(
  p_order_id uuid, p_amount numeric, p_method text, p_service_type text, p_price numeric
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE receipt jsonb;
BEGIN
  receipt := public.rabota_record_order_payment(p_order_id,p_amount,p_method);
  IF NOT EXISTS (
    SELECT FROM public.rabota_orders
    WHERE id=p_order_id AND service_type=p_service_type AND price=p_price
      AND travel_amount=p_amount-p_price
  ) THEN
    RAISE EXCEPTION 'Услуга или стоимость дороги изменилась. Откройте заказ заново'
      USING ERRCODE='23514';
  END IF;
  RETURN receipt;
END
$$;
REVOKE ALL ON FUNCTION public.rabota_record_order_payment(uuid,numeric,text,text,numeric)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rabota_record_order_payment(uuid,numeric,text,text,numeric) TO authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;
