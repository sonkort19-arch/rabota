-- After personal access + wallet, before the one-time reconciliation.
-- Accounting receipts, payroll v3 and full refunds stay authoritative. This
-- immutable extension stores the split, original terms and subsequent changes.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path='';

CREATE TABLE private.rabota_order_money_events (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id uuid NOT NULL UNIQUE,
  order_id uuid NOT NULL REFERENCES public.rabota_orders(id),
  action text NOT NULL CHECK(action IN ('pay','correct','refund')),
  actor uuid NOT NULL,
  at_time timestamptz NOT NULL DEFAULT clock_timestamp(),
  prior_version timestamptz NOT NULL,
  params jsonb NOT NULL,
  prior jsonb NOT NULL,
  facts jsonb NOT NULL,
  wallet boolean NOT NULL,
  delta bigint NOT NULL,
  result jsonb NOT NULL,
  CHECK ((facts->>'total')::bigint BETWEEN 1 AND 1000000000
    AND (facts->>'cash')::bigint >= 0 AND (facts->>'card')::bigint >= 0
    AND (facts->>'cash')::bigint+(facts->>'card')::bigint=(facts->>'total')::bigint),
  CHECK (wallet OR delta=0)
);
CREATE UNIQUE INDEX rabota_order_money_one_payment ON private.rabota_order_money_events(order_id,action)
  WHERE action IN ('pay','refund');
CREATE INDEX rabota_order_money_latest ON private.rabota_order_money_events(order_id,seq DESC);
ALTER TABLE private.rabota_order_money_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_order_money_events FROM PUBLIC,anon,authenticated,service_role;

CREATE VIEW private.rabota_order_money_current WITH (security_invoker=true) AS
 SELECT DISTINCT ON(order_id) * FROM private.rabota_order_money_events ORDER BY order_id,seq DESC;

-- The original earning and its timestamp never change. The latest approved
-- price is reflected in the same payroll reads and payout limit as before.
CREATE VIEW private.rabota_order_earnings WITH (security_invoker=true) AS
 SELECT e.order_id,e.master_user_id,e.earned_at,e.rule_version,
   coalesce((x.facts->>'service')::numeric/100,e.paid_amount) paid_amount,
   coalesce((x.facts->>'master')::numeric/100,e.earned_amount) earned_amount,
   coalesce(((x.facts->>'service')::numeric-(x.facts->>'master')::numeric)/100-e.helper_amount,
     e.company_share) company_share
 FROM private.rabota_payroll_earnings_v3 e
 LEFT JOIN private.rabota_order_money_current x ON x.order_id=e.order_id AND x.wallet;

-- Correction deltas are attributed to the month of the correction, not the
-- original month. A previously closed guaranteed minimum is never rewritten.
CREATE VIEW private.rabota_manager_postings WITH (security_invoker=true) AS
 SELECT * FROM private.rabota_manager_events
 UNION ALL
 SELECT x.order_id,'correction-'||x.seq,o.created_by,(x.facts->>'manager_revision')::integer,
   o.order_number,greatest((x.facts->>'service')::numeric,(x.prior->>'service')::numeric)/100,
   ((x.facts->>'manager')::numeric-(x.prior->>'manager')::numeric)/100,x.at_time
 FROM private.rabota_order_money_events x JOIN public.rabota_orders o ON o.id=x.order_id
 WHERE x.action='correct' AND (x.facts->>'manager')::numeric<>(x.prior->>'manager')::numeric;
REVOKE ALL ON private.rabota_order_money_current,private.rabota_order_earnings,private.rabota_manager_postings
 FROM PUBLIC,anon,authenticated,service_role;

-- Master-held earnings and travel already paid directly by the customer
-- are not another cash withdrawal from the company. Use the same totals
-- function for the payout lock, the payroll card and the staff view.
CREATE FUNCTION private.rabota_order_held(p_master uuid)
RETURNS numeric LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT coalesce(sum((m.facts->>'held')::numeric),0)/100
 FROM private.rabota_order_money_current m JOIN public.rabota_orders o ON o.id=m.order_id
 WHERE m.wallet AND o.assigned_user_id=p_master
$$;

CREATE FUNCTION private.rabota_payroll_reallocated(p_master uuid)
RETURNS numeric LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT coalesce(sum((m.facts->>'payroll_reallocated')::numeric),0)/100
 FROM private.rabota_order_money_current m JOIN public.rabota_orders o ON o.id=m.order_id
 WHERE m.wallet AND o.assigned_user_id=p_master
$$;

-- The monthly payroll view uses posting dates, including correction and
-- reversal dates, while each receipt retains its original customer timestamp.
CREATE FUNCTION private.rabota_order_payroll_events(p_master uuid,p_field text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.request_id,'order_id',x.order_id,'master_id',p_master,
   'amount',v.delta/100.0,'occurred_at',x.at_time) ORDER BY x.at_time,x.seq),'[]')
 FROM private.rabota_order_money_events x JOIN public.rabota_orders o ON o.id=x.order_id
 CROSS JOIN LATERAL (
   SELECT coalesce((x.facts->>p_field)::bigint,0)-CASE WHEN x.action='pay' THEN 0
     ELSE coalesce((x.prior->>p_field)::bigint,0) END AS delta
 ) v
 WHERE v.delta<>0 AND x.wallet AND o.assigned_user_id=p_master
   AND p_field IN ('held','payroll_reallocated')
$$;

DO $projections$
DECLARE sig regprocedure; ddl text;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'private.rabota_payroll_totals_v3(uuid,timestamptz)'::regprocedure,
    'private.rabota_payroll_member_v3(uuid,timestamptz,boolean)'::regprocedure
  ] LOOP
    ddl:=pg_get_functiondef(sig);
    IF position('private.rabota_payroll_earnings_v3 e' IN ddl)=0 THEN
      RAISE EXCEPTION 'Проверьте исходную функцию %',sig;
    END IF;
    ddl:=replace(ddl,'private.rabota_payroll_earnings_v3 e','private.rabota_order_earnings e');
    IF sig='private.rabota_payroll_totals_v3(uuid,timestamptz)'::regprocedure THEN
      IF position('(SELECT coalesce(sum(p.amount),0)' IN ddl)=0 THEN RAISE EXCEPTION 'Изменился расчёт выплат'; END IF;
      ddl:=replace(ddl,'(SELECT coalesce(sum(p.amount),0)',
        'private.rabota_order_held(p_master_user_id) - private.rabota_payroll_reallocated(p_master_user_id) + (SELECT coalesce(sum(p.amount),0)');
    ELSE
      ddl:=replace(ddl,$a$'paid',t.paid,$a$,$a$'paid',t.paid,'held',private.rabota_order_held(p_master),'payroll_reallocated',private.rabota_payroll_reallocated(p_master),
        'held_events',private.rabota_order_payroll_events(p_master,'held'),
        'payroll_reallocations',private.rabota_order_payroll_events(p_master,'payroll_reallocated'),$a$);
    END IF;
    EXECUTE ddl;
  END LOOP;
  FOREACH sig IN ARRAY ARRAY[
    'private.rabota_manager_month_earned(uuid,date)'::regprocedure,
    'private.rabota_manager_totals(uuid)'::regprocedure,
    'private.rabota_manager_costs()'::regprocedure,
    'private.rabota_manager_snapshot(uuid)'::regprocedure
  ] LOOP
    ddl:=pg_get_functiondef(sig);
    IF position('private.rabota_manager_events' IN ddl)=0 THEN
      RAISE EXCEPTION 'Проверьте исходную функцию %',sig;
    END IF;
    ddl:=replace(ddl,'private.rabota_manager_events','private.rabota_manager_postings');
    -- Older clients accept positive order and negative refund entries.
    ddl:=replace(ddl,'order_number,kind,gross,amount,occurred_at,',
      $a$order_number,CASE WHEN amount<0 THEN 'refund' ELSE 'order' END AS kind,gross,amount,occurred_at,$a$);
    EXECUTE ddl;
  END LOOP;
  -- Keep the actual author, eligibility, monthly terms and rule revision.
  -- Only the wallet master's flush commission now excludes travel.
  ddl:=pg_get_functiondef('private.rabota_manager_capture_order()'::regprocedure);
  IF position('NEW.payment_amount<r.threshold1' IN ddl)=0 THEN RAISE EXCEPTION 'Изменился расчёт комиссии'; END IF;
  ddl:=replace(ddl,'v_amount:=CASE WHEN NEW.payment_amount<r.threshold1',
    'IF NEW.assigned_user_id=private.rabota_wallet_master() THEN v_base:=NEW.price; END IF;
    v_amount:=CASE WHEN v_base<r.threshold1');
  EXECUTE replace(ddl,'NEW.payment_amount<r.threshold2','v_base<r.threshold2');
END $projections$;

CREATE OR REPLACE FUNCTION private.rabota_manager_capture_refund() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE event private.rabota_order_money_events%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(74005205,1);
  SELECT * INTO event FROM private.rabota_order_money_events
    WHERE order_id=NEW.order_id AND action='refund' AND request_id=NEW.request_id;
  IF FOUND THEN
    IF (event.facts->>'manager_cancelled')::bigint>0 THEN
      INSERT INTO private.rabota_manager_events(order_id,kind,member_id,revision,order_number,gross,amount)
      SELECT NEW.order_id,'refund',o.created_by,(event.facts->>'manager_revision')::integer,
        o.order_number,o.price,-(event.facts->>'manager_cancelled')::numeric/100
      FROM public.rabota_orders o WHERE o.id=NEW.order_id;
    END IF;
  ELSE
    INSERT INTO private.rabota_manager_events(order_id,kind,member_id,revision,order_number,gross,amount)
    SELECT order_id,'refund',member_id,revision,order_number,gross,-amount
      FROM private.rabota_manager_events WHERE order_id=NEW.order_id AND kind='order'
      ON CONFLICT(order_id,kind) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;

-- Minimal permitted fields for a new receipt / correction. All other fields
-- including assignment, author, booked date and client identity stay fixed.
-- Caller identity is never inferred from an intent or a JWT metadata field.
DO $guard$
DECLARE ddl text:=pg_get_functiondef('private.rabota_paid_order_guard()'::regprocedure);
BEGIN
  IF position('v_payment_allowed :=' IN ddl)=0 OR position('current_user=v_refund_owner' IN ddl)=0 THEN
    RAISE EXCEPTION 'Изменился триггер защиты оплаты';
  END IF;
  ddl:=replace(ddl,'v_payment_allowed :=',$patch$
  IF current_user=v_payment_owner AND v_actor IS NOT NULL AND
    v_intent IN ('payment:'||OLD.id::text,'correct:'||OLD.id::text)
    AND NEW.status='Выполнен' AND NEW.completed_at IS NOT NULL
    AND NEW.paid AND NEW.payment_method IN ('cash','card','mixed')
    AND NEW.payment_received_by IN ('company','master')
    AND NEW.payment_amount=NEW.price+NEW.travel_amount
    AND NEW.payment_amount BETWEEN 0.01 AND 10000000
    AND (NEW.price>0 OR (NEW.service_type='diagnostic' AND NEW.price=0))
    AND NEW.paid_at IS NOT NULL AND NEW.paid_by IS NOT NULL
    AND (to_jsonb(NEW)-ARRAY['status','price','radiators','floor_loops','travel_amount','paid',
      'payment_method','payment_amount','payment_received_by','paid_at','paid_by','completed_at','updated_at'])
      = (to_jsonb(OLD)-ARRAY['status','price','radiators','floor_loops','travel_amount','paid',
      'payment_method','payment_amount','payment_received_by','paid_at','paid_by','completed_at','updated_at']) THEN
    IF v_intent='payment:'||OLD.id::text AND NOT OLD.paid AND OLD.status<>'Отменён'
      AND OLD.payment_method IS NULL AND OLD.payment_amount IS NULL AND OLD.payment_received_by IS NULL
      AND OLD.paid_at IS NULL AND OLD.paid_by IS NULL AND NEW.paid_by=v_actor
      AND NEW.travel_amount=OLD.travel_amount AND private.rabota_order_allowed('orders.pay',OLD.id) THEN
      RETURN NEW;
    ELSIF v_intent='correct:'||OLD.id::text AND OLD.paid AND OLD.status='Выполнен'
      AND ROW(NEW.payment_received_by,NEW.paid_at,NEW.paid_by,NEW.completed_at) IS NOT DISTINCT FROM
          ROW(OLD.payment_received_by,OLD.paid_at,OLD.paid_by,OLD.completed_at)
      AND OLD.assigned_user_id=private.rabota_wallet_master()
      AND OLD.paid_at >= '2026-12-20 00:00:00+03'::timestamptz THEN
      RETURN NEW;
    END IF;
  END IF;
  v_payment_allowed :=$patch$);
  EXECUTE replace(ddl,$old$current_user=v_refund_owner AND v_actor IS NOT NULL AND v_role='owner'$old$,
    $new$current_user=v_refund_owner AND v_actor IS NOT NULL AND private.rabota_order_allowed('refunds.create',OLD.id)$new$);
END $guard$;

ALTER TABLE public.rabota_orders DROP CONSTRAINT rabota_payment_method_check,
  ADD CONSTRAINT rabota_payment_method_check CHECK(payment_method IS NULL OR payment_method IN ('cash','card','mixed'));

CREATE FUNCTION private.rabota_money_units(p_data jsonb,p_key text)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE n numeric;
BEGIN
  IF jsonb_typeof(p_data->p_key) IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'Проверьте реквизиты оплаты (%)',p_key USING ERRCODE='23514';
  END IF;
  n:=(p_data->>p_key)::numeric;
  IF n<>trunc(n) OR n NOT BETWEEN 0 AND 1000000000 THEN
    RAISE EXCEPTION 'Укажите сумму с точностью до копейки' USING ERRCODE='23514';
  END IF;
  RETURN n::bigint;
END $$;

CREATE FUNCTION private.rabota_refund_allowed(o public.rabota_orders)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT coalesce(private.rabota_order_allowed('orders.full',o.id) AND private.rabota_order_allowed('refunds.create',o.id)
   AND o.payment_method IN ('cash','card','mixed')
   AND (o.payment_method='card' OR private.rabota_finance_allowed('refunds.create',o.assigned_user_id,'cash'))
   AND (o.payment_method='cash' OR private.rabota_finance_allowed('refunds.create',o.assigned_user_id,'card')),false)
$$;

CREATE FUNCTION private.rabota_order_money_info_v1(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  o public.rabota_orders%ROWTYPE;
  m private.rabota_order_money_events%ROWTYPE;
  is_wallet boolean;
  can_pay boolean;
  can_correct boolean:=false;
  can_refund boolean:=false;
  status text;
  actor uuid:=auth.uid();
  is_assigned boolean;
  recipient text;
BEGIN
  IF actor IS NULL OR private.rabota_order_allowed('orders.full',p_order_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Нет доступа к заказу' USING ERRCODE='42501';
  END IF;
  SELECT * INTO STRICT o FROM public.rabota_orders WHERE id=p_order_id;
  SELECT * INTO m FROM private.rabota_order_money_current WHERE order_id=o.id;
  is_assigned:=coalesce(actor=o.assigned_user_id,false);
  is_wallet:=coalesce(o.assigned_user_id=private.rabota_wallet_master(),false);
  recipient:=coalesce(m.facts->>'receiver',o.payment_received_by,
    CASE WHEN is_wallet OR (private.rabota_my_role()='master' AND is_assigned)
      THEN 'master' ELSE 'company' END);
  can_pay:=NOT o.paid AND o.status<>'Отменён' AND o.price IS NOT NULL AND
    (o.price+o.travel_amount>0 OR o.service_type='flush') AND
    (private.rabota_my_role() IS DISTINCT FROM 'master' OR o.status IN ('В работе','Выполнен'))
    AND (o.status='Выполнен' OR private.rabota_order_allowed('orders.complete',o.id) IS TRUE)
    AND private.rabota_order_allowed('orders.pay',o.id) IS TRUE;
  IF o.paid AND o.status='Выполнен' THEN
    can_refund:=private.rabota_refund_allowed(o);
    IF is_wallet AND o.paid_at>='2026-12-20 00:00:00+03'::timestamptz THEN
      can_refund:=can_refund AND m.wallet IS TRUE
        AND private.rabota_order_allowed('wallet.refund',o.id) IS TRUE
        AND private.rabota_order_allowed('wallet.refund_decide',o.id) IS TRUE;
      IF m.wallet IS TRUE THEN
        status:=private.rabota_wallet_order_status(o.id);
        can_correct:=CASE
          WHEN status='open' THEN private.rabota_order_allowed('wallet.correct',o.id) IS TRUE
          WHEN status='confirmed' AND NOT is_assigned THEN
            private.rabota_order_allowed('wallet.correct_closed',o.id) IS TRUE
          ELSE false END;
      END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object('version',o.updated_at,'wallet',is_wallet AND (NOT o.paid OR m.wallet IS TRUE),
    'can_pay',can_pay,'can_correct',can_correct,'can_refund',can_refund,
    'can_choose',can_pay AND is_wallet AND private.rabota_order_allowed('orders.recipient',o.id) IS TRUE,
    'can_edit',can_correct OR (can_pay AND is_wallet AND (is_assigned OR private.rabota_order_allowed('orders.edit',o.id) IS TRUE)),
    'service',o.price*100,'travel',o.travel_amount*100,'radiators',o.radiators,'loops',o.floor_loops,
    'total',(o.price+o.travel_amount)*100,'receiver',recipient,
    'cash',coalesce((m.facts->>'cash')::bigint,CASE WHEN o.payment_method='cash' THEN o.payment_amount*100 ELSE 0 END),
    'card',coalesce((m.facts->>'card')::bigint,CASE WHEN o.payment_method='card' THEN o.payment_amount*100 ELSE 0 END),
    'discount',coalesce((m.facts->>'discount')::bigint,0),
    'discount_reason',CASE WHEN can_correct THEN m.facts->>'discount_reason' END,
    'comment',CASE WHEN can_correct THEN m.facts->>'comment' END);
END $$;

-- A trip may have been paid out at booking. Record only the relation to the
-- existing payout. This table never posts a new wage or a cash movement.
-- An aggregate payout pays every outstanding trip when the balance closes.
-- A partial payout has a unique attribution only if this trip was the whole
-- remaining salary debt. Otherwise leave it unresolved for reconciliation.
CREATE TABLE private.rabota_trip_payout_links (
  operation_id uuid NOT NULL REFERENCES public.rabota_finance_operations(id),
  order_id uuid NOT NULL REFERENCES public.rabota_orders(id),
  credited bigint CHECK(credited>=0),
  PRIMARY KEY(operation_id,order_id)
);
ALTER TABLE private.rabota_trip_payout_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_trip_payout_links FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX rabota_trip_links_order ON private.rabota_trip_payout_links(order_id);

CREATE FUNCTION private.rabota_mark_prepaid_trips() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE balance bigint;
BEGIN
  IF NEW.master_user_id IS DISTINCT FROM private.rabota_wallet_master() THEN RETURN NEW; END IF;
  SELECT (t.earned-t.paid)*100 INTO STRICT balance FROM private.rabota_payroll_totals_v3(
    NEW.master_user_id,(SELECT activated_at FROM private.rabota_payroll_policy_v3)) t;
  INSERT INTO private.rabota_trip_payout_links(operation_id,order_id,credited)
  SELECT NEW.id,o.id,CASE
      WHEN balance=0 THEN (o.travel_amount*100)::bigint
      WHEN balance+NEW.amount*100=o.travel_amount*100-coalesce(last_trip.credited,0)
        AND (last_trip.operation_id IS NULL OR last_trip.credited IS NOT NULL)
        THEN coalesce(last_trip.credited,0)+(NEW.amount*100)::bigint
      ELSE NULL END
    FROM public.rabota_orders o
    LEFT JOIN LATERAL (
      SELECT x.operation_id,x.credited FROM private.rabota_trip_payout_links x
      JOIN public.rabota_finance_operations f ON f.id=x.operation_id AND f.voided_at IS NULL
      WHERE x.order_id=o.id ORDER BY f.created_at DESC,f.id DESC LIMIT 1
    ) last_trip ON true
    WHERE NOT o.paid AND o.status<>'Отменён' AND o.assigned_user_id=NEW.master_user_id AND o.travel_amount>0
      AND coalesce(last_trip.credited,0)<o.travel_amount*100;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_mark_prepaid_trips AFTER INSERT ON public.rabota_finance_operations
 FOR EACH ROW WHEN(NEW.kind='raul_payout') EXECUTE FUNCTION private.rabota_mark_prepaid_trips();
REVOKE ALL ON FUNCTION private.rabota_mark_prepaid_trips() FROM PUBLIC,anon,authenticated,service_role;

-- Snapshot current earnings once, after the existing payment and payroll
-- triggers have succeeded. Works for a verified migration row as well.
CREATE FUNCTION private.rabota_order_pay_facts(o public.rabota_orders, terms jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  e private.rabota_payroll_earnings_v3%ROWTYPE;
  policy private.rabota_payroll_policy_v3%ROWTYPE;
  fee numeric;
  rev integer;
  rate numeric;
  bonus numeric;
  held bigint;
  advance bigint:=0;
BEGIN
  SELECT * INTO STRICT policy FROM private.rabota_payroll_policy_v3;
  SELECT * INTO e FROM private.rabota_payroll_earnings_v3 WHERE order_id=o.id;
  IF e.order_id IS NULL OR e.master_user_id IS DISTINCT FROM o.assigned_user_id
    OR policy.master_user_id IS DISTINCT FROM o.assigned_user_id OR e.paid_amount IS DISTINCT FROM o.price
    OR coalesce((SELECT sum(delta) FROM private.rabota_payroll_travel_events
       WHERE master_user_id=o.assigned_user_id AND order_id=o.id),0)<>o.travel_amount
    OR EXISTS(SELECT FROM private.rabota_payroll_cutover_holds_v3 WHERE order_id=o.id) THEN
    RAISE EXCEPTION 'Начисление или дорога по заказу требуют сверки' USING ERRCODE='23514';
  END IF;
  IF o.service_type='diagnostic' THEN
    SELECT (settings->>'ratePercent')::numeric/100 INTO STRICT rate
     FROM private.rabota_business_settings_versions WHERE section='diagnostic' AND revision=o.service_revision;
    bonus:=0;
  ELSE
    IF e.rule_version<>policy.rule_version THEN
      RAISE EXCEPTION 'Уточните версию условий начисления' USING ERRCODE='23514';
    END IF;
    rate:=policy.rate;
    bonus:=policy.bonus;
  END IF;
  IF e.earned_amount IS DISTINCT FROM round(o.price*rate,2)+bonus-e.helper_amount THEN
    RAISE EXCEPTION 'Расхождение версии начисления с подтверждённой суммой' USING ERRCODE='23514';
  END IF;
  SELECT amount,revision INTO fee,rev FROM private.rabota_manager_events
   WHERE order_id=o.id AND kind='order';
  IF rev IS NULL AND o.price=0 THEN
    SELECT revision INTO rev FROM private.rabota_manager_rules
     WHERE member_id=o.created_by AND effective_at<=o.paid_at ORDER BY revision DESC LIMIT 1;
  END IF;
  IF o.travel_amount>0 THEN
    SELECT x.credited INTO advance FROM private.rabota_trip_payout_links x
      JOIN public.rabota_finance_operations f ON f.id=x.operation_id AND f.voided_at IS NULL
      WHERE x.order_id=o.id ORDER BY f.created_at DESC,f.id DESC LIMIT 1;
    IF NOT FOUND AND NOT EXISTS (
      SELECT FROM public.rabota_finance_operations f WHERE f.kind='raul_payout'
        AND f.master_user_id=o.assigned_user_id AND f.voided_at IS NULL
        AND f.created_at>=(SELECT min(occurred_at) FROM private.rabota_payroll_travel_events WHERE order_id=o.id)
    ) THEN advance:=0; END IF;
    IF advance IS NULL THEN
      RAISE EXCEPTION 'Предыдущая выплата за дорогу требует сверки' USING ERRCODE='23514';
    END IF;
  END IF;
  held:=CASE WHEN o.payment_received_by='master' THEN
    e.earned_amount*100+greatest(0,o.travel_amount*100-advance) ELSE 0 END;
  RETURN terms||jsonb_build_object('order_number',o.order_number,'service_type',o.service_type,
    'prepaid_travel',advance,'payroll_reallocated',CASE WHEN o.payment_received_by='master'
      THEN greatest(0,advance-(o.travel_amount*100)::bigint) ELSE 0 END,
    'master',(e.earned_amount*100)::bigint,'helper',(e.helper_amount*100)::bigint,'held',held,
    'manager',(coalesce(fee,0)*100)::bigint,'manager_revision',rev,'rule_version',e.rule_version,
    'rate',rate,'bonus',(bonus*100)::bigint,'company_share',(e.company_share*100)::bigint,
    'profit_delta',((e.company_share-coalesce(fee,0))*100)::bigint,
    'receiver',o.payment_received_by,'paid_by',o.paid_by);
END $$;

CREATE FUNCTION private.rabota_correct_order_facts(o public.rabota_orders, prior jsonb, terms jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r private.rabota_manager_rules%ROWTYPE;
  s bigint:=(terms->>'service')::bigint;
  earned bigint;
  fee bigint:=0;
  old_profit bigint;
  new_profit bigint;
BEGIN
  earned:=round(s*(prior->>'rate')::numeric)+(prior->>'bonus')::bigint-(prior->>'helper')::bigint;
  IF prior->>'manager_revision' IS NOT NULL AND s>0 THEN
    SELECT * INTO STRICT r FROM private.rabota_manager_rules
      WHERE member_id=o.created_by AND revision=(prior->>'manager_revision')::int;
    IF o.service_type='diagnostic' THEN
      SELECT (settings->>'managerFee')::numeric*100 INTO STRICT fee
      FROM private.rabota_business_settings_versions WHERE section='diagnostic' AND revision=o.service_revision;
    ELSE
      fee:=100*CASE WHEN s<100*r.threshold1 THEN r.fee1 WHEN s<100*r.threshold2 THEN r.fee2 ELSE r.fee3 END;
    END IF;
  END IF;
  old_profit:=(prior->>'service')::bigint-(prior->>'master')::bigint-(prior->>'manager')::bigint;
  new_profit:=s-earned-fee;
  RETURN prior||terms||jsonb_build_object('master',earned,'manager',fee,
    'held',CASE WHEN prior->>'receiver'='master' THEN
      earned+greatest(0,(terms->>'travel')::bigint-(prior->>'prepaid_travel')::bigint) ELSE 0 END,
    'payroll_reallocated',CASE WHEN prior->>'receiver'='master'
      THEN greatest(0,(prior->>'prepaid_travel')::bigint-(terms->>'travel')::bigint) ELSE 0 END,
    'company_share',s-earned-(prior->>'helper')::bigint,'profit_delta',new_profit-old_profit);
END $$;

CREATE FUNCTION private.rabota_order_money_post(
  p_order uuid,p_id uuid,p_actor uuid,p_action text,p_version timestamptz,p_params jsonb,
  p_before jsonb,p_facts jsonb,p_wallet boolean,p_at timestamptz
) RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  change bigint:=0;
  receipt jsonb;
  kind text;
  body jsonb;
BEGIN
  kind:=CASE p_action WHEN 'pay' THEN 'payment' WHEN 'correct' THEN 'correction' ELSE 'refund' END;
  IF p_wallet THEN
    IF p_action='refund' THEN
      change:=(p_facts->>'refund_master')::bigint-(p_facts->>'unpaid_reversal')::bigint
        - CASE WHEN p_facts->>'payer'='master' THEN (p_facts->>'total')::bigint ELSE 0 END;
    ELSIF p_facts->>'receiver'='master' THEN
      change:=(p_facts->>'total')::bigint-(p_facts->>'held')::bigint
        +(p_facts->>'payroll_reallocated')::bigint;
      IF p_action='correct' THEN
        change:=change-((p_before->>'total')::bigint-(p_before->>'held')::bigint
          +(p_before->>'payroll_reallocated')::bigint);
      END IF;
    END IF;
  END IF;
  receipt:=jsonb_build_object('ok',true,'order_id',p_order,'amount',(p_facts->>'total')::numeric/100,
    'method',p_facts->>'method','receiver',p_facts->>'receiver','replayed',false);
  INSERT INTO private.rabota_order_money_events(request_id,order_id,action,actor,at_time,
    prior_version,params,prior,facts,wallet,delta,result)
  VALUES(p_id,p_order,p_action,p_actor,p_at,p_version,p_params,p_before,p_facts,p_wallet,change,receipt);
  IF p_wallet THEN
    -- Do not carry private salary terms, staff IDs or the raw user request
    -- into snapshots shared through the wallet's narrower projections.
    body:=p_facts-ARRAY['rate','bonus','manager_revision','paid_by'];
    PERFORM private.rabota_wallet_append(kind,p_id,p_order,change,body||jsonb_build_object(
      'before',p_before-ARRAY['rate','bonus','manager_revision','paid_by'],'after',body),p_at,p_actor);
  END IF;
  RETURN receipt;
END $$;

-- Reject fractional cents and stale split/tariff totals on the server. An
-- unchanged quantity always uses the booked price, even after a tariff edit.
CREATE FUNCTION private.rabota_order_money_terms(o public.rabota_orders,p_data jsonb,info jsonb,correcting boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  s bigint:=private.rabota_money_units(p_data,'service');
  road bigint:=private.rabota_money_units(p_data,'travel');
  total bigint:=private.rabota_money_units(p_data,'total');
  discount bigint:=private.rabota_money_units(p_data,'discount');
  cash bigint:=private.rabota_money_units(p_data,'cash');
  card bigint:=private.rabota_money_units(p_data,'card');
  r integer:=CASE WHEN p_data->>'radiators' IS NOT NULL THEN private.rabota_money_units(p_data,'radiators')::integer END;
  l integer:=CASE WHEN p_data->>'loops' IS NOT NULL THEN private.rabota_money_units(p_data,'loops')::integer END;
  changed boolean:=coalesce(r,0)<>coalesce(o.radiators,0) OR coalesce(l,0)<>coalesce(o.floor_loops,0);
  quote numeric;
  pricing jsonb;
  rev integer;
  methods jsonb;
  recipient text:=p_data->>'receiver';
  why text:=p_data->>'discount_reason';
  note text:=btrim(coalesce(p_data->>'comment',''));
BEGIN
  IF total=0 OR total<>s+road OR total<>cash+card OR s+discount>1000000000
    OR (s=0 AND o.service_type<>'diagnostic') OR (NOT correcting AND road IS DISTINCT FROM o.travel_amount*100) THEN
    RAISE EXCEPTION 'Проверьте полную сумму, дорогу и разбивку оплаты' USING ERRCODE='23514';
  END IF;
  IF recipient IS NULL OR recipient NOT IN ('company','master') OR
    (recipient<>info->>'receiver' AND (info->>'can_choose')::boolean IS NOT TRUE) THEN
    RAISE EXCEPTION 'Нет права менять получателя' USING ERRCODE='42501';
  END IF;
  SELECT settings->'methods' INTO STRICT methods FROM private.rabota_business_settings_versions
   WHERE section='payments' ORDER BY revision DESC LIMIT 1;
  IF (cash>0 AND NOT methods?'cash') OR (card>0 AND NOT methods?'card') THEN
    RAISE EXCEPTION 'Способ оплаты изменился. Откройте форму оплаты заново' USING ERRCODE='23514';
  END IF;
  IF discount>0 AND (why IS NULL OR why NOT IN ('regular','volume','agreement','owner','other')
    OR (why='other' AND note !~ '[^[:space:]]') OR length(note)>500
    OR (p_data->>'comment' IS NOT NULL AND jsonb_typeof(p_data->'comment')<>'string')) THEN
    RAISE EXCEPTION 'Укажите причину скидки и пояснение для варианта «Другое»' USING ERRCODE='23514';
  END IF;
  IF (changed OR discount>0) AND (info->>'can_edit')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'Нельзя менять объём или скидку' USING ERRCODE='42501';
  END IF;
  IF changed THEN
    IF o.service_type<>'flush' OR coalesce(r,0)>500 OR coalesce(l,0)>500 OR coalesce(r,0)+coalesce(l,0)=0 THEN
      RAISE EXCEPTION 'Проверьте количество радиаторов и контуров' USING ERRCODE='23514';
    END IF;
    SELECT settings,revision INTO STRICT pricing,rev FROM private.rabota_business_settings_versions
     WHERE section='pricing' ORDER BY revision DESC LIMIT 1;
    quote:=100*CASE WHEN r>0 THEN
      greatest((pricing->>'minimumPrice')::numeric,r*(pricing->>'radiatorPrice')::numeric)
        +coalesce(l,0)*(pricing->>'loopPrice')::numeric
      ELSE greatest((pricing->>'minimumPrice')::numeric,l*(pricing->>'loopPrice')::numeric) END;
  ELSE
    r:=o.radiators;
    l:=o.floor_loops;
    quote:=CASE WHEN correcting THEN s+discount ELSE o.price*100 END;
  END IF;
  IF quote IS DISTINCT FROM s+discount THEN
    RAISE EXCEPTION 'Цена услуги изменилась. Проверьте сумму до скидки' USING ERRCODE='40001';
  END IF;
  RETURN jsonb_build_object('radiators',r,'loops',l,'service',s,'travel',road,'total',total,
    'price_before_discount',quote::bigint,'pricing_revision',rev,'volume_changed',changed,
    'cash',cash,'card',card,'receiver',recipient,'discount',discount,
    'discount_reason',CASE WHEN discount>0 THEN why END,'comment',CASE WHEN discount>0 THEN note END,
    'method',CASE WHEN cash=0 THEN 'card' WHEN card=0 THEN 'cash' ELSE 'mixed' END,
    'reason',CASE WHEN correcting THEN btrim(p_data->>'reason') WHEN discount>0 THEN why
       WHEN changed THEN 'Фактический объём' END);
END $$;

CREATE FUNCTION private.rabota_order_refund_facts(o public.rabota_orders, prior jsonb, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  total bigint:=private.rabota_money_units(p_data,'total');
  trip boolean:=(p_data->>'travel_taken')::boolean;
  payer text:=p_data->>'payer';
  allocation text:=p_data->>'allocation';
  master_cost bigint;
  reversal bigint:=(prior->>'master')::bigint+CASE WHEN trip IS TRUE THEN 0 ELSE (prior->>'travel')::bigint END;
  unpaid bigint:=0;
  reallocated bigint:=0;
  expense bigint:=(prior->>'manager')::bigint;
  cancelled bigint:=0;
  after_fee bigint;
  fee_first timestamptz;
  balances record;
  advance bigint:=(prior->>'prepaid_travel')::bigint;
BEGIN
  IF total IS DISTINCT FROM o.payment_amount*100 OR total IS DISTINCT FROM (o.price+o.travel_amount)*100
    OR total IS DISTINCT FROM (prior->>'total')::bigint OR total=0 OR
    (o.travel_amount>0) IS DISTINCT FROM (trip IS NOT NULL)
    OR (trip IS NOT NULL AND jsonb_typeof(p_data->'travel_taken') IS DISTINCT FROM 'boolean')
    OR payer IS NULL OR payer NOT IN ('master','company')
    OR p_data->>'manager' IS NULL OR p_data->>'manager' NOT IN ('keep','cancel') THEN
    RAISE EXCEPTION 'Проверьте сумму полного возврата, плательщика, поездку и комиссию' USING ERRCODE='23514';
  END IF;
  CASE allocation
    WHEN 'original' THEN master_cost:=reversal;
    WHEN 'half' THEN master_cost:=total/2; -- odd cent belongs to the company
    WHEN 'company' THEN master_cost:=0;
    WHEN 'master' THEN master_cost:=total;
    WHEN 'custom' THEN
      master_cost:=private.rabota_money_units(p_data,'master');
      IF master_cost+private.rabota_money_units(p_data,'company')<>total THEN
        RAISE EXCEPTION 'Сумма долей не совпадает с возвратом' USING ERRCODE='23514';
      END IF;
    ELSE RAISE EXCEPTION 'Выберите распределение возврата' USING ERRCODE='23514';
  END CASE;
  IF master_cost NOT BETWEEN 0 AND total THEN
    RAISE EXCEPTION 'Первоначальные доли требуют сверки. Укажите суммы вручную' USING ERRCODE='23514';
  END IF;

  -- Payroll v3 removes the earning on refund. For money still owed, deduct
  -- that decrease from the wallet claim. For a fully distributed company
  -- receipt move its reversal from the payroll balance to the wallet.
  IF prior->>'receiver'='company' THEN
    SELECT * INTO STRICT balances FROM private.rabota_payroll_totals_v3(
      o.assigned_user_id,(SELECT activated_at FROM private.rabota_payroll_policy_v3));
    reallocated:=CASE WHEN trip IS FALSE THEN least(advance,(prior->>'travel')::bigint) ELSE 0 END;
    IF balances.paid>=balances.earned THEN
      reallocated:=reversal;
    ELSIF NOT EXISTS(SELECT FROM public.rabota_finance_operations
      WHERE master_user_id=o.assigned_user_id AND kind='raul_payout' AND voided_at IS NULL
        AND created_at>=o.paid_at) AND 100*(balances.earned-balances.paid)>=reversal-reallocated THEN
      unpaid:=reversal-reallocated;
    ELSE
      RAISE EXCEPTION 'Нужна сверка частичных выплат мастеру перед возвратом' USING ERRCODE='23514';
    END IF;
  ELSE
    reallocated:=greatest(0,advance-CASE WHEN trip IS TRUE THEN (prior->>'travel')::bigint ELSE 0 END);
  END IF;

  -- Manager payouts are aggregate. Cancel only provably unpaid remuneration.
  -- If an aggregate payout cannot be attributed, never deduct it by guess.
  IF p_data->>'manager'='cancel' AND expense>0 THEN
    SELECT * INTO STRICT balances FROM private.rabota_manager_totals(o.created_by);
    SELECT coalesce(min(occurred_at),o.paid_at) INTO fee_first
      FROM private.rabota_manager_postings WHERE order_id=o.id AND amount>0;
    SELECT coalesce(sum(amount),0)*100 INTO after_fee FROM public.rabota_finance_operations
      WHERE master_user_id=o.created_by AND kind='manager_payout' AND voided_at IS NULL AND created_at>=fee_first;
    IF balances.earned>balances.paid THEN
      IF after_fee>0 AND 100*balances.earned>expense THEN
        RAISE EXCEPTION 'Нужна сверка выплаты менеджеру. Выплаченная часть сохраняется' USING ERRCODE='23514';
      END IF;
      cancelled:=least(expense,100*(balances.earned-balances.paid));
    END IF;
  END IF;
  RETURN prior||jsonb_build_object('volume_changed',false,'payer',payer,'allocation',allocation,
    'refund_master',master_cost,'refund_company',total-master_cost,'company_share',total-master_cost,'travel_taken',trip,
    'manager_decision',p_data->>'manager','manager_cancelled',cancelled,'manager',expense-cancelled,
    'held',CASE WHEN trip AND prior->>'receiver'='master' THEN greatest(0,(prior->>'travel')::bigint-advance) ELSE 0 END,
    'unpaid_reversal',unpaid,'payroll_reallocated',reallocated,'reason',btrim(p_data->>'reason'),
    'profit_delta',master_cost-total+(prior->>'helper')::bigint+cancelled);
END $$;

CREATE FUNCTION private.rabota_register_paid_order(p_order_id uuid,p_verified_receiver text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE o public.rabota_orders%ROWTYPE; facts jsonb; total bigint;
BEGIN
  PERFORM private.rabota_wallet_lock();
  SELECT * INTO STRICT o FROM public.rabota_orders WHERE id=p_order_id FOR UPDATE;
  IF EXISTS(SELECT FROM private.rabota_order_money_events WHERE order_id=o.id AND action='pay') THEN RETURN; END IF;
  IF o.paid IS NOT TRUE OR o.paid_at IS NULL OR o.paid_at<'2026-12-20 00:00:00+03'::timestamptz
    OR o.assigned_user_id IS DISTINCT FROM private.rabota_wallet_master()
    OR o.paid_by IS NULL OR o.payment_received_by IS NULL OR o.payment_received_by NOT IN ('company','master')
    OR o.payment_method IS NULL OR o.payment_method NOT IN ('cash','card')
    OR o.status<>'Выполнен' OR o.payment_amount IS NULL OR o.payment_amount IS DISTINCT FROM o.price+o.travel_amount
    OR EXISTS(SELECT FROM private.rabota_payroll_refunds_v3 WHERE order_id=o.id)
    OR EXISTS(SELECT FROM public.rabota_cash_collections WHERE order_id=o.id)
    OR EXISTS(SELECT FROM public.rabota_cash_transfer_events WHERE order_id=o.id)
    OR EXISTS(SELECT FROM public.rabota_finance_operations WHERE voided_at IS NULL AND
       (order_id=o.id OR (master_user_id=o.assigned_user_id AND kind='raul_payout' AND created_at>=o.paid_at)))
    OR EXISTS(SELECT FROM private.rabota_manager_events e JOIN private.rabota_manager_rules r
         ON r.member_id=e.member_id AND r.revision=e.revision
       WHERE e.order_id=o.id AND e.kind='order' AND e.gross<>o.price
         AND e.amount<>CASE WHEN o.price<r.threshold1 THEN r.fee1 WHEN o.price<r.threshold2 THEN r.fee2 ELSE r.fee3 END)
    OR (p_verified_receiver IS NOT NULL AND p_verified_receiver NOT IN ('company','master'))
    THEN RAISE EXCEPTION 'Проверьте получателя, оплату, выплаты, комиссию и возвраты' USING ERRCODE='23514';
  END IF;
  -- Only the closed cutover function can supply a manually verified receiver.
  -- Keep the old receipt in the order and record both values in the audit.
  total:=o.payment_amount*100;
  facts:=jsonb_build_object('original_receiver',o.payment_received_by);
  o.payment_received_by:=coalesce(p_verified_receiver,o.payment_received_by);
  facts:=private.rabota_order_pay_facts(o,facts||jsonb_build_object(
    'radiators',o.radiators,'loops',o.floor_loops,'service',(o.price*100)::bigint,'travel',(o.travel_amount*100)::bigint,
    'price_before_discount',(o.price*100)::bigint,'total',total,'method',o.payment_method,
    'cash',CASE WHEN o.payment_method='cash' THEN total ELSE 0 END,
    'card',CASE WHEN o.payment_method='card' THEN total ELSE 0 END,'discount',0,'volume_changed',false));
  PERFORM private.rabota_order_money_post(o.id,gen_random_uuid(),o.paid_by,'pay',o.updated_at,
    '{"source":"cutover"}',facts,facts,true,o.paid_at);
END $$;

CREATE FUNCTION private.rabota_order_money_v1(
  p_order_id uuid,p_version timestamptz,p_request_id uuid,p_action text,p_data jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid:=auth.uid();
  action_key text:=CASE WHEN p_action='check' THEN p_data->>'action' ELSE p_action END;
  old_event private.rabota_order_money_events%ROWTYPE;
  o public.rabota_orders%ROWTYPE;
  assigned uuid;
  info jsonb;
  prior jsonb;
  facts jsonb;
  result jsonb;
  applies boolean;
  stamp timestamptz;
BEGIN
  IF actor IS NULL OR p_order_id IS NULL OR p_version IS NULL OR p_request_id IS NULL OR
    action_key IS NULL OR action_key NOT IN ('pay','correct','refund') OR
    jsonb_typeof(p_data) IS DISTINCT FROM 'object' OR octet_length(p_data::text)>8192 THEN
    RAISE EXCEPTION 'Проверьте реквизиты операции' USING ERRCODE='23514';
  END IF;
  PERFORM private.rabota_wallet_lock();
  IF private.rabota_staff_order_or_push_actor() IS NULL
    OR private.rabota_order_allowed('orders.full',p_order_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Нет доступа к заказу' USING ERRCODE='42501';
  END IF;
  SELECT assigned_user_id INTO assigned FROM public.rabota_orders WHERE id=p_order_id;
  -- Same ordering as payroll payouts and travel entries.
  PERFORM 1 FROM public.rabota_members WHERE user_id=private.rabota_wallet_master() FOR UPDATE;
  IF assigned IS DISTINCT FROM private.rabota_wallet_master() THEN
    PERFORM 1 FROM public.rabota_members WHERE user_id=assigned FOR UPDATE;
  END IF;
  SELECT * INTO o FROM public.rabota_orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND OR assigned IS DISTINCT FROM o.assigned_user_id THEN
    RAISE EXCEPTION 'Проверьте назначение заказа' USING ERRCODE='40001';
  END IF;
  IF (CASE action_key
    WHEN 'pay' THEN private.rabota_order_allowed('orders.pay',o.id)
    WHEN 'correct' THEN private.rabota_order_allowed('wallet.correct',o.id)
                      OR private.rabota_order_allowed('wallet.correct_closed',o.id)
    WHEN 'refund' THEN private.rabota_refund_allowed(o)
                   AND private.rabota_order_allowed('wallet.refund',o.id)
                   AND private.rabota_order_allowed('wallet.refund_decide',o.id)
    END) IS NOT TRUE THEN
    RAISE EXCEPTION 'Нет доступа к операции' USING ERRCODE='42501';
  END IF;
  SELECT * INTO old_event FROM private.rabota_order_money_events WHERE request_id=p_request_id;
  IF FOUND THEN
    IF old_event.actor<>actor OR old_event.order_id<>o.id OR old_event.action<>action_key OR
       old_event.prior_version<>p_version OR (p_action<>'check' AND old_event.params<>p_data) THEN
      RAISE EXCEPTION 'Идентификатор уже использован для других реквизитов' USING ERRCODE='23505';
    END IF;
    RETURN old_event.result||'{"replayed":true}'::jsonb;
  END IF;
  IF p_action='check' THEN RETURN NULL; END IF;
  IF p_version<>o.updated_at THEN
    RAISE EXCEPTION 'Заказ изменился. Откройте его заново' USING ERRCODE='40001';
  END IF;
  info:=private.rabota_order_money_info_v1(o.id);
  applies:=(info->>'wallet')::boolean;
  IF info->('can_'||p_action) IS DISTINCT FROM 'true'::jsonb OR (p_action<>'pay' AND NOT applies) THEN
    RAISE EXCEPTION 'Операция недоступна. Проверьте права, статус передачи и заказ' USING ERRCODE='42501';
  END IF;
  IF p_action<>'pay' THEN
    IF jsonb_typeof(p_data->'reason') IS DISTINCT FROM 'string' OR p_data->>'reason' !~ '[^[:space:]]'
      OR length(btrim(coalesce(p_data->>'reason',''))) NOT BETWEEN 1 AND 240 THEN
      RAISE EXCEPTION 'Укажите причину от 1 до 240 символов' USING ERRCODE='23514';
    END IF;
    SELECT m.facts INTO STRICT prior FROM private.rabota_order_money_current m
      WHERE m.order_id=o.id AND m.action<>'refund' AND m.wallet;
    IF o.payment_amount*100 IS DISTINCT FROM (prior->>'total')::bigint OR
      o.price*100 IS DISTINCT FROM (prior->>'service')::bigint OR
      o.travel_amount*100 IS DISTINCT FROM (prior->>'travel')::bigint OR
      o.payment_received_by IS DISTINCT FROM coalesce(prior->>'original_receiver',prior->>'receiver') OR
      EXISTS(SELECT FROM private.rabota_payroll_cutover_holds_v3 WHERE order_id=o.id) THEN
      RAISE EXCEPTION 'Заказ требует финансовой сверки' USING ERRCODE='23514';
    END IF;
  ELSE
    prior:=jsonb_build_object('service',(o.price*100)::bigint,'travel',(o.travel_amount*100)::bigint,
      'total',((o.price+o.travel_amount)*100)::bigint,'radiators',o.radiators,'loops',o.floor_loops);
  END IF;
  PERFORM pg_advisory_xact_lock(74005205,1);
  stamp:=clock_timestamp();
  IF p_action='refund' THEN
    facts:=private.rabota_order_refund_facts(o,prior,p_data);
    result:=private.rabota_order_money_post(o.id,p_request_id,actor,p_action,o.updated_at,p_data,
      prior,facts,true,stamp);
    INSERT INTO private.rabota_payroll_refunds_v3(order_id,request_id,amount,refunded_by,note,refunded_at)
      VALUES(o.id,p_request_id,o.payment_amount,actor,btrim(p_data->>'reason'),stamp);
    PERFORM set_config('rabota.order_payment_intent','refund-v3:'||o.id::text,true);
    UPDATE public.rabota_orders SET status='Отменён',travel_taken=(p_data->>'travel_taken')::boolean
      WHERE id=o.id;
    PERFORM set_config('rabota.order_payment_intent','',true);
    RETURN result;
  END IF;
  facts:=private.rabota_order_money_terms(o,p_data,info,p_action='correct');
  IF p_action='pay' THEN
    PERFORM set_config('rabota.order_payment_intent','payment:'||o.id::text,true);
    UPDATE public.rabota_orders SET
      paid=true,status='Выполнен',price=(facts->>'service')::numeric/100,
      radiators=(facts->>'radiators')::integer,floor_loops=(facts->>'loops')::integer,
      payment_method=facts->>'method',payment_amount=(facts->>'total')::numeric/100,
      payment_received_by=facts->>'receiver',paid_at=stamp,paid_by=actor,completed_at=coalesce(completed_at,stamp)
      WHERE id=o.id RETURNING * INTO STRICT o;
    PERFORM set_config('rabota.order_payment_intent','',true);
    IF applies THEN facts:=private.rabota_order_pay_facts(o,facts); END IF;
  ELSE
    IF (facts-ARRAY['reason','volume_changed','pricing_revision']) <@ prior THEN
      RAISE EXCEPTION 'Сумма и реквизиты не изменились' USING ERRCODE='23514';
    END IF;
    facts:=private.rabota_correct_order_facts(o,prior,facts);
    PERFORM set_config('rabota.order_payment_intent','correct:'||o.id::text,true);
    UPDATE public.rabota_orders SET price=(facts->>'service')::numeric/100,
      radiators=(facts->>'radiators')::integer,floor_loops=(facts->>'loops')::integer,
      travel_amount=(facts->>'travel')::numeric/100,
      payment_method=facts->>'method',payment_amount=(facts->>'total')::numeric/100
      WHERE id=o.id;
    PERFORM set_config('rabota.order_payment_intent','',true);
  END IF;
  RETURN private.rabota_order_money_post(o.id,p_request_id,actor,p_action,p_version,p_data,prior,facts,applies,stamp);
END $$;

CREATE FUNCTION public.rabota_order_money_v1(
 p_order_id uuid,p_version timestamptz,p_request_id uuid,p_action text,p_data jsonb
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_order_money_v1(p_order_id,p_version,p_request_id,p_action,p_data);

CREATE FUNCTION public.rabota_order_money_info_v1(p_order_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_order_money_info_v1(p_order_id);

-- Both historical payment signatures pass through this entry. Old manager
-- clients implied the company; never silently change their declared recipient.
CREATE OR REPLACE FUNCTION public.rabota_record_order_payment(p_order_id uuid,p_amount numeric,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.rabota_orders%ROWTYPE; actor_role text:=private.rabota_my_role();
BEGIN
  IF actor_role IS NULL OR private.rabota_order_allowed('orders.pay',p_order_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Нет права на оплату' USING ERRCODE='42501';
  END IF;
  SELECT * INTO STRICT o FROM public.rabota_orders WHERE id=p_order_id;
  IF p_amount IS NULL OR p_amount<>round(p_amount,2) OR p_amount IS DISTINCT FROM o.price+o.travel_amount
    OR p_method IS NULL OR p_method NOT IN ('cash','card') THEN
    RAISE EXCEPTION 'Проверьте сумму и способ полной оплаты' USING ERRCODE='23514';
  END IF;
  IF (o.assigned_user_id=private.rabota_wallet_master() AND actor_role<>'master')
    OR (actor_role='master' AND o.assigned_user_id IS DISTINCT FROM auth.uid()) THEN
    RAISE EXCEPTION 'Обновите приложение и выберите фактического получателя' USING ERRCODE='23514';
  END IF;
  RETURN private.rabota_order_money_v1(o.id,o.updated_at,gen_random_uuid(),'pay',jsonb_build_object(
    'receiver',CASE WHEN actor_role='master' THEN 'master' ELSE 'company' END,
    'radiators',o.radiators,'loops',o.floor_loops,'discount',0,
    'total',p_amount*100,'service',o.price*100,'travel',o.travel_amount*100,
    'cash',CASE WHEN p_method='cash' THEN p_amount*100 ELSE 0 END,
    'card',CASE WHEN p_method='card' THEN p_amount*100 ELSE 0 END));
END $$;

-- Existing full refund remains available for other masters and historical
-- orders. A wallet refund requires the payer and a separate financial decision.
DO $refund$
DECLARE
  ddl text:=pg_get_functiondef('public.rabota_payroll_refund_v3(uuid,numeric,text,uuid,boolean)'::regprocedure);
BEGIN
  IF position('v_actor IS NULL OR (SELECT private.rabota_my_role()) IS DISTINCT FROM ''owner''' IN ddl)=0 THEN
    RAISE EXCEPTION 'Проверьте исходную функцию возврата';
  END IF;
  ddl:=replace(ddl,$a$v_actor IS NULL OR (SELECT private.rabota_my_role()) IS DISTINCT FROM 'owner'$a$,
    $a$v_actor IS NULL OR private.rabota_staff_order_or_push_actor() IS NULL
      OR NOT EXISTS(SELECT FROM public.rabota_orders o WHERE o.id=p_order_id AND private.rabota_refund_allowed(o)
        AND (o.assigned_user_id IS DISTINCT FROM private.rabota_wallet_master() OR
             o.paid_at<'2026-12-20 00:00:00+03'::timestamptz))$a$);
  EXECUTE replace(ddl,'Возврат может подтвердить только владелец','Проверьте права или оформите возврат с выбором долей');
END $refund$;

CREATE FUNCTION private.rabota_order_money_projection()
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce(jsonb_agg(
    jsonb_build_object('order_id',m.order_id,'receiver',m.facts->>'receiver',
      'cash',m.facts->'cash','card',m.facts->'card','wallet',m.wallet,'travel_taken',o.travel_taken,
      'prepaid_travel',coalesce((m.facts->>'prepaid_travel')::bigint,0),
      'refunded_by',CASE WHEN r.order_id IS NOT NULL THEN coalesce(m.facts->>'payer','company') END,
      'refunded',coalesce(r.amount*100,0),'held',coalesce((m.facts->>'held')::bigint,0),
      'refund_cash',CASE WHEN r.order_id IS NOT NULL THEN (m.facts->>'cash')::bigint ELSE 0 END,
      'refund_card',CASE WHEN r.order_id IS NOT NULL THEN (m.facts->>'card')::bigint ELSE 0 END,
      'refund_master',coalesce((m.facts->>'refund_master')::bigint,0),
      'refund_company',coalesce((m.facts->>'refund_company')::bigint,r.amount*100,0),
      'service',m.facts->'service','travel',m.facts->'travel','discount',m.facts->'discount',
      'master',m.facts->'master','manager',m.facts->'manager') ORDER BY m.seq DESC
    ),'[]'::jsonb)
  FROM private.rabota_order_money_current m JOIN public.rabota_orders o ON o.id=m.order_id
  LEFT JOIN private.rabota_payroll_refunds_v3 r ON r.order_id=m.order_id
$$;

DO $snapshot$
DECLARE ddl text:=pg_get_functiondef('private.rabota_payroll_snapshot_base_v3()'::regprocedure);
BEGIN
  IF position('''manager_payroll_costs'',private.rabota_manager_costs()' IN ddl)=0 THEN
    RAISE EXCEPTION 'Проверьте исходный снимок зарплаты';
  END IF;
  -- The cash/card split is a receipt field, independent of salary and
  -- full customer-card access. Include it for a master without payroll too.
  IF position($a$IF v_role IN ('owner','master') THEN$a$ IN ddl)=0 THEN
    RAISE EXCEPTION 'Проверьте исходную проекцию поступлений';
  END IF;
  ddl:=replace(ddl,$a$IF v_role IN ('owner','master') THEN$a$,$a$
    IF v_role='master' AND private.rabota_finance_allowed('payments.income',v_actor,'cash')
      AND private.rabota_finance_allowed('payments.income',v_actor,'card') THEN
      v_accounting:=v_accounting||jsonb_build_object('wallet_payments',coalesce((
        SELECT jsonb_agg(jsonb_build_object('order_id',m.order_id,'receiver',m.facts->>'receiver',
          'cash',m.facts->'cash','card',m.facts->'card','held',coalesce((m.facts->>'held')::bigint,0)))
        FROM private.rabota_order_money_current m JOIN public.rabota_orders o ON o.id=m.order_id
        WHERE o.assigned_user_id=v_actor
      ),'[]'::jsonb));
    END IF;
    IF v_role IN ('owner','master') THEN
  $a$);
  EXECUTE replace(ddl,$a$'manager_payroll_costs',private.rabota_manager_costs()$a$,
    $a$'manager_payroll_costs',private.rabota_manager_costs(),
      'wallet_payments',private.rabota_order_money_projection(),'wallet_totals',private.rabota_wallet_totals()$a$);
END $snapshot$;

REVOKE ALL ON FUNCTION private.rabota_order_payroll_events(uuid,text),private.rabota_order_held(uuid),private.rabota_payroll_reallocated(uuid),
 private.rabota_money_units(jsonb,text),private.rabota_refund_allowed(public.rabota_orders),
 private.rabota_order_pay_facts(public.rabota_orders,jsonb),
 private.rabota_correct_order_facts(public.rabota_orders,jsonb,jsonb),
 private.rabota_order_money_post(uuid,uuid,uuid,text,timestamptz,jsonb,jsonb,jsonb,boolean,timestamptz),
 private.rabota_order_money_terms(public.rabota_orders,jsonb,jsonb,boolean),
 private.rabota_order_refund_facts(public.rabota_orders,jsonb,jsonb),
 private.rabota_register_paid_order(uuid,text),private.rabota_order_money_projection(),
 private.rabota_order_money_v1(uuid,timestamptz,uuid,text,jsonb),private.rabota_order_money_info_v1(uuid),
 public.rabota_order_money_v1(uuid,timestamptz,uuid,text,jsonb),public.rabota_order_money_info_v1(uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_order_money_v1(uuid,timestamptz,uuid,text,jsonb),
 private.rabota_order_money_info_v1(uuid),public.rabota_order_money_v1(uuid,timestamptz,uuid,text,jsonb),
 public.rabota_order_money_info_v1(uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
