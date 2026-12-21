-- Actual receipt time and per-employee policy. All writes still use the
-- existing payment transaction. Installing the schema grants no new rights.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';

DO $expected$
DECLARE f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('private.rabota_order_money_info_v1(uuid)','e56b050bf663c68f50dbab77ccbd60a9'),
    ('private.rabota_order_money_v1(uuid,timestamptz,uuid,text,jsonb)','812441900516dec178127e3fa383b7c0'),
    ('private.rabota_order_money_post(uuid,uuid,uuid,text,timestamptz,jsonb,jsonb,jsonb,boolean,timestamptz)','9f8162638455efc11fb0f3e6a5815b2b'),
    ('private.rabota_manager_capture_order()','70e9212ab4f7e60b95f9cfd93fcfc792'),
    ('private.rabota_capture_payroll_payment_v3()','a78a9ef514761dc9bcc1a660b3d39e52')
  ) v(sig,digest) LOOP
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f.sig::regprocedure) IS DISTINCT FROM f.digest THEN
      RAISE EXCEPTION 'Review changed payment function %',f.sig;
    END IF;
  END LOOP;
END $expected$;

-- An append-only audit. There is no role-wide allowance for backdating.
CREATE TABLE private.rabota_payment_policy (
  member_id uuid NOT NULL REFERENCES public.rabota_members(user_id),
  revision integer NOT NULL CHECK(revision>0),
  changed_by uuid NOT NULL REFERENCES public.rabota_members(user_id),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  receiver text CHECK(receiver IN ('master','company','choice')),
  backdate boolean NOT NULL,
  request_id uuid NOT NULL UNIQUE,
  params jsonb NOT NULL,
  PRIMARY KEY(member_id,revision),
  CHECK(member_id<>changed_by)
);
ALTER TABLE private.rabota_payment_policy ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_payment_policy FROM PUBLIC,anon,authenticated,service_role;

-- Only the explicitly approved wallet holder and opening manager get these
-- defaults. The initial import cannot undo an owner's later edit or revocation.
CREATE FUNCTION private.rabota_enable_payment_policy(p_owner uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  master_id uuid:=private.rabota_wallet_master();
  manager_id uuid;
BEGIN
  PERFORM private.rabota_wallet_lock();
  IF NOT EXISTS(SELECT FROM public.rabota_members WHERE user_id=p_owner AND role='owner'
      AND active AND archived_at IS NULL AND blocked_at IS NULL)
    OR NOT EXISTS(SELECT FROM private.rabota_payroll_baseline WHERE role='master'
      AND member_id=master_id AND approved_by=p_owner) THEN
    RAISE EXCEPTION 'Нужна сверка владельца и получателя' USING ERRCODE='42501';
  END IF;
  SELECT member_id INTO STRICT manager_id FROM private.rabota_payroll_baseline
    WHERE role='manager' AND approved_by=p_owner;
  IF (SELECT count(*) FROM public.rabota_members m WHERE m.active AND m.archived_at IS NULL
      AND m.blocked_at IS NULL AND ((m.role='manager' AND m.user_id=manager_id)
      OR (m.role='master' AND m.user_id=master_id)))<>2 THEN
    RAISE EXCEPTION 'Проверьте роли сотрудников' USING ERRCODE='23514';
  END IF;
  INSERT INTO private.rabota_payment_policy(member_id,revision,changed_by,receiver,backdate,request_id,params)
    SELECT id,1,p_owner,CASE WHEN id=master_id THEN 'master' END,true,gen_random_uuid(),
      '{"source":"approval"}'::jsonb FROM unnest(ARRAY[master_id,manager_id]) id
    ON CONFLICT(member_id,revision) DO NOTHING;
END $$;

CREATE FUNCTION private.rabota_payment_policy_v1(p_member uuid,p_revision integer,p_request uuid,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='4s' AS $$
DECLARE
  actor uuid:=auth.uid();
  target_role text;
  current_policy private.rabota_payment_policy%ROWTYPE;
  prior private.rabota_payment_policy%ROWTYPE;
  log jsonb;
BEGIN
  IF private.rabota_access_actor() IS DISTINCT FROM 'owner' OR actor IS NULL OR p_member=actor THEN
    RAISE EXCEPTION 'Только владелец назначает права сотрудникам' USING ERRCODE='42501';
  END IF;
  PERFORM private.rabota_wallet_lock();
  IF private.rabota_staff_order_or_push_actor() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Сеанс владельца недоступен' USING ERRCODE='42501';
  END IF;
  SELECT role INTO target_role FROM public.rabota_members WHERE user_id=p_member AND role<>'owner'
    AND active AND blocked_at IS NULL AND archived_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Сотрудник недоступен' USING ERRCODE='42501'; END IF;
  SELECT * INTO current_policy FROM private.rabota_payment_policy
    WHERE member_id=p_member ORDER BY revision DESC LIMIT 1;
  IF p_data IS NOT NULL OR p_request IS NOT NULL OR p_revision IS NOT NULL THEN
    IF p_request IS NULL OR p_revision IS NULL OR jsonb_typeof(p_data) IS DISTINCT FROM 'object'
      OR p_data='{}'::jsonb OR p_data-ARRAY['receiver','backdate']<>'{}'::jsonb
      OR (p_data?'receiver' AND (target_role<>'master' OR p_data->>'receiver' IS NULL
        OR p_data->>'receiver' NOT IN ('company','master','choice')))
      OR (p_data?'backdate' AND jsonb_typeof(p_data->'backdate') IS DISTINCT FROM 'boolean') THEN
      RAISE EXCEPTION 'Проверьте параметры приёма оплаты' USING ERRCODE='22023';
    END IF;
    SELECT * INTO prior FROM private.rabota_payment_policy WHERE request_id=p_request;
    IF FOUND THEN
      IF (prior.changed_by,prior.member_id,prior.params,prior.revision-1)
          IS DISTINCT FROM (actor,p_member,p_data,p_revision) THEN
        RAISE EXCEPTION 'Номер запроса уже использован для других параметров' USING ERRCODE='23505';
      END IF;
    ELSIF p_revision<>coalesce(current_policy.revision,0) THEN
      RAISE EXCEPTION 'Настройка изменилась. Откройте карточку заново' USING ERRCODE='40001';
    ELSE
      INSERT INTO private.rabota_payment_policy(member_id,revision,changed_by,receiver,backdate,request_id,params)
      VALUES(p_member,p_revision+1,actor,CASE WHEN target_role='master'
          THEN coalesce(p_data->>'receiver',current_policy.receiver) END,
        coalesce((p_data->>'backdate')::boolean,current_policy.backdate,false),p_request,p_data)
      RETURNING * INTO current_policy;
    END IF;
  END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.revision DESC),'[]') INTO log FROM (
    SELECT s.revision,s.changed_at AS at,private.rabota_wallet_name(s.changed_by) AS by,
      coalesce(s.receiver,'choice') AS receiver,s.receiver IS NOT NULL AS receiver_configured,s.backdate
    FROM private.rabota_payment_policy s WHERE s.member_id=p_member ORDER BY s.revision DESC LIMIT 50
  ) a;
  RETURN jsonb_build_object('revision',coalesce(current_policy.revision,0),
    'receiver',CASE WHEN target_role='master' THEN coalesce(current_policy.receiver,'choice') ELSE 'choice' END,
    'receiver_configured',target_role='master' AND current_policy.receiver IS NOT NULL,
    'backdate',coalesce(current_policy.backdate,false),'audit',log);
END $$;

CREATE FUNCTION public.rabota_payment_policy_v1(p_member uuid,p_revision integer DEFAULT NULL,
  p_request uuid DEFAULT NULL,p_data jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_payment_policy_v1(p_member,p_revision,p_request,p_data);

-- Same decision for new drafts and persisted orders. Only a scoped order
-- can authorize an actual payment. Do not send policies of other employees.
CREATE FUNCTION private.rabota_receipt_settings(p_master uuid,p_can_choose boolean,p_can_pay boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  viewer uuid:=auth.uid();
  is_owner boolean:=coalesce(private.rabota_access_actor()='owner',false);
  is_wallet boolean:=coalesce(p_master=private.rabota_wallet_master(),false);
  policy text;
  can_backdate boolean;
BEGIN
  SELECT receiver INTO policy FROM private.rabota_payment_policy
    WHERE member_id=p_master ORDER BY revision DESC LIMIT 1;
  can_backdate:=p_can_pay IS TRUE AND (is_owner OR coalesce((
    SELECT backdate FROM private.rabota_payment_policy WHERE member_id=viewer ORDER BY revision DESC LIMIT 1
  ),false));
  RETURN jsonb_build_object('wallet',is_wallet,
    'can_choose',p_can_pay IS TRUE AND p_can_choose IS TRUE AND p_master IS NOT NULL
      AND coalesce(policy='choice',is_wallet),
    'receiver',CASE WHEN policy IN ('master','company') THEN policy
      WHEN is_wallet OR viewer=p_master THEN 'master' ELSE 'company' END,
    'server_now',statement_timestamp(),'can_backdate',can_backdate,
    'backdate_days',CASE WHEN can_backdate AND NOT is_owner THEN 7 END,
    'wallet_started_at','2026-12-20 00:00:00+03'::timestamptz,
    'till_opened_at',CASE WHEN can_backdate THEN private.rabota_payments_started() END,
    'can_reconcile_opening',is_owner AND p_can_pay IS TRUE);
END $$;

CREATE FUNCTION private.rabota_payment_draft_v1(p_master uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF auth.uid() IS NULL OR private.rabota_access_actor() IS NULL OR NOT private.rabota_can('orders.create')
    OR NOT private.rabota_can('orders.enabled') OR NOT private.rabota_can('orders.full')
    OR NOT private.rabota_can('orders.pay')
    OR (p_master IS NOT NULL AND NOT EXISTS (
      SELECT FROM private.rabota_assignable_masters_v2() a WHERE a.user_id=p_master
    )) THEN RAISE EXCEPTION 'Недоступна оплата этого заказа' USING ERRCODE='42501'; END IF;
  RETURN private.rabota_receipt_settings(p_master,private.rabota_can('orders.recipient'),true);
END $$;
CREATE FUNCTION public.rabota_payment_draft_v1(p_master uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_payment_draft_v1(p_master);

REVOKE ALL ON FUNCTION private.rabota_enable_payment_policy(uuid),
  private.rabota_receipt_settings(uuid,boolean,boolean),
  private.rabota_payment_policy_v1(uuid,integer,uuid,jsonb),public.rabota_payment_policy_v1(uuid,integer,uuid,jsonb),
  private.rabota_payment_draft_v1(uuid),public.rabota_payment_draft_v1(uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_payment_policy_v1(uuid,integer,uuid,jsonb),
  public.rabota_payment_policy_v1(uuid,integer,uuid,jsonb),
  private.rabota_payment_draft_v1(uuid),public.rabota_payment_draft_v1(uuid) TO authenticated;
-- payment timestamps must identify an instant, not a local date interpreted
-- in the session timezone. Seven days is measured by Moscow calendar dates.
CREATE FUNCTION private.rabota_real_payment_time(p_data jsonb,p_info jsonb,p_recorded timestamptz)
RETURNS timestamptz LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  actual timestamptz;
  days integer:=(p_info->>'backdate_days')::integer;
  closed boolean;
BEGIN
  IF NOT p_data?'paid_at' THEN
    IF p_data?'before_opening' THEN
      RAISE EXCEPTION 'Проверьте дату платежа' USING ERRCODE='23514';
    END IF;
    RETURN p_recorded;
  END IF;
  IF p_info->'can_backdate' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'Нет права указывать прошедшую дату оплаты' USING ERRCODE='42501';
  END IF;
  IF jsonb_typeof(p_data->'paid_at') IS DISTINCT FROM 'string' OR
     p_data->>'paid_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]{1,6})?)?(Z|[+-]([0][0-9]|1[0-4]):[0-5][0-9])$' THEN
    RAISE EXCEPTION 'Нужны дата, время и часовой пояс' USING ERRCODE='23514';
  END IF;
  BEGIN
    actual:=(p_data->>'paid_at')::timestamptz;
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'Проверьте дату и время оплаты' USING ERRCODE='23514';
  END;
  IF NOT isfinite(actual) OR actual>p_recorded THEN
    RAISE EXCEPTION 'Дата оплаты ещё не наступила' USING ERRCODE='23514';
  END IF;
  IF days IS NOT NULL AND (actual AT TIME ZONE 'Europe/Moscow')::date <
     (p_recorded AT TIME ZONE 'Europe/Moscow')::date-days THEN
    RAISE EXCEPTION 'Можно указать оплату не более чем за 7 дней' USING ERRCODE='23514';
  END IF;
  closed:=(p_info->'wallet'='true'::jsonb AND actual<'2026-12-20 00:00:00+03'::timestamptz)
    OR (p_data->>'receiver'='company' AND coalesce(actual<private.rabota_payments_started(),false));
  IF closed THEN
    IF p_info->'can_reconcile_opening' IS DISTINCT FROM 'true'::jsonb THEN
      RAISE EXCEPTION 'До открытия кассы нужна сверка владельцем' USING ERRCODE='42501';
    END IF;
    IF p_data->'before_opening' IS DISTINCT FROM 'true'::jsonb THEN
      RAISE EXCEPTION 'Подтвердите, что расчёт закрыт до открытия кассы' USING ERRCODE='23514';
    END IF;
  ELSIF p_data?'before_opening' THEN
    RAISE EXCEPTION 'Оплата относится к текущим расчётам' USING ERRCODE='23514';
  END IF;
  RETURN actual;
END $$;
REVOKE ALL ON FUNCTION private.rabota_real_payment_time(jsonb,jsonb,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

-- Amend the verified installed definitions in place to keep all former
-- entry points, authorization checks, grants, request scopes and split legs.
DO $apply$
DECLARE ddl text;
BEGIN
  ddl:=pg_get_functiondef('private.rabota_order_money_info_v1(uuid)'::regprocedure);
  ddl:=replace(ddl,$a$'comment',CASE WHEN can_correct THEN m.facts->>'comment' END);$a$,
    $b$'comment',CASE WHEN can_correct THEN m.facts->>'comment' END)
    ||CASE WHEN can_pay THEN private.rabota_receipt_settings(o.assigned_user_id,
          private.rabota_order_allowed('orders.recipient',o.id),can_pay)
      WHEN o.paid AND (actor=o.paid_by OR private.rabota_access_actor()='owner') THEN
        coalesce((SELECT jsonb_build_object('recorded_at',x.facts->'recorded_at','paid_at',x.at_time,
          'backdated',true) FROM private.rabota_order_money_events x WHERE x.order_id=o.id
          AND x.action='pay' AND x.facts->'backdated'='true'::jsonb),'{}'::jsonb)
      ELSE '{}'::jsonb END;$b$);
  EXECUTE ddl;

  ddl:=pg_get_functiondef('private.rabota_order_money_v1(uuid,timestamptz,uuid,text,jsonb)'::regprocedure);
  ddl:=replace(ddl,'stamp timestamptz;','stamp timestamptz; recorded timestamptz;');
  ddl:=replace(ddl,$a$IF p_action='check' THEN RETURN NULL; END IF;$a$,
    $b$IF p_action='check' THEN RETURN NULL; END IF;
  IF p_action<>'pay' AND p_data?|ARRAY['paid_at','before_opening'] THEN
    RAISE EXCEPTION 'Менять дату проведённой оплаты нельзя' USING ERRCODE='23514';
  END IF;$b$);
  ddl:=replace(ddl,$a$IF p_action='pay' THEN
    PERFORM set_config$a$,
    $b$IF p_action='pay' THEN
    recorded:=stamp;
    stamp:=private.rabota_real_payment_time(p_data,info,recorded);
    PERFORM set_config$b$);
  ddl:=replace(ddl,$a$completed_at=coalesce(completed_at,stamp)$a$,
    $b$completed_at=coalesce(completed_at,recorded)$b$);
  ddl:=replace(ddl,$a$IF applies THEN facts:=private.rabota_order_pay_facts(o,facts); END IF;$a$,
    $b$IF applies THEN facts:=private.rabota_order_pay_facts(o,facts); END IF;
    facts:=facts||jsonb_build_object('recorded_at',recorded,'backdated',p_data?'paid_at',
      'before_opening',p_data?'before_opening');
    IF p_data?'before_opening' AND stamp<private.rabota_payments_started() THEN
      INSERT INTO private.rabota_payment_existing(origin,source) VALUES ('receipt',o.id);
    END IF;
    IF p_data?'paid_at' THEN
      PERFORM private.rabota_earn_notify(m.user_id,'backdated',o.id)
        FROM public.rabota_members m WHERE m.role='owner' AND m.active
          AND m.archived_at IS NULL AND m.blocked_at IS NULL;
    END IF;$b$);
  EXECUTE ddl;

  -- A pre-cutover payment acknowledged by the owner is retained for payroll
  -- and split/refund purposes. It contributes no debt to the active wallet.
  -- All other late orders append NOW in journal ID order, so no previous
  -- transfer or its snapshot can change even when paid_at precedes it.
  ddl:=pg_get_functiondef('private.rabota_order_money_post(uuid,uuid,uuid,text,timestamptz,jsonb,jsonb,jsonb,boolean,timestamptz)'::regprocedure);
  ddl:=replace(ddl,$a$IF p_wallet THEN$a$,
    $b$IF p_wallet AND NOT (p_action='pay' AND p_at<'2026-12-20 00:00:00+03'::timestamptz
      AND p_facts->'before_opening' IS NOT DISTINCT FROM 'true'::jsonb) THEN$b$);
  EXECUTE ddl;

  ddl:=pg_get_functiondef('private.rabota_capture_payroll_payment_v3()'::regprocedure);
  EXECUTE replace(ddl,'clock_timestamp(),v_policy.rule_version,v_helper,v_helper_amount',
    'coalesce(NEW.paid_at,clock_timestamp()),v_policy.rule_version,v_helper,v_helper_amount');

  -- Price the commission under the rule effective on receipt. Never reopen
  -- a frozen month. Such a late earning is posted in the current statement.
  ddl:=pg_get_functiondef('private.rabota_manager_capture_order()'::regprocedure);
  ddl:=replace(ddl,'v_now:=clock_timestamp();','v_now:=coalesce(NEW.paid_at,clock_timestamp());');
  ddl:=replace(ddl,'INSERT INTO private.rabota_manager_events(order_id,kind,member_id,revision,order_number,gross,amount,occurred_at)',
    $b$IF EXISTS(SELECT FROM private.rabota_manager_months WHERE member_id=NEW.created_by
      AND month=date_trunc('month',v_now AT TIME ZONE 'Europe/Moscow')::date) THEN
    v_now:=clock_timestamp();
  END IF;
  INSERT INTO private.rabota_manager_events(order_id,kind,member_id,revision,order_number,gross,amount,occurred_at)$b$);
  EXECUTE ddl;
END $apply$;
COMMIT;
