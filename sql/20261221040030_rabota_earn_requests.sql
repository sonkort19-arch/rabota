-- Request and receipt state only. The existing payment action, including
-- both of its finance legs, remains the single source of cash and pay.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';

-- Opt in only after rollout of the compatible client. No automatic grants.
CREATE TABLE private.rabota_earn_enrollment (
  member_id uuid PRIMARY KEY REFERENCES public.rabota_members(user_id),
  approved_by uuid NOT NULL REFERENCES public.rabota_members(user_id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (member_id<>approved_by)
);
CREATE TABLE private.rabota_earn_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL REFERENCES private.rabota_earn_enrollment(member_id),
  created_by uuid NOT NULL REFERENCES public.rabota_members(user_id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  amount bigint NOT NULL CHECK(amount BETWEEN 1 AND 1000000000),
  remaining bigint NOT NULL CHECK(remaining BETWEEN 0 AND amount),
  version integer NOT NULL DEFAULT 1 CHECK(version>0),
  status text NOT NULL CHECK(status IN ('requested','issued','disputed','partial','confirmed','rejected')),
  reason text,
  rejected_at timestamptz,
  rejected_by uuid,
  CHECK ((status='rejected' AND num_nonnulls(reason,rejected_by,rejected_at)=3)
    OR (status<>'rejected' AND num_nonnulls(reason,rejected_by,rejected_at)=0)),
  CHECK (status<>'confirmed' OR remaining=0)
);
CREATE UNIQUE INDEX rabota_earn_one_request ON private.rabota_earn_requests(member_id)
  WHERE status NOT IN ('confirmed','rejected');
CREATE INDEX rabota_earn_by_member ON private.rabota_earn_requests(member_id,created_at DESC);
CREATE TABLE private.rabota_earn_receipts (
  payment_id uuid PRIMARY KEY REFERENCES private.rabota_payment_actions(id),
  parent_id uuid NOT NULL REFERENCES private.rabota_earn_requests(id),
  status text NOT NULL DEFAULT 'issued' CHECK(status IN ('issued','disputed','adjusted','confirmed')),
  responded_at timestamptz,
  responded_by uuid,
  actual bigint CHECK(actual BETWEEN 0 AND 1000000000),
  comment text,
  adjusted_at timestamptz,
  adjusted_by uuid,
  replacement uuid UNIQUE REFERENCES private.rabota_payment_actions(id),
  CHECK ((status='issued' AND num_nonnulls(responded_at,responded_by,actual)=0)
      OR (status<>'issued' AND num_nonnulls(responded_at,responded_by,actual)=3)),
  CHECK ((status IN ('disputed','adjusted'))=(comment IS NOT NULL)),
  CHECK ((status='adjusted' AND num_nonnulls(adjusted_at,adjusted_by)=2 AND (actual>0)=(replacement IS NOT NULL))
    OR (status<>'adjusted' AND num_nonnulls(adjusted_at,adjusted_by,replacement)=0))
);
CREATE UNIQUE INDEX rabota_earn_one_receipt ON private.rabota_earn_receipts(parent_id)
  WHERE status IN ('issued','disputed');
CREATE INDEX rabota_earn_by_request ON private.rabota_earn_receipts(parent_id);
-- The private movement key is not supplied by the caller. A correction can
-- retire only the exact payment protected by this pending command.
CREATE TABLE private.rabota_earn_commands (
  request_id uuid PRIMARY KEY,
  actor uuid NOT NULL,
  member_id uuid NOT NULL REFERENCES private.rabota_earn_enrollment(member_id),
  action text NOT NULL,
  input jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  parent_id uuid REFERENCES private.rabota_earn_requests(id),
  movement_key uuid UNIQUE,
  original uuid REFERENCES private.rabota_payment_actions(id),
  previous jsonb,
  result jsonb
);
ALTER TABLE private.rabota_earn_enrollment ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_earn_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_earn_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_earn_commands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_earn_enrollment,private.rabota_earn_requests,private.rabota_earn_receipts,
  private.rabota_earn_commands FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.rabota_earn_eligible(p_member uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_payments_started() IS NOT NULL AND EXISTS(
  SELECT FROM private.rabota_earn_enrollment e JOIN public.rabota_members m ON m.user_id=e.member_id
  WHERE m.user_id=p_member AND m.role='manager' AND m.active AND m.blocked_at IS NULL AND m.archived_at IS NULL
    AND EXISTS(SELECT FROM private.rabota_manager_rules t WHERE t.member_id=p_member)
    AND private.rabota_in_ledger(private.rabota_rights_for(p_member)||jsonb_build_object('actor',p_member),
      'salary.enabled',p_member,NULL));

CREATE FUNCTION private.rabota_earn_requests_v1(p_member uuid,p_request_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  viewer uuid:=auth.uid();
  role_name text:=private.rabota_my_role();
  enabled boolean;
  due bigint;
  items jsonb;
BEGIN
  IF viewer IS NULL OR role_name IS NULL OR p_member IS NULL OR
    NOT (role_name='owner' OR (role_name='manager' AND viewer=p_member
      AND private.rabota_finance_allowed('salary.enabled',p_member,NULL))) THEN
    RAISE EXCEPTION 'Нет доступа к заявкам этого сотрудника' USING ERRCODE='42501';
  END IF;
  enabled:=private.rabota_earn_eligible(p_member);
  IF NOT enabled THEN
    RETURN jsonb_build_object('member_id',p_member,'enabled',false,'requests','[]'::jsonb);
  END IF;
  SELECT greatest(earned-paid,0)*100 INTO STRICT due FROM private.rabota_manager_totals(p_member);
  SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'id',r.id,'version',r.version,'amount',r.amount,'remaining',r.remaining,'status',r.status,
    'created_at',r.created_at,'reason',r.reason,'rejected_at',r.rejected_at,
    'payments',coalesce((
      SELECT jsonb_agg(jsonb_build_object('id',CASE WHEN role_name='owner' THEN a.id END,'amount',-a.cash-a.card,
        'issued_at',a.recorded_at,'status',t.status,'actual',CASE WHEN t.status<>'confirmed' THEN t.actual END,'comment',t.comment,
        'responded_at',t.responded_at,'adjusted_at',t.adjusted_at)||
        CASE WHEN role_name='owner' THEN jsonb_build_object('cash',-a.cash,'card',-a.card,
          'actual_cash',CASE WHEN t.status='adjusted' THEN coalesce(-b.cash,0) END,
          'actual_card',CASE WHEN t.status='adjusted' THEN coalesce(-b.card,0) END)
        ELSE '{}'::jsonb END ORDER BY a.recorded_at DESC,a.id)
      FROM private.rabota_earn_receipts t
      JOIN private.rabota_payment_actions a ON a.id=t.payment_id AND a.member_id=p_member
      LEFT JOIN private.rabota_payment_actions b ON b.id=t.replacement
      WHERE t.parent_id=r.id
    ),'[]'::jsonb))) ORDER BY r.created_at DESC,r.id),'[]'::jsonb)
  INTO items FROM private.rabota_earn_requests r WHERE r.member_id=p_member;
  RETURN jsonb_build_object('member_id',p_member,'enabled',true,'due',due,'requests',items)
    ||CASE WHEN p_request_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('ok',EXISTS(
      SELECT FROM private.rabota_earn_commands c WHERE c.actor=viewer AND c.member_id=p_member
        AND c.request_id=p_request_id AND c.result IS NOT NULL)) END;
END $$;

CREATE FUNCTION private.rabota_earn_owners(p_kind text,p_ref uuid) RETURNS void
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
  SELECT private.rabota_earn_notify(m.user_id,p_kind,p_ref)
    FROM public.rabota_members m WHERE m.active AND m.role='owner'
      AND m.archived_at IS NULL AND m.blocked_at IS NULL
$$;

-- An old client may pay without a preceding employee request. This path
-- creates exactly one receipt for the whole payment, not one per cash leg.
CREATE FUNCTION private.rabota_earn_issue() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  amount_paid bigint:=-NEW.cash-NEW.card;
  cmd private.rabota_earn_commands%ROWTYPE;
  ref uuid;
BEGIN
  IF NOT EXISTS(SELECT FROM private.rabota_earn_enrollment WHERE member_id=NEW.member_id)
     OR NOT EXISTS(SELECT FROM public.rabota_members WHERE user_id=NEW.member_id AND role='manager') THEN
    RETURN NEW;
  END IF;
  IF NOT private.rabota_earn_eligible(NEW.member_id) OR NEW.actor<>auth.uid()
    OR private.rabota_my_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Для выплаты проверьте доступ сотрудника к зарплате' USING ERRCODE='42501';
  END IF;
  SELECT * INTO cmd FROM private.rabota_earn_commands c
    WHERE c.movement_key=NEW.request_id AND c.member_id=NEW.member_id
      AND c.actor=NEW.actor AND c.result IS NULL;
  IF cmd.action='adjust' AND cmd.original=NEW.replaces THEN RETURN NEW; END IF;
  IF cmd.action='issue' AND cmd.parent_id IS NOT NULL THEN
    UPDATE private.rabota_earn_requests r SET status='issued',remaining=remaining-amount_paid,version=version+1
      WHERE id=cmd.parent_id AND member_id=NEW.member_id AND status IN ('requested','partial')
        AND version=(cmd.input->>'version')::integer AND remaining>=amount_paid
      RETURNING id INTO ref;
    IF NOT FOUND THEN RAISE EXCEPTION 'Проверьте остаток по заявке' USING ERRCODE='PT409'; END IF;
  ELSE
    IF EXISTS(SELECT FROM private.rabota_earn_requests WHERE member_id=NEW.member_id
      AND status NOT IN ('confirmed','rejected')) THEN
      RAISE EXCEPTION 'Есть незакрытая заявка. Откройте её в разделе «Сотрудники»' USING ERRCODE='PT409';
    END IF;
    INSERT INTO private.rabota_earn_requests(member_id,created_by,amount,remaining,status)
      VALUES (NEW.member_id,NEW.actor,amount_paid,0,'issued') RETURNING id INTO ref;
  END IF;
  INSERT INTO private.rabota_earn_receipts(parent_id,payment_id) VALUES(ref,NEW.id);
  PERFORM private.rabota_earn_notify(NEW.member_id,'issued',ref);
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_earn_issue AFTER INSERT ON private.rabota_payment_actions
  FOR EACH ROW WHEN(NEW.kind='payout') EXECUTE FUNCTION private.rabota_earn_issue();

-- An issued or acknowledged payment cannot be rewritten through the generic
-- history UI. Only a fresh, exact reply to the employee's dispute may void it.
CREATE FUNCTION private.rabota_earn_retire_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF EXISTS(SELECT FROM private.rabota_earn_receipts WHERE payment_id=OLD.id OR replacement=OLD.id)
    AND NOT EXISTS(SELECT FROM private.rabota_earn_commands c
      JOIN private.rabota_earn_receipts t ON t.parent_id=c.parent_id AND t.payment_id=c.original
      WHERE c.original=OLD.id AND c.member_id=OLD.member_id AND t.status='disputed'
        AND c.action='adjust' AND c.actor=auth.uid() AND c.result IS NULL AND c.movement_key=NEW.void_request) THEN
    RAISE EXCEPTION 'Исправление доступно только по сообщению сотрудника о расхождении' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_earn_retire_guard BEFORE UPDATE OF voided_at ON private.rabota_payment_actions
  FOR EACH ROW WHEN(OLD.kind='payout') EXECUTE FUNCTION private.rabota_earn_retire_guard();

-- The original one-method payroll RPC cannot bypass the receipt protocol.
-- The existing payment_leg_guard verifies the linked method, actor and sum.
CREATE FUNCTION private.rabota_earn_leg_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF EXISTS(SELECT FROM private.rabota_earn_enrollment WHERE member_id=NEW.master_user_id)
    AND NOT EXISTS(SELECT FROM private.rabota_payment_actions WHERE kind='payout'
      AND member_id=NEW.master_user_id AND (cash_request=NEW.request_id OR card_request=NEW.request_id)) THEN
    RAISE EXCEPTION 'Используйте выплату с подтверждением в разделе «Сотрудники»' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_earn_leg_guard BEFORE INSERT ON public.rabota_finance_operations
  FOR EACH ROW WHEN(NEW.kind='manager_payout') EXECUTE FUNCTION private.rabota_earn_leg_guard();

CREATE FUNCTION private.rabota_earn_action_v1(p_member uuid,p_action text,p_request_id uuid,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE
  actor_id uuid:=auth.uid();
  role_name text;
  s private.rabota_earn_commands%ROWTYPE;
  r private.rabota_earn_requests%ROWTYPE;
  t private.rabota_earn_receipts%ROWTYPE;
  a private.rabota_payment_actions%ROWTYPE;
  receipt jsonb;
  due bigint;
  amount_in bigint;
  in_cash bigint;
  in_card bigint;
  memo text;
  movement uuid;
  active_id uuid;
  fields text[];
  direct boolean;
BEGIN
  IF actor_id IS NULL OR private.rabota_my_role() IS NULL THEN
    RAISE EXCEPTION 'Проверьте доступ' USING ERRCODE='42501';
  END IF;
  IF p_member IS NULL OR p_request_id IS NULL OR p_action IS NULL OR
     p_action NOT IN ('request','issue','reject','confirm','dispute','adjust')
     OR jsonb_typeof(p_data) IS DISTINCT FROM 'object' OR octet_length(p_data::text)>4096 THEN
    RAISE EXCEPTION 'Проверьте данные заявки' USING ERRCODE='22023';
  END IF;
  -- Same ordering as the owner till and manager payroll. Check access again
  -- under the locks so a stale open sheet cannot sign for another employee.
  PERFORM private.rabota_payments_lock();
  PERFORM pg_advisory_xact_lock(74005205,1);
  role_name:=private.rabota_staff_order_or_push_actor();
  IF role_name IS NULL OR NOT (
     (role_name='manager' AND actor_id=p_member AND p_action IN ('request','confirm','dispute'))
     OR (role_name='owner' AND actor_id<>p_member AND p_action IN ('issue','adjust','reject'))
  ) THEN RAISE EXCEPTION 'Эта операция недоступна' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.rabota_members WHERE user_id=p_member FOR UPDATE;
  IF NOT private.rabota_earn_eligible(p_member) THEN
    RAISE EXCEPTION 'Проверьте доступ к выплатам' USING ERRCODE='42501';
  END IF;
  SELECT * INTO s FROM private.rabota_earn_commands WHERE request_id=p_request_id;
  IF FOUND THEN
    IF (s.actor,s.member_id,s.action,s.input) IS DISTINCT FROM (actor_id,p_member,p_action,p_data) THEN
      RAISE EXCEPTION 'Запрос уже использован для другой операции' USING ERRCODE='23505';
    END IF;
    RETURN private.rabota_earn_requests_v1(p_member,p_request_id);
  END IF;
  direct:=p_action='issue' AND NOT p_data?'id';
  fields:=CASE p_action
    WHEN 'request' THEN ARRAY['amount']
    WHEN 'issue' THEN ARRAY['cash','card']
    WHEN 'reject' THEN ARRAY['reason']
    WHEN 'dispute' THEN ARRAY['actual','comment']
    WHEN 'adjust' THEN ARRAY['cash','card']
    ELSE ARRAY[]::text[] END;
  IF NOT direct AND p_action<>'request' THEN fields:=fields||ARRAY['id','version']; END IF;
  IF p_data-fields<>'{}'::jsonb THEN
    RAISE EXCEPTION 'Проверьте поля заявки' USING ERRCODE='22023';
  END IF;
  SELECT * INTO r FROM private.rabota_earn_requests
    WHERE member_id=p_member AND status NOT IN ('confirmed','rejected') FOR UPDATE;
  IF direct OR p_action='request' THEN
    IF FOUND THEN RAISE EXCEPTION 'Сначала закройте текущую заявку' USING ERRCODE='PT409'; END IF;
  ELSIF NOT FOUND OR r.id IS DISTINCT FROM (p_data->>'id')::uuid
     OR r.version IS DISTINCT FROM private.rabota_payment_number(p_data->'version')
     OR NOT (CASE p_action
       WHEN 'adjust' THEN r.status='disputed'
       WHEN 'confirm' THEN r.status='issued'
       WHEN 'dispute' THEN r.status='issued'
       ELSE r.status IN ('requested','partial') END) THEN
    RAISE EXCEPTION 'Заявка изменилась. Обновите список' USING ERRCODE='PT409';
  END IF;
  IF p_action IN ('confirm','dispute','adjust') THEN
    SELECT * INTO STRICT t FROM private.rabota_earn_receipts
      WHERE parent_id=r.id AND status=r.status FOR UPDATE;
    SELECT * INTO STRICT a FROM private.rabota_payment_actions WHERE id=t.payment_id AND kind='payout'
      AND member_id=p_member AND voided_at IS NULL AND actor<>p_member FOR UPDATE;
  END IF;
  IF p_action IN ('issue','adjust') THEN movement:=gen_random_uuid(); END IF;
  INSERT INTO private.rabota_earn_commands(request_id,actor,member_id,action,input,parent_id,
      movement_key,original,previous)
    VALUES(p_request_id,actor_id,p_member,p_action,p_data,r.id,movement,a.id,
      jsonb_build_object('request',to_jsonb(r),'receipt',to_jsonb(t)));
  IF p_action='request' THEN
    amount_in:=private.rabota_payment_number(p_data->'amount');
    SELECT greatest(earned-paid,0)*100 INTO STRICT due FROM private.rabota_manager_totals(p_member);
    IF amount_in NOT BETWEEN 1 AND least(due,1000000000) THEN
      RAISE EXCEPTION 'Можно запросить только заработанный остаток' USING ERRCODE='23514';
    END IF;
    INSERT INTO private.rabota_earn_requests(member_id,created_by,amount,remaining,status)
      VALUES(p_member,actor_id,amount_in,amount_in,'requested') RETURNING * INTO r;
    PERFORM private.rabota_earn_owners('request',r.id);
  ELSIF p_action='issue' THEN
    -- rabota_earn_issue attaches the receipt and reduces remaining only on
    -- a successful transfer. A later receipt confirmation moves no money.
    receipt:=private.rabota_payment_action_v1('payout',movement,jsonb_build_object(
      'cash',p_data->'cash','card',p_data->'card','member_id',p_member,
      'date',(clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date));
    SELECT parent_id INTO STRICT active_id FROM private.rabota_earn_receipts WHERE payment_id=(receipt->>'id')::uuid;
    SELECT * INTO STRICT r FROM private.rabota_earn_requests WHERE id=active_id AND member_id=p_member;
  ELSIF p_action='reject' THEN
    memo:=btrim(p_data->>'reason');
    IF jsonb_typeof(p_data->'reason') IS DISTINCT FROM 'string' OR length(memo) NOT BETWEEN 1 AND 160
        OR memo !~ '[^[:space:]]' THEN RAISE EXCEPTION 'Укажите причину отказа' USING ERRCODE='22023'; END IF;
    UPDATE private.rabota_earn_requests SET status='rejected',version=version+1,reason=memo,
      rejected_at=clock_timestamp(),rejected_by=actor_id WHERE id=r.id RETURNING * INTO r;
    PERFORM private.rabota_earn_notify(p_member,'rejected',r.id);
  ELSIF p_action='confirm' THEN
    UPDATE private.rabota_earn_receipts SET status='confirmed',actual=-a.cash-a.card,
      responded_by=actor_id,responded_at=clock_timestamp() WHERE payment_id=t.payment_id;
    UPDATE private.rabota_earn_requests SET status=CASE WHEN remaining=0 THEN 'confirmed' ELSE 'partial' END,
      version=version+1 WHERE id=r.id RETURNING * INTO r;
    PERFORM private.rabota_earn_owners('confirmed',r.id);
  ELSIF p_action='dispute' THEN
    memo:=btrim(p_data->>'comment');
    amount_in:=private.rabota_payment_number(p_data->'actual');
    IF jsonb_typeof(p_data->'comment') IS DISTINCT FROM 'string' OR length(memo) NOT BETWEEN 1 AND 160
        OR memo !~ '[^[:space:]]' THEN RAISE EXCEPTION 'Укажите причину расхождения' USING ERRCODE='22023'; END IF;
    IF amount_in NOT BETWEEN 0 AND -a.cash-a.card-1 THEN
      RAISE EXCEPTION 'Укажите полученную сумму меньше указанной выплаты' USING ERRCODE='23514';
    END IF;
    UPDATE private.rabota_earn_receipts SET status='disputed',actual=amount_in,comment=memo,
      responded_by=actor_id,responded_at=clock_timestamp() WHERE payment_id=t.payment_id;
    UPDATE private.rabota_earn_requests SET status='disputed',version=version+1 WHERE id=r.id RETURNING * INTO r;
    PERFORM private.rabota_earn_owners('dispute',r.id);
  ELSIF p_action='adjust' THEN
    -- Never infer which physical box was short in a mixed payment.
    IF p_data?'cash' OR p_data?'card' THEN
      in_cash:=private.rabota_payment_number(p_data->'cash');
      in_card:=private.rabota_payment_number(p_data->'card');
    ELSIF a.cash=0 OR a.card=0 OR t.actual=0 THEN
      in_cash:=CASE WHEN a.cash=0 THEN 0 ELSE t.actual END;
      in_card:=t.actual-in_cash;
    ELSE
      RAISE EXCEPTION 'Укажите фактически выданные наличные и сумму на карте' USING ERRCODE='22023';
    END IF;
    IF in_cash NOT BETWEEN 0 AND -a.cash OR in_card NOT BETWEEN 0 AND -a.card OR in_cash+in_card<>t.actual THEN
      RAISE EXCEPTION 'Суммы не совпадают с полученными деньгами' USING ERRCODE='23514';
    END IF;
    memo:='Расхождение при получении. '||t.comment;
    IF t.actual=0 THEN
      PERFORM private.rabota_payment_action_v1('void',movement,
        jsonb_build_object('id',a.id,'reason',memo));
    ELSE
      receipt:=private.rabota_payment_action_v1('payout',movement,jsonb_build_object(
        'replace_id',a.id,'reason',memo,'cash',in_cash,'card',in_card,
        'member_id',p_member,'date',(a.at_time AT TIME ZONE 'Europe/Moscow')::date));
    END IF;
    UPDATE private.rabota_earn_receipts SET status='adjusted',adjusted_at=clock_timestamp(),adjusted_by=actor_id,
      replacement=(receipt->>'id')::uuid WHERE payment_id=t.payment_id;
    UPDATE private.rabota_earn_requests SET status='partial',remaining=remaining-a.cash-a.card-t.actual,
      version=version+1 WHERE id=r.id RETURNING * INTO r;
    PERFORM private.rabota_earn_notify(p_member,'adjusted',r.id);
  END IF;
  SELECT * INTO t FROM private.rabota_earn_receipts WHERE parent_id=r.id
    ORDER BY coalesce(adjusted_at,responded_at,'infinity'::timestamptz) DESC LIMIT 1;
  UPDATE private.rabota_earn_commands SET parent_id=r.id,
    result=jsonb_build_object('request',to_jsonb(r),'receipt',to_jsonb(t)) WHERE request_id=p_request_id;
  RETURN private.rabota_earn_requests_v1(p_member,p_request_id);
END $$;

CREATE FUNCTION public.rabota_earn_requests_v1(p_member uuid,p_request_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_earn_requests_v1(p_member,p_request_id);
CREATE FUNCTION public.rabota_earn_action_v1(p_member uuid,p_action text,p_request_id uuid,p_data jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_earn_action_v1(p_member,p_action,p_request_id,p_data);
REVOKE ALL ON FUNCTION private.rabota_earn_eligible(uuid),private.rabota_earn_owners(text,uuid),
  private.rabota_earn_issue(),private.rabota_earn_retire_guard(),private.rabota_earn_leg_guard(),
  private.rabota_earn_requests_v1(uuid,uuid),public.rabota_earn_requests_v1(uuid,uuid),
  private.rabota_earn_action_v1(uuid,text,uuid,jsonb),public.rabota_earn_action_v1(uuid,text,uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_earn_requests_v1(uuid,uuid),public.rabota_earn_requests_v1(uuid,uuid),
  private.rabota_earn_action_v1(uuid,text,uuid,jsonb),public.rabota_earn_action_v1(uuid,text,uuid,jsonb)
 TO authenticated;
COMMIT;
