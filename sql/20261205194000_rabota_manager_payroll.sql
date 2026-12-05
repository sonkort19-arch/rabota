-- Manager payroll: immutable commission/refund events, monthly minimum, one cash ledger.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
CREATE TABLE private.rabota_manager_rules (
  member_id uuid NOT NULL REFERENCES public.rabota_members(user_id),
  revision integer NOT NULL CHECK(revision>0),
  effective_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  threshold1 numeric(12,2) NOT NULL CHECK(threshold1>0),
  threshold2 numeric(12,2) NOT NULL CHECK(threshold2>threshold1),
  fee1 numeric(12,2) NOT NULL CHECK(fee1>=0),
  fee2 numeric(12,2) NOT NULL CHECK(fee2>=0),
  fee3 numeric(12,2) NOT NULL CHECK(fee3>=0),
  minimum numeric(12,2) NOT NULL CHECK(minimum>=0),
  first_day integer NOT NULL CHECK(first_day BETWEEN 1 AND 28),
  request_id uuid NOT NULL UNIQUE,
  changed_by uuid,
  PRIMARY KEY(member_id,revision)
);
CREATE TABLE private.rabota_manager_events (
  order_id uuid NOT NULL REFERENCES public.rabota_orders(id),
  kind text NOT NULL CHECK(kind IN ('order','refund')),
  member_id uuid NOT NULL,
  revision integer NOT NULL,
  order_number integer NOT NULL,
  gross numeric(12,2) NOT NULL CHECK(gross>0),
  amount numeric(12,2) NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(order_id,kind),
  FOREIGN KEY(member_id,revision) REFERENCES private.rabota_manager_rules(member_id,revision),
  CHECK((kind='order' AND amount>=0) OR (kind='refund' AND amount<=0))
);
CREATE INDEX rabota_manager_events_period_idx ON private.rabota_manager_events(member_id,occurred_at);
CREATE TABLE private.rabota_manager_months (
  member_id uuid NOT NULL,
  month date NOT NULL CHECK(extract(day from month)=1),
  revision integer NOT NULL,
  minimum numeric(12,2) NOT NULL CHECK(minimum>=0),
  earned numeric(14,2) NOT NULL,
  amount numeric(14,2) NOT NULL CHECK(amount>=0),
  closed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(member_id,month),
  FOREIGN KEY(member_id,revision) REFERENCES private.rabota_manager_rules(member_id,revision),
  CHECK(amount=greatest(minimum-earned,0))
);
ALTER TABLE private.rabota_manager_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_manager_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_manager_months ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_manager_rules,private.rabota_manager_events,private.rabota_manager_months FROM PUBLIC,anon,authenticated,service_role;

-- Extend the canonical cash ledger, without reinterpreting historical payouts.
ALTER TABLE public.rabota_finance_operations DROP CONSTRAINT IF EXISTS rabota_finance_operations_kind_check;
ALTER TABLE public.rabota_finance_operations ADD CONSTRAINT rabota_finance_operations_kind_check
  CHECK(kind IN ('raul_payout','timur_payout','expense','manager_payout'));

-- A generic expense-void RPC must never bypass the immutable salary ledger.
CREATE FUNCTION private.rabota_manager_payout_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF OLD.kind='manager_payout' OR (TG_OP='UPDATE' AND NEW.kind='manager_payout') THEN
    RAISE EXCEPTION 'Проведённая зарплата защищена от отмены без сверки' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_manager_payout_guard BEFORE UPDATE OR DELETE ON public.rabota_finance_operations
FOR EACH ROW EXECUTE FUNCTION private.rabota_manager_payout_guard();
REVOKE ALL ON FUNCTION private.rabota_manager_payout_guard() FROM PUBLIC,anon,authenticated,service_role;

-- Existing configured active manager(s) receive the agreed rule prospectively.
-- No retroactive accruals are generated. New employees require owner configuration.
INSERT INTO private.rabota_manager_rules(member_id,revision,threshold1,threshold2,fee1,fee2,fee3,minimum,first_day,request_id)
SELECT user_id,1,15000,25000,250,500,700,15000,20,gen_random_uuid()
FROM public.rabota_members WHERE role='manager' AND active;

CREATE FUNCTION private.rabota_manager_creator_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND private.rabota_my_role() IN ('owner','manager','master') THEN
    IF TG_OP='INSERT' THEN
      NEW.created_by:=auth.uid();
    ELSIF NEW.created_by IS DISTINCT FROM OLD.created_by THEN
      -- A FK cleanup on deletion of an Auth account is not a reassignment.
      IF NOT (NEW.created_by IS NULL AND NOT EXISTS(SELECT 1 FROM public.rabota_members WHERE user_id=OLD.created_by)) THEN
        RAISE EXCEPTION 'Автор заказа не изменяется' USING ERRCODE='42501';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_manager_creator_guard BEFORE INSERT OR UPDATE OF created_by ON public.rabota_orders
FOR EACH ROW EXECUTE FUNCTION private.rabota_manager_creator_guard();

CREATE FUNCTION private.rabota_manager_capture_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r private.rabota_manager_rules%ROWTYPE; v_now timestamptz; v_amount numeric;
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
  v_amount:=CASE WHEN NEW.payment_amount<r.threshold1 THEN r.fee1 WHEN NEW.payment_amount<r.threshold2 THEN r.fee2 ELSE r.fee3 END;
  INSERT INTO private.rabota_manager_events(order_id,kind,member_id,revision,order_number,gross,amount,occurred_at)
    VALUES(NEW.id,'order',r.member_id,r.revision,NEW.order_number,NEW.payment_amount,v_amount,v_now)
    ON CONFLICT(order_id,kind) DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_manager_capture_order AFTER UPDATE OF paid ON public.rabota_orders
  FOR EACH ROW WHEN(NEW.paid IS TRUE AND OLD.paid IS NOT TRUE)
  EXECUTE FUNCTION private.rabota_manager_capture_order();

CREATE FUNCTION private.rabota_manager_capture_refund() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(74005205,1);
  INSERT INTO private.rabota_manager_events(order_id,kind,member_id,revision,order_number,gross,amount)
  SELECT order_id,'refund',member_id,revision,order_number,gross,-amount
    FROM private.rabota_manager_events WHERE order_id=NEW.order_id AND kind='order'
    ON CONFLICT(order_id,kind) DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_manager_capture_refund AFTER INSERT ON private.rabota_payroll_refunds_v3
  FOR EACH ROW EXECUTE FUNCTION private.rabota_manager_capture_refund();

-- Monthly terms are fixed at the start of the period (or the first rule in a new employee's first month).
CREATE FUNCTION private.rabota_manager_month_rule(p_member uuid,p_month date)
RETURNS SETOF private.rabota_manager_rules LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT r.* FROM private.rabota_manager_rules r
  WHERE r.member_id=p_member AND r.effective_at < ((p_month+interval '1 month') AT TIME ZONE 'Europe/Moscow')
  ORDER BY (r.effective_at <= (p_month::timestamp AT TIME ZONE 'Europe/Moscow')) DESC,
    CASE WHEN r.effective_at <= (p_month::timestamp AT TIME ZONE 'Europe/Moscow') THEN r.effective_at END DESC,
    r.effective_at ASC,r.revision DESC LIMIT 1
$$;
CREATE FUNCTION private.rabota_manager_month_earned(p_member uuid,p_month date)
RETURNS numeric LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce(sum(amount),0) FROM private.rabota_manager_events
  WHERE member_id=p_member AND occurred_at >= (p_month::timestamp AT TIME ZONE 'Europe/Moscow')
    AND occurred_at < ((p_month+interval '1 month') AT TIME ZONE 'Europe/Moscow')
$$;
CREATE FUNCTION private.rabota_manager_close_months() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_current date; v_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(74005205,1);
  v_current:=date_trunc('month',clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date;
  -- Active employees only. A blocked/archived employee's unsettled minimum
  -- is not silently paid or discarded; the owner must review it separately.
  INSERT INTO private.rabota_manager_months(member_id,month,revision,minimum,earned,amount)
  SELECT m.user_id,s.month::date,r.revision,r.minimum,e.earned,greatest(r.minimum-e.earned,0)
  FROM public.rabota_members m
  CROSS JOIN LATERAL (
    SELECT date_trunc('month',min(effective_at) AT TIME ZONE 'Europe/Moscow') AS first_month
    FROM private.rabota_manager_rules WHERE member_id=m.user_id
  ) f
  CROSS JOIN LATERAL generate_series(f.first_month,v_current::timestamp-interval '1 month',interval '1 month') s(month)
  CROSS JOIN LATERAL private.rabota_manager_month_rule(m.user_id,s.month::date) r
  CROSS JOIN LATERAL (SELECT private.rabota_manager_month_earned(m.user_id,s.month::date) AS earned) e
  WHERE m.role='manager' AND m.active
  ON CONFLICT(member_id,month) DO NOTHING;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN v_count;
END $$;

CREATE FUNCTION private.rabota_manager_totals(p_member uuid)
RETURNS TABLE(earned numeric,paid numeric) LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT
    coalesce((SELECT sum(amount) FROM private.rabota_manager_events WHERE member_id=p_member),0)
      +coalesce((SELECT sum(amount) FROM private.rabota_manager_months WHERE member_id=p_member),0),
    coalesce((SELECT sum(amount) FROM public.rabota_finance_operations
      WHERE master_user_id=p_member AND kind='manager_payout' AND voided_at IS NULL),0)
$$;
CREATE FUNCTION private.rabota_manager_costs() RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.occurred_at,x.id),'[]'::jsonb) FROM (
    SELECT order_id::text||':'||kind AS id,amount,occurred_at FROM private.rabota_manager_events
    UNION ALL
    SELECT member_id::text||':'||month::text,amount,((month+interval '1 month') AT TIME ZONE 'Europe/Moscow')-interval '1 microsecond'
      FROM private.rabota_manager_months WHERE amount>0
  ) x
$$;

CREATE FUNCTION private.rabota_manager_snapshot(p_member uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=auth.uid(); v_role text:=private.rabota_my_role(); v_member uuid:=coalesce(p_member,v_actor);
  m public.rabota_members%ROWTYPE; r private.rabota_manager_rules%ROWTYPE; t record; v_today date;
BEGIN
  IF v_actor IS NULL OR v_role IS NULL OR NOT(v_role='owner' OR (v_role='manager' AND v_member=v_actor)) THEN
    RAISE EXCEPTION 'Нет доступа к зарплате сотрудника' USING ERRCODE='42501';
  END IF;
  SELECT * INTO m FROM public.rabota_members WHERE user_id=v_member AND role='manager';
  IF NOT FOUND THEN RAISE EXCEPTION 'Менеджер не найден' USING ERRCODE='22023'; END IF;
  SELECT * INTO r FROM private.rabota_manager_rules WHERE member_id=v_member ORDER BY revision DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('employee_id',v_member,'configured',false,'employee_name',
      coalesce(nullif(to_jsonb(m)->>'full_name',''),nullif(m.master_name,''),'Менеджер'));
  END IF;
  SELECT * INTO t FROM private.rabota_manager_totals(v_member);
  v_today:=(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date;
  RETURN jsonb_build_object('employee_id',v_member,'employee_name',coalesce(nullif(to_jsonb(m)->>'full_name',''),nullif(m.master_name,''),'Менеджер'),
    'configured',true,'today',v_today,'terms',jsonb_build_object('revision',r.revision,'threshold1',r.threshold1,'threshold2',r.threshold2,'fee1',r.fee1,'fee2',r.fee2,'fee3',r.fee3,'minimum',r.minimum,'first_day',r.first_day),
    'earned',t.earned,'paid',t.paid,'due',greatest(t.earned-t.paid,0),'overpaid',greatest(t.paid-t.earned,0),
    'accruals',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.occurred_at DESC,x.id) FROM (
      SELECT order_id::text||':'||kind AS id,order_id,order_number,kind,gross,amount,occurred_at FROM private.rabota_manager_events WHERE member_id=v_member
      UNION ALL SELECT member_id::text||':'||month::text,NULL::uuid,NULL::integer,'minimum',NULL::numeric,amount,
        ((month+interval '1 month') AT TIME ZONE 'Europe/Moscow')-interval '1 microsecond'
      FROM private.rabota_manager_months WHERE member_id=v_member AND amount>0
    ) x),'[]'::jsonb),
    'payouts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'amount',amount,'method',payment_method,'occurred_at',created_at,'note',note) ORDER BY created_at DESC,id)
      FROM public.rabota_finance_operations WHERE master_user_id=v_member AND kind='manager_payout' AND voided_at IS NULL),'[]'::jsonb),
    'months',coalesce((SELECT jsonb_agg(jsonb_build_object('month',to_char(s.month,'YYYY-MM'),'minimum',coalesce(c.minimum,mr.minimum),
      'earned',coalesce(c.earned,e.earned),'topup',coalesce(c.amount,greatest(mr.minimum-e.earned,0)),
      'closed',c.month IS NOT NULL,'first_day',mr.first_day) ORDER BY s.month DESC)
      FROM generate_series((SELECT date_trunc('month',min(effective_at) AT TIME ZONE 'Europe/Moscow') FROM private.rabota_manager_rules WHERE member_id=v_member),
        date_trunc('month',v_today::timestamp),interval '1 month') s(month)
      CROSS JOIN LATERAL private.rabota_manager_month_rule(v_member,s.month::date) mr
      CROSS JOIN LATERAL (SELECT private.rabota_manager_month_earned(v_member,s.month::date) AS earned) e
      LEFT JOIN private.rabota_manager_months c ON c.member_id=v_member AND c.month=s.month::date),'[]'::jsonb));
END $$;

CREATE FUNCTION private.rabota_manager_save(p_member uuid,p_revision integer,p_values jsonb,p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=auth.uid(); v_current integer; v_existing private.rabota_manager_rules%ROWTYPE;
  v_t1 numeric; v_t2 numeric; v_f1 numeric; v_f2 numeric; v_f3 numeric; v_min numeric; v_day numeric;
BEGIN
  IF v_actor IS NULL OR private.rabota_my_role() IS DISTINCT FROM 'owner' THEN RAISE EXCEPTION 'Только владелец' USING ERRCODE='42501'; END IF;
  IF p_member IS NULL OR p_revision IS NULL OR p_revision<0 OR p_request IS NULL OR
    NOT EXISTS(SELECT 1 FROM public.rabota_members WHERE user_id=p_member AND role='manager' AND active)
    OR jsonb_typeof(p_values) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Некорректные условия' USING ERRCODE='22023'; END IF;
  v_t1:=(p_values->>'threshold1')::numeric; v_t2:=(p_values->>'threshold2')::numeric;
  v_f1:=(p_values->>'fee1')::numeric; v_f2:=(p_values->>'fee2')::numeric; v_f3:=(p_values->>'fee3')::numeric;
  v_min:=(p_values->>'minimum')::numeric; v_day:=(p_values->>'first_day')::numeric;
  IF v_t1 IS NULL OR v_t2 IS NULL OR v_f1 IS NULL OR v_f2 IS NULL OR v_f3 IS NULL OR v_min IS NULL OR v_day IS NULL
    OR v_t1<=0 OR v_t2<=v_t1 OR v_t2>10000000 OR least(v_f1,v_f2,v_f3,v_min)<0 OR greatest(v_f1,v_f2,v_f3,v_min)>10000000
    OR v_day NOT BETWEEN 1 AND 28 OR v_day<>trunc(v_day)
    OR EXISTS(SELECT 1 FROM unnest(ARRAY[v_t1,v_t2,v_f1,v_f2,v_f3,v_min]) n WHERE n<>round(n,2)) THEN
    RAISE EXCEPTION 'Проверьте суммы, пороги и дату выплаты' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(74005205,1);
  SELECT * INTO v_existing FROM private.rabota_manager_rules WHERE request_id=p_request;
  IF FOUND THEN
    IF v_existing.member_id<>p_member OR v_existing.changed_by IS DISTINCT FROM v_actor OR v_existing.revision<>p_revision+1
      OR (v_existing.threshold1,v_existing.threshold2,v_existing.fee1,v_existing.fee2,v_existing.fee3,v_existing.minimum,v_existing.first_day)
      IS DISTINCT FROM (v_t1,v_t2,v_f1,v_f2,v_f3,v_min,v_day) THEN RAISE EXCEPTION 'Запрос уже использован' USING ERRCODE='22023'; END IF;
  ELSE
    SELECT coalesce(max(revision),0) INTO v_current FROM private.rabota_manager_rules WHERE member_id=p_member;
    IF v_current<>p_revision THEN RAISE EXCEPTION 'Условия изменены. Обновите карточку' USING ERRCODE='40001'; END IF;
    INSERT INTO private.rabota_manager_rules(member_id,revision,threshold1,threshold2,fee1,fee2,fee3,minimum,first_day,request_id,changed_by)
    VALUES(p_member,p_revision+1,v_t1,v_t2,v_f1,v_f2,v_f3,v_min,v_day::integer,p_request,v_actor);
  END IF;
  RETURN private.rabota_manager_snapshot(p_member);
END $$;

CREATE FUNCTION private.rabota_manager_payout(p_member uuid,p_amount numeric,p_method text,p_note text,p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=auth.uid(); t record; f public.rabota_finance_operations%ROWTYPE; v_note text:=btrim(p_note);
BEGIN
  IF v_actor IS NULL OR private.rabota_my_role() IS DISTINCT FROM 'owner' THEN RAISE EXCEPTION 'Только владелец' USING ERRCODE='42501'; END IF;
  IF p_member IS NULL OR p_request IS NULL OR p_amount IS NULL OR p_amount<=0 OR p_amount>10000000 OR p_amount<>round(p_amount,2)
    OR p_method IS NULL OR p_method NOT IN ('cash','card') OR v_note IS NULL OR length(v_note) NOT BETWEEN 1 AND 240
    OR NOT EXISTS(SELECT 1 FROM private.rabota_manager_rules WHERE member_id=p_member) THEN
    RAISE EXCEPTION 'Проверьте выплату' USING ERRCODE='23514'; END IF;
  PERFORM pg_advisory_xact_lock(74005205,1);
  PERFORM private.rabota_manager_close_months();
  SELECT * INTO f FROM public.rabota_finance_operations WHERE request_id=p_request;
  IF FOUND THEN
    IF f.kind<>'manager_payout' OR f.master_user_id IS DISTINCT FROM p_member OR f.created_by IS DISTINCT FROM v_actor
      OR f.amount IS DISTINCT FROM p_amount OR f.payment_method IS DISTINCT FROM p_method OR f.note IS DISTINCT FROM v_note THEN
      RAISE EXCEPTION 'Запрос уже использован' USING ERRCODE='23514'; END IF;
  ELSE
    SELECT * INTO t FROM private.rabota_manager_totals(p_member);
    IF p_amount>greatest(t.earned-t.paid,0) THEN RAISE EXCEPTION 'Сумма больше задолженности' USING ERRCODE='23514'; END IF;
    INSERT INTO public.rabota_finance_operations(kind,amount,master_user_id,note,created_by,payment_method,request_id)
      VALUES('manager_payout',p_amount,p_member,v_note,v_actor,p_method,p_request) RETURNING * INTO f;
  END IF;
  SELECT * INTO t FROM private.rabota_manager_totals(p_member);
  RETURN jsonb_build_object('id',f.id,'amount',f.amount,'due',greatest(t.earned-t.paid,0),'overpaid',greatest(t.paid-t.earned,0));
END $$;

REVOKE ALL ON FUNCTION private.rabota_manager_creator_guard(),private.rabota_manager_capture_order(),
  private.rabota_manager_capture_refund(),private.rabota_manager_month_rule(uuid,date),
  private.rabota_manager_month_earned(uuid,date),private.rabota_manager_close_months(),
  private.rabota_manager_totals(uuid),private.rabota_manager_costs(),private.rabota_manager_snapshot(uuid),
  private.rabota_manager_save(uuid,integer,jsonb,uuid),private.rabota_manager_payout(uuid,numeric,text,text,uuid)
FROM PUBLIC,anon,authenticated,service_role;
-- Parsed SQL wrappers keep the definer implementations in the non-exposed schema.
GRANT EXECUTE ON FUNCTION private.rabota_manager_snapshot(uuid),private.rabota_manager_save(uuid,integer,jsonb,uuid),
  private.rabota_manager_payout(uuid,numeric,text,text,uuid) TO authenticated;
CREATE FUNCTION public.rabota_manager_payroll_v1(p_member uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' RETURN private.rabota_manager_snapshot(p_member);
CREATE FUNCTION public.rabota_manager_payroll_save_v1(p_member uuid,p_revision integer,p_values jsonb,p_request uuid) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' RETURN private.rabota_manager_save(p_member,p_revision,p_values,p_request);
CREATE FUNCTION public.rabota_manager_payroll_payout_v1(p_member uuid,p_amount numeric,p_method text,p_note text,p_request uuid) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' RETURN private.rabota_manager_payout(p_member,p_amount,p_method,p_note,p_request);
REVOKE ALL ON FUNCTION public.rabota_manager_payroll_v1(uuid),public.rabota_manager_payroll_save_v1(uuid,integer,jsonb,uuid),
  public.rabota_manager_payroll_payout_v1(uuid,numeric,text,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rabota_manager_payroll_v1(uuid),public.rabota_manager_payroll_save_v1(uuid,integer,jsonb,uuid),
  public.rabota_manager_payroll_payout_v1(uuid,numeric,text,text,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION private.rabota_accounting_payouts_v1(p_activated_at timestamptz)
RETURNS TABLE(id uuid,order_id uuid,amount numeric,payment_method text,created_at timestamptz,note text)
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT f.id,f.order_id,coalesce(r.credited_amount,f.amount),f.payment_method,f.created_at,f.note
  FROM public.rabota_finance_operations f LEFT JOIN private.rabota_payroll_payout_review_v3 r ON r.operation_id=f.id
  WHERE f.voided_at IS NULL AND (
    f.kind='manager_payout' OR (f.kind IN ('raul_payout','timur_payout') AND
      (r.credited_amount>0 OR (r.operation_id IS NULL AND f.kind='raul_payout' AND f.created_at>=p_activated_at))))
$$;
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
      SELECT jsonb_agg(to_jsonb(r) || jsonb_build_object('travel_amount',o.travel_amount)
                       ORDER BY r.occurred_at DESC NULLS LAST,r.order_id)
      FROM private.rabota_accounting_receipts_v1(CASE WHEN v_role='owner' THEN NULL::uuid ELSE v_actor END) r
      JOIN public.rabota_orders o ON o.id=r.order_id
    ),'[]'::jsonb),'accounting_refunds',coalesce((
      SELECT jsonb_agg(jsonb_build_object('order_id',r.order_id,'amount',r.amount,'refunded_at',r.refunded_at,
                                          'travel_amount',o.travel_amount)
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
  END IF;
  IF v_role<>'owner' AND (v_role<>'master' OR v_actor<>v_policy.master_user_id) THEN
    RETURN jsonb_build_object('version',3,'state','not_applicable','activated_at',v_policy.activated_at)
      || v_accounting;
  END IF;
  RETURN (
    SELECT jsonb_build_object(
      'version',3,'state','active','master_id',v_policy.master_user_id,'activated_at',v_policy.activated_at,
      'earned',t.earned,'paid',t.paid,'due',greatest(t.earned-t.paid,0),
      'balance',t.earned-t.paid,'overpaid',greatest(t.paid-t.earned,0),
      'travel_earned',travel.earned,'travel_events',travel.events,
      'orders',coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'order_id',e.order_id,'earned_amount',e.earned_amount,'paid_amount',e.paid_amount,
          'company_share',e.company_share,'earned_at',e.earned_at,'rule_version',e.rule_version
        ) ORDER BY e.earned_at DESC,e.order_id)
        FROM private.rabota_payroll_earnings_v3 e
        WHERE e.master_user_id=v_policy.master_user_id
          AND NOT EXISTS(SELECT 1 FROM private.rabota_payroll_cutover_holds_v3 h
                         WHERE h.order_id=e.order_id AND h.payroll_on_hold)
          AND NOT EXISTS(SELECT 1 FROM private.rabota_payroll_refunds_v3 r WHERE r.order_id=e.order_id)
      ),'[]'::jsonb),
      'payouts',coalesce((
        SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at DESC,p.id)
        FROM private.rabota_payroll_operations_v3(v_policy.master_user_id,v_policy.activated_at) p
      ),'[]'::jsonb),
      'refunds',coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'order_id',r.order_id,'amount',r.amount,'refunded_at',r.refunded_at,
          'earned_reversed',e.earned_amount,'earned_at',e.earned_at
        ) ORDER BY r.refunded_at DESC,r.order_id)
        FROM private.rabota_payroll_refunds_v3 r
        JOIN private.rabota_payroll_earnings_v3 e ON e.order_id=r.order_id
        WHERE e.master_user_id=v_policy.master_user_id
      ),'[]'::jsonb),
      'holds',CASE WHEN v_role='owner' THEN coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'order_id',h.order_id,'order_number',o.order_number,
          'payroll_on_hold',h.payroll_on_hold,'cash_on_hold',h.cash_on_hold,
          'reason',h.reason,
          'earned_amount',CASE WHEN h.payroll_on_hold THEN e.earned_amount END,
          'credited_amount',CASE WHEN h.payroll_on_hold THEN coalesce((
            SELECT sum((r.allocations->>(h.order_id::text))::numeric)
            FROM private.rabota_payroll_payout_review_v3 r
            JOIN public.rabota_finance_operations f ON f.id=r.operation_id
            WHERE f.master_user_id=v_policy.master_user_id AND f.voided_at IS NULL
              AND f.kind IN ('raul_payout','timur_payout')
          ),0) END,
          'linked_recorded_amount',CASE WHEN h.payroll_on_hold THEN coalesce((
            SELECT sum(f.amount) FROM public.rabota_finance_operations f
            WHERE f.order_id=h.order_id AND f.master_user_id=v_policy.master_user_id
              AND f.voided_at IS NULL AND f.kind IN ('raul_payout','timur_payout')
          ),0) END,
          'payment_amount',CASE WHEN h.cash_on_hold THEN e.paid_amount END
        ) ORDER BY e.earned_at DESC,h.order_id)
        FROM private.rabota_payroll_cutover_holds_v3 h
        JOIN private.rabota_payroll_earnings_v3 e ON e.order_id=h.order_id
        JOIN public.rabota_orders o ON o.id=h.order_id
        WHERE e.master_user_id=v_policy.master_user_id
      ),'[]'::jsonb) ELSE '[]'::jsonb END
    )
    || v_accounting
    FROM private.rabota_payroll_totals_v3(v_policy.master_user_id,v_policy.activated_at) t
    CROSS JOIN LATERAL (
      SELECT coalesce(sum(e.delta),0) AS earned,coalesce(jsonb_agg(jsonb_build_object(
        'id',e.id,'order_id',e.order_id,'order_number',e.order_number,'delta',e.delta,'occurred_at',e.occurred_at
      ) ORDER BY e.occurred_at DESC,e.id),'[]'::jsonb) AS events
      FROM private.rabota_payroll_travel_events e WHERE e.master_user_id=v_policy.master_user_id
    ) travel
  );
END;
$snapshot$;
CREATE OR REPLACE FUNCTION private.rabota_staff_payroll_view(p_member_id uuid, p_history boolean)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $payroll$
DECLARE
  employee public.rabota_members%ROWTYPE;
  terms jsonb;
  history jsonb;
BEGIN
  IF auth.uid() IS NULL OR (SELECT private.rabota_my_role()) IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Зарплата сотрудников доступна владельцу' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO employee FROM public.rabota_members
    WHERE user_id = p_member_id AND role IN ('master','manager','owner');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Сотрудник не найден' USING ERRCODE = 'P0002';
  END IF;
  SELECT jsonb_build_object('rate_percent',rate * 100,'bonus',bonus,'activated_at',activated_at)
    INTO terms FROM private.rabota_payroll_policy_v3 WHERE master_user_id = p_member_id;

  -- The configured employee uses the canonical v3 snapshot, which also
  -- accounts for adjustments, holds and reviewed legacy payouts.
  IF p_history AND terms IS NULL THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id',f.id,'amount',f.amount,'payment_method',f.payment_method,'created_at',f.created_at,
      'note',f.note,'voided_at',f.voided_at
    ) ORDER BY f.created_at DESC,f.id),'[]'::jsonb)
    INTO history FROM public.rabota_finance_operations f
    WHERE f.master_user_id = p_member_id AND f.kind IN ('raul_payout','timur_payout');
  END IF;

  RETURN jsonb_build_object(
    'employee_id',employee.user_id,'employee_role',employee.role,
    'employee_name',coalesce(nullif(btrim(employee.full_name),''),nullif(btrim(employee.master_name),''),
      CASE employee.role WHEN 'master' THEN 'Мастер' WHEN 'owner' THEN 'Владелец' ELSE 'Менеджер' END),
    'active_master',employee.active AND employee.role = 'master','terms',terms,'payouts',history
  );
END;
$payroll$;

-- At 00:05 Moscow time the ended month becomes immutable. No automatic transfer of money.
-- Disposable test clusters need not install pg_cron; production release must verify the job.
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_cron') THEN
    EXECUTE 'SELECT cron.schedule(''rabota-manager-month-close'', ''5 21 * * *'', ''SELECT private.rabota_manager_close_months()'')';
  END IF;
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
