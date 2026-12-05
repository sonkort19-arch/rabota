-- Additive, staged helper role. No employee, invitation or historical financial event is created.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
ALTER TABLE public.rabota_members DROP CONSTRAINT rabota_members_role_check;
ALTER TABLE public.rabota_members ADD CONSTRAINT rabota_members_role_check CHECK(role IN ('owner','manager','master','helper'));
ALTER TABLE private.rabota_staff_invitations DROP CONSTRAINT rabota_staff_invitations_role_check;
ALTER TABLE private.rabota_staff_invitations ADD CONSTRAINT rabota_staff_invitations_role_check CHECK(role IN ('manager','master','helper'));
ALTER TABLE public.rabota_module_visibility DROP CONSTRAINT rabota_module_visibility_valid_modules;
ALTER TABLE public.rabota_module_visibility ADD CONSTRAINT rabota_module_visibility_valid_modules CHECK(
  coalesce(array_ndims(hidden_modules),1)=1 AND array_position(hidden_modules,NULL) IS NULL
  AND cardinality(hidden_modules)<=8 AND hidden_modules <@ ARRAY['home','leads','orders','clients','payments','reports','settings','salary']);
CREATE OR REPLACE FUNCTION private.rabota_staff_allowed_modules(p_role text, p_shown boolean)
RETURNS text[]
LANGUAGE sql IMMUTABLE
SET search_path = ''
RETURN CASE p_role
  WHEN 'manager' THEN CASE WHEN p_shown THEN ARRAY['expenses','payments','reports','growth','ai']
    ELSE ARRAY['home','leads','orders','clients','settings'] END
  WHEN 'master' THEN CASE WHEN p_shown THEN ARRAY['home','leads','clients','expenses','growth','ai']
    ELSE ARRAY['orders','payments','reports','settings'] END
  WHEN 'helper' THEN CASE WHEN p_shown THEN ARRAY[]::text[] ELSE ARRAY['home','orders','salary','settings'] END
  ELSE ARRAY[]::text[]
END;
CREATE OR REPLACE FUNCTION private.rabota_staff_validate_role(p_role text)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
BEGIN
  IF p_role IS NULL OR p_role NOT IN ('manager','master','helper') THEN
    RAISE EXCEPTION 'Выберите должность сотрудника' USING ERRCODE = '22023';
  END IF;
END;
$$;

-- Fail closed for all older role-aware RPCs and RLS. Helpers are not managers or masters;
-- only their explicitly scoped RPCs below grant business access.
CREATE OR REPLACE FUNCTION private.rabota_my_role()
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT member.role
  FROM public.rabota_members AS member
  WHERE member.user_id = (SELECT auth.uid()) AND member.active AND member.role IN ('owner','manager','master')
    AND member.blocked_at IS NULL AND member.archived_at IS NULL
    AND private.rabota_staff_session_valid(member.staff_sessions_revoked_at)
$function$;
CREATE FUNCTION private.rabota_helper_actor() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT m.user_id FROM public.rabota_members m
 WHERE m.user_id=auth.uid() AND m.role='helper' AND m.active
   AND m.blocked_at IS NULL AND m.archived_at IS NULL
   AND private.rabota_staff_session_valid(m.staff_sessions_revoked_at)
$$;
REVOKE ALL ON FUNCTION private.rabota_helper_actor() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_helper_actor() TO authenticated;
ALTER POLICY rabota_staff_session_scope ON public.rabota_members
 USING ((SELECT private.rabota_my_role())='owner' OR (user_id=(SELECT auth.uid()) AND
   (NOT active OR (SELECT private.rabota_my_role()) IS NOT NULL OR user_id=(SELECT private.rabota_helper_actor()))))
 WITH CHECK ((SELECT private.rabota_my_role())='owner' OR (user_id=(SELECT auth.uid()) AND
   (NOT active OR (SELECT private.rabota_my_role()) IS NOT NULL OR user_id=(SELECT private.rabota_helper_actor()))));

-- Role changes involving activated helpers would reinterpret assignments and ledgers.
-- Invite or approve a new account instead. Blocking/archiving does not erase its balance.
CREATE FUNCTION private.rabota_helper_role_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF OLD.activated_at IS NOT NULL AND NEW.role IS DISTINCT FROM OLD.role
    AND (OLD.role='helper' OR NEW.role='helper') THEN
   RAISE EXCEPTION 'Роль помощника назначается при подключении нового сотрудника' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rabota_helper_role_guard BEFORE UPDATE OF role ON public.rabota_members
 FOR EACH ROW EXECUTE FUNCTION private.rabota_helper_role_guard();
REVOKE ALL ON FUNCTION private.rabota_helper_role_guard() FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE private.rabota_helper_assignments(
 order_id uuid PRIMARY KEY REFERENCES public.rabota_orders(id) ON DELETE CASCADE,
 helper_id uuid REFERENCES public.rabota_members(user_id),
 master_id uuid NOT NULL REFERENCES public.rabota_members(user_id),
 revision integer NOT NULL CHECK(revision>0),
 confirmed boolean NOT NULL DEFAULT false,
 reported_at timestamptz,
 confirmed_by uuid,
 confirmed_at timestamptz,
 changed_by uuid NOT NULL,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((confirmed AND helper_id IS NOT NULL AND confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL)
   OR (NOT confirmed AND confirmed_by IS NULL AND confirmed_at IS NULL))
);
CREATE INDEX rabota_helper_assignments_employee ON private.rabota_helper_assignments(helper_id);
ALTER TABLE private.rabota_helper_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_helper_assignments FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE private.rabota_payroll_earnings_v3 ADD COLUMN helper_id uuid REFERENCES public.rabota_members(user_id),
 ADD COLUMN helper_amount numeric(12,2) NOT NULL DEFAULT 0;
ALTER TABLE private.rabota_payroll_earnings_v3 ADD CONSTRAINT rabota_helper_earnings_amount CHECK(
 (helper_id IS NULL AND helper_amount=0) OR (helper_id IS NOT NULL AND helper_amount=1500 AND rule_version<>'legacy_verified'));
ALTER TABLE private.rabota_payroll_earnings_v3 DROP CONSTRAINT rabota_payroll_earnings_v3_check1;
ALTER TABLE private.rabota_payroll_earnings_v3 ADD CONSTRAINT rabota_payroll_earnings_v3_check1
 CHECK(rule_version='legacy_verified' OR company_share=paid_amount-earned_amount-helper_amount);
CREATE INDEX rabota_helper_earnings_employee ON private.rabota_payroll_earnings_v3(helper_id) WHERE helper_id IS NOT NULL;
ALTER TABLE public.rabota_finance_operations DROP CONSTRAINT rabota_finance_operations_kind_check;
ALTER TABLE public.rabota_finance_operations ADD CONSTRAINT rabota_finance_operations_kind_check
 CHECK(kind IN ('raul_payout','timur_payout','expense','manager_payout','helper_payout'));

CREATE FUNCTION private.rabota_helper_finance_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF OLD.kind='helper_payout' OR (TG_OP='UPDATE' AND NEW.kind='helper_payout') THEN
   RAISE EXCEPTION 'Выплата помощнику защищена от отмены без сверки' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rabota_helper_finance_guard BEFORE UPDATE OR DELETE ON public.rabota_finance_operations
 FOR EACH ROW EXECUTE FUNCTION private.rabota_helper_finance_guard();
REVOKE ALL ON FUNCTION private.rabota_helper_finance_guard() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.rabota_helper_can_use(p_module text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT private.rabota_helper_actor() IS NOT NULL AND p_module IN ('home','orders','salary','settings')
 AND NOT EXISTS(SELECT 1 FROM public.rabota_module_visibility v
 WHERE v.user_id=auth.uid() AND p_module=ANY(v.hidden_modules))
$$;
CREATE FUNCTION private.rabota_helper_access() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF private.rabota_helper_actor() IS NULL THEN RAISE EXCEPTION 'Нет доступа' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('employee_id',auth.uid(),'hidden_modules',coalesce(
 (SELECT hidden_modules FROM public.rabota_module_visibility WHERE user_id=auth.uid()),ARRAY[]::text[]));
END $$;
CREATE FUNCTION private.rabota_helper_ready() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(private.rabota_my_role() IN ('owner','manager','master'),false)
$$;

-- The management API authorizes the actual assigned master, and respects hidden Orders.
CREATE FUNCTION private.rabota_helper_order_allowed(p_order uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.rabota_orders o WHERE o.id=p_order AND
  (private.rabota_my_role()='owner' OR
   (private.rabota_my_role()='manager' OR (private.rabota_my_role()='master' AND o.assigned_user_id=auth.uid()))
   AND NOT EXISTS(SELECT 1 FROM public.rabota_module_visibility v WHERE v.user_id=auth.uid() AND 'orders'=ANY(v.hidden_modules))))
$$;
CREATE FUNCTION private.rabota_helper_order_controls(p_order uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.rabota_orders%rowtype; a private.rabota_helper_assignments%rowtype; r text:=private.rabota_my_role(); canonical uuid;
BEGIN
 IF NOT private.rabota_helper_order_allowed(p_order) THEN RAISE EXCEPTION 'Нет доступа к заказу' USING ERRCODE='42501'; END IF;
 SELECT * INTO o FROM public.rabota_orders WHERE id=p_order;
 SELECT * INTO a FROM private.rabota_helper_assignments WHERE order_id=p_order;
 SELECT master_user_id INTO canonical FROM private.rabota_payroll_policy_v3;
 RETURN jsonb_build_object('order_id',o.id,'revision',coalesce(a.revision,0),'helper_id',a.helper_id,
  'helper_name',(SELECT coalesce(full_name,'Помощник') FROM public.rabota_members WHERE user_id=a.helper_id),
  'confirmed',coalesce(a.confirmed,false),'reported',a.reported_at IS NOT NULL,
  'can_assign',r IN ('owner','manager') AND NOT o.paid AND o.status<>'Отменён' AND o.assigned_user_id=canonical,
  'can_confirm',r IN ('owner','master') AND NOT o.paid AND o.status IN ('В работе','Выполнен') AND a.helper_id IS NOT NULL
    AND o.assigned_user_id=canonical AND a.master_id=o.assigned_user_id,
  'can_remove',r IN ('owner','manager','master') AND NOT o.paid AND a.helper_id IS NOT NULL,
  'helpers',CASE WHEN r IN ('owner','manager') THEN coalesce((SELECT jsonb_agg(
    jsonb_build_object('id',m.user_id,'name',coalesce(m.full_name,'Помощник')) ORDER BY m.full_name,m.user_id)
    FROM public.rabota_members m WHERE m.role='helper' AND m.active AND m.blocked_at IS NULL AND m.archived_at IS NULL),'[]'::jsonb)
    ELSE '[]'::jsonb END);
END $$;
CREATE FUNCTION private.rabota_helper_order_change(p_order uuid,p_revision integer,p_action text,p_helper uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.rabota_orders%rowtype; a private.rabota_helper_assignments%rowtype; r text:=private.rabota_my_role(); canonical uuid;
BEGIN
 IF NOT private.rabota_helper_order_allowed(p_order) THEN RAISE EXCEPTION 'Нет доступа к заказу' USING ERRCODE='42501'; END IF;
 SELECT * INTO o FROM public.rabota_orders WHERE id=p_order FOR UPDATE;
 IF NOT FOUND OR o.paid OR NOT private.rabota_helper_order_allowed(p_order) THEN
  RAISE EXCEPTION 'Оплаченный или недоступный заказ нельзя менять' USING ERRCODE='23514';
 END IF;
 SELECT * INTO a FROM private.rabota_helper_assignments WHERE order_id=p_order FOR UPDATE;
 IF p_revision IS DISTINCT FROM coalesce(a.revision,0) THEN RAISE EXCEPTION 'Назначение изменилось. Обновите заказ.' USING ERRCODE='40001'; END IF;
 SELECT master_user_id INTO canonical FROM private.rabota_payroll_policy_v3;
 IF p_action='assign' THEN
  IF r NOT IN ('owner','manager') OR canonical IS NULL OR o.assigned_user_id IS DISTINCT FROM canonical
    OR o.status='Отменён' OR NOT EXISTS(SELECT 1 FROM public.rabota_members
      WHERE user_id=p_helper AND role='helper' AND active AND blocked_at IS NULL AND archived_at IS NULL)
    OR NOT EXISTS(SELECT 1 FROM private.rabota_payroll_policy_v3 WHERE bonus>=1500) THEN
   RAISE EXCEPTION 'Назначение помощника недоступно для этого заказа' USING ERRCODE='23514';
  END IF;
  INSERT INTO private.rabota_helper_assignments(order_id,helper_id,master_id,revision,changed_by)
   VALUES(p_order,p_helper,canonical,1,auth.uid())
   ON CONFLICT(order_id) DO UPDATE SET helper_id=excluded.helper_id,master_id=excluded.master_id,
    revision=rabota_helper_assignments.revision+1,confirmed=false,reported_at=NULL,confirmed_by=NULL,confirmed_at=NULL,
    changed_by=auth.uid(),changed_at=clock_timestamp();
 ELSIF p_action='confirm' THEN
  IF r NOT IN ('owner','master') OR a.helper_id IS NULL OR o.status NOT IN ('В работе','Выполнен')
   OR o.assigned_user_id IS DISTINCT FROM canonical OR a.master_id IS DISTINCT FROM canonical THEN
   RAISE EXCEPTION 'Подтверждение участия недоступно' USING ERRCODE='42501';
  END IF;
  UPDATE private.rabota_helper_assignments SET confirmed=true,confirmed_by=auth.uid(),confirmed_at=clock_timestamp(),
   revision=revision+1,changed_by=auth.uid(),changed_at=clock_timestamp() WHERE order_id=p_order;
 ELSIF p_action='remove' THEN
  IF a.helper_id IS NULL THEN RAISE EXCEPTION 'Нет назначенного помощника' USING ERRCODE='23514'; END IF;
  UPDATE private.rabota_helper_assignments SET helper_id=NULL,confirmed=false,reported_at=NULL,confirmed_by=NULL,confirmed_at=NULL,
   revision=revision+1,changed_by=auth.uid(),changed_at=clock_timestamp() WHERE order_id=p_order;
 ELSE RAISE EXCEPTION 'Неизвестное действие' USING ERRCODE='22023'; END IF;
 RETURN private.rabota_helper_order_controls(p_order);
END $$;
CREATE FUNCTION private.rabota_helper_orders() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT (private.rabota_helper_can_use('orders') OR private.rabota_helper_can_use('home')) THEN
  RAISE EXCEPTION 'Нет доступа к расписанию' USING ERRCODE='42501';
 END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',o.id,'number',o.order_number,
  'date',o.appointment_date,'time',o.appointment_time,'status',o.status,'address',o.address,
  'radiators',o.radiators,'floor_loops',o.floor_loops,'radiator_type',o.radiator_type,
  'master',o.master,'confirmed',a.confirmed,'reported',a.reported_at IS NOT NULL,'paid',o.paid,'changed_at',greatest(a.changed_at,o.updated_at))
  ORDER BY o.appointment_date,o.appointment_time,o.id)
  FROM private.rabota_helper_assignments a JOIN public.rabota_orders o ON o.id=a.order_id
  WHERE a.helper_id=auth.uid() AND a.master_id=o.assigned_user_id
  AND (private.rabota_helper_can_use('orders') OR o.appointment_date=(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date)),'[]'::jsonb);
END $$;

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
  IF NEW.assigned_user_id=v_policy.master_user_id THEN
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
-- If a refund occurs after a payout, the negative balance remains as an overpayment;
-- serialize refunds and payouts so the same committed balance cannot be spent twice.
CREATE FUNCTION private.rabota_helper_refund_lock() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM private.rabota_payroll_earnings_v3 WHERE order_id=NEW.order_id AND helper_id IS NOT NULL) THEN
  PERFORM pg_advisory_xact_lock(74005206,1);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rabota_helper_refund_lock BEFORE INSERT ON private.rabota_payroll_refunds_v3
 FOR EACH ROW EXECUTE FUNCTION private.rabota_helper_refund_lock();
REVOKE ALL ON FUNCTION private.rabota_helper_refund_lock() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.rabota_helper_totals(p_member uuid) RETURNS TABLE(earned numeric,paid numeric)
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT coalesce((SELECT sum(e.helper_amount) FROM private.rabota_payroll_earnings_v3 e WHERE e.helper_id=p_member
  AND NOT EXISTS(SELECT 1 FROM private.rabota_payroll_refunds_v3 r WHERE r.order_id=e.order_id)),0),
 coalesce((SELECT sum(f.amount) FROM public.rabota_finance_operations f WHERE f.kind='helper_payout'
  AND f.master_user_id=p_member AND f.voided_at IS NULL),0)
$$;
CREATE FUNCTION private.rabota_helper_payroll(p_member uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_member uuid:=coalesce(p_member,auth.uid()); t record; m public.rabota_members%rowtype;
BEGIN
 IF private.rabota_my_role() IS DISTINCT FROM 'owner' AND
  NOT (coalesce(private.rabota_helper_actor()=v_member,false) AND private.rabota_helper_can_use('salary')) THEN
  RAISE EXCEPTION 'Нет доступа к зарплате' USING ERRCODE='42501';
 END IF;
 SELECT * INTO m FROM public.rabota_members WHERE user_id=v_member AND role='helper';
 IF NOT FOUND THEN RAISE EXCEPTION 'Помощник не найден' USING ERRCODE='22023'; END IF;
 SELECT * INTO t FROM private.rabota_helper_totals(v_member);
 RETURN jsonb_build_object('employee_id',m.user_id,'employee_name',coalesce(m.full_name,'Помощник'),
  'fee',1500,'today',(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date,
  'earned',t.earned,'paid',t.paid,'due',greatest(t.earned-t.paid,0),'overpaid',greatest(t.paid-t.earned,0),
  'accruals',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.occurred_at DESC,x.id) FROM (
    SELECT e.order_id::text||':order' AS id,e.order_id,o.order_number,'order'::text kind,e.helper_amount amount,e.earned_at occurred_at
    FROM private.rabota_payroll_earnings_v3 e JOIN public.rabota_orders o ON o.id=e.order_id WHERE e.helper_id=v_member
    UNION ALL SELECT e.order_id::text||':refund',e.order_id,o.order_number,'refund',-e.helper_amount,r.refunded_at
    FROM private.rabota_payroll_earnings_v3 e JOIN public.rabota_orders o ON o.id=e.order_id
    JOIN private.rabota_payroll_refunds_v3 r ON r.order_id=e.order_id WHERE e.helper_id=v_member
  ) x),'[]'::jsonb),
  'payouts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',f.id,'amount',f.amount,'method',f.payment_method,
    'occurred_at',f.created_at,'note',f.note) ORDER BY f.created_at DESC,f.id) FROM public.rabota_finance_operations f
    WHERE f.kind='helper_payout' AND f.master_user_id=v_member AND f.voided_at IS NULL),'[]'::jsonb));
END $$;
CREATE FUNCTION private.rabota_helper_payout(p_member uuid,p_amount numeric,p_method text,p_note text,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE f public.rabota_finance_operations%rowtype; t record; memo text:=btrim(coalesce(p_note,''));
BEGIN
 IF private.rabota_my_role() IS DISTINCT FROM 'owner' THEN RAISE EXCEPTION 'Только владелец' USING ERRCODE='42501'; END IF;
 IF p_member IS NULL OR p_request IS NULL OR p_amount IS NULL OR p_amount<=0 OR p_amount>10000000
  OR p_amount<>round(p_amount,2) OR p_method IS NULL OR p_method NOT IN ('cash','card') OR length(memo) NOT BETWEEN 1 AND 240
  OR NOT EXISTS(SELECT 1 FROM public.rabota_members WHERE user_id=p_member AND role='helper') THEN
  RAISE EXCEPTION 'Некорректная выплата' USING ERRCODE='23514';
 END IF;
 PERFORM pg_advisory_xact_lock(74005206,1);
 SELECT * INTO f FROM public.rabota_finance_operations WHERE request_id=p_request;
 IF FOUND THEN
  IF f.kind<>'helper_payout' OR f.master_user_id IS DISTINCT FROM p_member OR f.created_by IS DISTINCT FROM auth.uid()
   OR f.amount IS DISTINCT FROM p_amount OR f.payment_method IS DISTINCT FROM p_method OR f.note IS DISTINCT FROM memo
   OR f.voided_at IS NOT NULL THEN RAISE EXCEPTION 'Запрос уже использован' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO t FROM private.rabota_helper_totals(p_member);
  IF p_amount>greatest(t.earned-t.paid,0) THEN RAISE EXCEPTION 'Сумма больше задолженности' USING ERRCODE='23514'; END IF;
  INSERT INTO public.rabota_finance_operations(kind,amount,master_user_id,note,created_by,payment_method,request_id)
   VALUES('helper_payout',p_amount,p_member,memo,auth.uid(),p_method,p_request) RETURNING * INTO f;
 END IF;
 SELECT * INTO t FROM private.rabota_helper_totals(p_member);
 RETURN jsonb_build_object('id',f.id,'amount',f.amount,'due',greatest(t.earned-t.paid,0),'overpaid',greatest(t.paid-t.earned,0));
END $$;
CREATE OR REPLACE FUNCTION private.rabota_accounting_payouts_v1(p_activated_at timestamptz)
RETURNS TABLE(id uuid,order_id uuid,amount numeric,payment_method text,created_at timestamptz,note text)
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT f.id,f.order_id,coalesce(r.credited_amount,f.amount),f.payment_method,f.created_at,f.note
  FROM public.rabota_finance_operations f LEFT JOIN private.rabota_payroll_payout_review_v3 r ON r.operation_id=f.id
  WHERE f.voided_at IS NULL AND (
    f.kind IN ('manager_payout','helper_payout') OR (f.kind IN ('raul_payout','timur_payout') AND
      (r.credited_amount>0 OR (r.operation_id IS NULL AND f.kind='raul_payout' AND f.created_at>=p_activated_at))))
$$;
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
    WHERE user_id = p_member_id AND role IN ('master','manager','owner','helper');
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
      CASE employee.role WHEN 'master' THEN 'Мастер' WHEN 'owner' THEN 'Владелец' WHEN 'helper' THEN 'Помощник' ELSE 'Менеджер' END),
    'active_master',employee.active AND employee.role = 'master','terms',terms,'payouts',history
  );
END;$payroll$;

-- Private functions with explicit role checks are called by invoker-only public RPCs.
REVOKE ALL ON FUNCTION private.rabota_helper_can_use(text),private.rabota_helper_access(),private.rabota_helper_ready(),
 private.rabota_helper_order_allowed(uuid),private.rabota_helper_order_controls(uuid),
 private.rabota_helper_order_change(uuid,integer,text,uuid),private.rabota_helper_orders(),
 private.rabota_helper_totals(uuid),private.rabota_helper_payroll(uuid),private.rabota_helper_payout(uuid,numeric,text,text,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_helper_access(),private.rabota_helper_ready(),
 private.rabota_helper_order_controls(uuid),private.rabota_helper_order_change(uuid,integer,text,uuid),
 private.rabota_helper_orders(),private.rabota_helper_payroll(uuid),private.rabota_helper_payout(uuid,numeric,text,text,uuid) TO authenticated;
CREATE FUNCTION public.rabota_helper_ready_v1() RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
 RETURN private.rabota_helper_ready();
CREATE FUNCTION public.rabota_helper_access_v1() RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
 RETURN private.rabota_helper_access();
CREATE FUNCTION public.rabota_helper_order_v1(p_order uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
 RETURN private.rabota_helper_order_controls(p_order);
CREATE FUNCTION public.rabota_helper_assign_v1(p_order uuid,p_revision integer,p_action text,p_helper uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
 RETURN private.rabota_helper_order_change(p_order,p_revision,p_action,p_helper);
CREATE FUNCTION public.rabota_helper_orders_v1() RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
 RETURN private.rabota_helper_orders();
CREATE FUNCTION public.rabota_helper_payroll_v1(p_member uuid DEFAULT NULL) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
 RETURN private.rabota_helper_payroll(p_member);
CREATE FUNCTION public.rabota_helper_payout_v1(p_member uuid,p_amount numeric,p_method text,p_note text,p_request uuid)
 RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
 RETURN private.rabota_helper_payout(p_member,p_amount,p_method,p_note,p_request);
REVOKE ALL ON FUNCTION public.rabota_helper_ready_v1(),public.rabota_helper_access_v1(),public.rabota_helper_order_v1(uuid),
 public.rabota_helper_assign_v1(uuid,integer,text,uuid),public.rabota_helper_orders_v1(),
 public.rabota_helper_payroll_v1(uuid),public.rabota_helper_payout_v1(uuid,numeric,text,text,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rabota_helper_ready_v1(),public.rabota_helper_access_v1(),public.rabota_helper_order_v1(uuid),
 public.rabota_helper_assign_v1(uuid,integer,text,uuid),public.rabota_helper_orders_v1(),
 public.rabota_helper_payroll_v1(uuid),public.rabota_helper_payout_v1(uuid,numeric,text,text,uuid) TO authenticated;

-- Helper reports participation; only the assigned master/owner may approve it.
CREATE FUNCTION private.rabota_helper_report(p_order uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.rabota_orders%rowtype;
BEGIN
 IF NOT private.rabota_helper_can_use('orders') THEN RAISE EXCEPTION 'Нет доступа' USING ERRCODE='42501'; END IF;
 SELECT * INTO o FROM public.rabota_orders WHERE id=p_order FOR UPDATE;
 IF NOT FOUND OR o.paid OR o.status NOT IN ('В работе','Выполнен') THEN
   RAISE EXCEPTION 'Участие можно отметить во время работы или после выполнения до оплаты' USING ERRCODE='23514';
 END IF;
 UPDATE private.rabota_helper_assignments SET reported_at=coalesce(reported_at,clock_timestamp()),
   revision=revision+CASE WHEN reported_at IS NULL THEN 1 ELSE 0 END
 WHERE order_id=p_order AND helper_id=auth.uid() AND master_id=o.assigned_user_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Нет доступа к заказу' USING ERRCODE='42501'; END IF;
 RETURN true;
END $$;

-- Minimal in-app notices. No names, addresses, prices or phone numbers in notice payloads.
CREATE TABLE private.rabota_helper_notices(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 helper_id uuid NOT NULL REFERENCES public.rabota_members(user_id),
 order_number integer,
 kind text NOT NULL CHECK(kind IN ('assigned','removed','confirmed','changed','payout')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX rabota_helper_notices_employee ON private.rabota_helper_notices(helper_id,created_at DESC);
ALTER TABLE private.rabota_helper_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_helper_notices FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.rabota_helper_notice_assignment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE n integer;
BEGIN
 SELECT order_number INTO n FROM public.rabota_orders WHERE id=NEW.order_id;
 IF TG_OP='UPDATE' AND OLD.helper_id IS NOT NULL AND OLD.helper_id IS DISTINCT FROM NEW.helper_id THEN
  INSERT INTO private.rabota_helper_notices(helper_id,order_number,kind) VALUES(OLD.helper_id,n,'removed');
 END IF;
 IF NEW.helper_id IS NOT NULL THEN
  IF TG_OP='INSERT' OR OLD.helper_id IS DISTINCT FROM NEW.helper_id THEN
   INSERT INTO private.rabota_helper_notices(helper_id,order_number,kind) VALUES(NEW.helper_id,n,'assigned');
  ELSIF NEW.confirmed AND NOT OLD.confirmed THEN
   INSERT INTO private.rabota_helper_notices(helper_id,order_number,kind) VALUES(NEW.helper_id,n,'confirmed');
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rabota_helper_notice_assignment AFTER INSERT OR UPDATE ON private.rabota_helper_assignments
 FOR EACH ROW EXECUTE FUNCTION private.rabota_helper_notice_assignment();
CREATE FUNCTION private.rabota_helper_notice_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF ROW(OLD.appointment_date,OLD.appointment_time,OLD.address,OLD.status,OLD.assigned_user_id)
   IS DISTINCT FROM ROW(NEW.appointment_date,NEW.appointment_time,NEW.address,NEW.status,NEW.assigned_user_id) THEN
  INSERT INTO private.rabota_helper_notices(helper_id,order_number,kind)
   SELECT helper_id,NEW.order_number,'changed' FROM private.rabota_helper_assignments WHERE order_id=NEW.id AND helper_id IS NOT NULL;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rabota_helper_notice_order AFTER UPDATE OF appointment_date,appointment_time,address,status,assigned_user_id
 ON public.rabota_orders FOR EACH ROW EXECUTE FUNCTION private.rabota_helper_notice_order();
CREATE FUNCTION private.rabota_helper_notice_payout() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.kind='helper_payout' THEN
  INSERT INTO private.rabota_helper_notices(helper_id,kind) VALUES(NEW.master_user_id,'payout');
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rabota_helper_notice_payout AFTER INSERT ON public.rabota_finance_operations
 FOR EACH ROW EXECUTE FUNCTION private.rabota_helper_notice_payout();
CREATE FUNCTION private.rabota_helper_notices() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF private.rabota_helper_actor() IS NULL THEN RAISE EXCEPTION 'Нет доступа' USING ERRCODE='42501'; END IF;
 RETURN coalesce((SELECT jsonb_agg(to_jsonb(n) ORDER BY n.created_at DESC,n.id)
 FROM (SELECT id,order_number,kind,created_at FROM private.rabota_helper_notices
   WHERE helper_id=auth.uid() AND ((kind='payout' AND private.rabota_helper_can_use('salary')) OR
   (kind<>'payout' AND (private.rabota_helper_can_use('home') OR private.rabota_helper_can_use('orders'))))
   ORDER BY created_at DESC,id LIMIT 100) n),'[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION private.rabota_helper_report(uuid),private.rabota_helper_notices(),
 private.rabota_helper_notice_assignment(),private.rabota_helper_notice_order(),private.rabota_helper_notice_payout()
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_helper_report(uuid),private.rabota_helper_notices() TO authenticated;
CREATE FUNCTION public.rabota_helper_report_v1(p_order uuid) RETURNS boolean
 LANGUAGE sql SECURITY INVOKER SET search_path='' RETURN private.rabota_helper_report(p_order);
CREATE FUNCTION public.rabota_helper_notices_v1() RETURNS jsonb
 LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' RETURN private.rabota_helper_notices();
REVOKE ALL ON FUNCTION public.rabota_helper_report_v1(uuid),public.rabota_helper_notices_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rabota_helper_report_v1(uuid),public.rabota_helper_notices_v1() TO authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;
