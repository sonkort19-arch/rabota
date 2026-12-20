-- An owner action is a single physical movement. For expenses and salaries
-- the one or two postings remain the existing finance operations. Personal
-- movements never become business income, expense or a salary accrual.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='55s';

CREATE TABLE private.rabota_payment_categories(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 25),
  advertising boolean NOT NULL,
  ordinal smallint NOT NULL CHECK (ordinal BETWEEN 0 AND 20)
);
CREATE UNIQUE INDEX rabota_payment_category_label ON private.rabota_payment_categories(name) WHERE ordinal>0;
CREATE TABLE private.rabota_payment_commands(
  request_id uuid PRIMARY KEY,
  actor uuid NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  action text NOT NULL,
  input jsonb NOT NULL,
  previous jsonb,
  result jsonb NOT NULL
);
CREATE TABLE private.rabota_payment_actions(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL UNIQUE,
  kind text NOT NULL CHECK(kind IN ('deposit','withdraw','transfer','adjust','expense','payout')),
  actor uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  at_time timestamptz NOT NULL,
  cash bigint NOT NULL,
  card bigint NOT NULL,
  title text NOT NULL,
  input jsonb NOT NULL,
  order_id uuid REFERENCES public.rabota_orders(id) ON DELETE RESTRICT,
  order_number bigint,
  category_id uuid REFERENCES private.rabota_payment_categories(id),
  member_id uuid,
  -- Private request keys associate existing single-channel finance RPCs
  -- with the authorized parent. They are never supplied by a caller.
  cash_request uuid UNIQUE,
  card_request uuid UNIQUE,
  finance_ids uuid[] NOT NULL DEFAULT '{}',
  replaces uuid UNIQUE REFERENCES private.rabota_payment_actions(id),
  voided_at timestamptz,
  voided_by uuid,
  void_reason text,
  void_request uuid UNIQUE,
  CHECK (num_nonnulls(voided_at,voided_by,void_reason,void_request) IN (0,4)),
  CHECK (cash<>0 OR card<>0),
  CHECK (CASE kind WHEN 'transfer' THEN cash+card=0 WHEN 'deposit' THEN cash>=0 AND card>=0
         WHEN 'adjust' THEN true ELSE cash<=0 AND card<=0 END),
  CHECK ((kind='payout')=(member_id IS NOT NULL)),
  CHECK ((kind='expense')=(category_id IS NOT NULL)),
  CHECK (order_id IS NULL OR kind='expense')
);
CREATE INDEX rabota_payment_actions_order ON private.rabota_payment_actions(order_id) WHERE order_id IS NOT NULL;
CREATE INDEX rabota_payment_actions_category ON private.rabota_payment_actions(category_id) WHERE category_id IS NOT NULL;
CREATE INDEX rabota_payment_actions_finance ON private.rabota_payment_actions USING gin(finance_ids);
CREATE INDEX rabota_payment_actions_staff ON private.rabota_payment_actions(member_id)
  WHERE kind='payout' AND voided_at IS NULL;
ALTER TABLE private.rabota_payment_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_payment_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_payment_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_payment_categories,private.rabota_payment_commands,
  private.rabota_payment_actions FROM PUBLIC,anon,authenticated,service_role;

CREATE TRIGGER rabota_actions_gate BEFORE INSERT OR UPDATE OR DELETE
 ON private.rabota_payment_actions FOR EACH STATEMENT EXECUTE FUNCTION private.rabota_payments_gate();
CREATE CONSTRAINT TRIGGER rabota_actions_guard AFTER INSERT OR UPDATE OR DELETE
 ON private.rabota_payment_actions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 EXECUTE FUNCTION private.rabota_payments_guard();

-- Read the existing category revision. Offer missing common labels only in
-- this form, without changing any settings, permissions or historical rows.
WITH latest AS (
  SELECT settings->'categories' AS labels FROM private.rabota_business_settings_versions
   WHERE section='expenses' ORDER BY revision DESC LIMIT 1
), names AS (
  SELECT label,ord FROM latest,jsonb_array_elements_text(labels) WITH ORDINALITY AS c(label,ord)
), extended AS (
  SELECT * FROM names
  UNION ALL SELECT label,20+ord FROM unnest(ARRAY['Бензин','Реклама','Расходники','Инструменты','Ремонт автомобиля','Аренда'])
     WITH ORDINALITY AS extra(label,ord)
   WHERE NOT EXISTS (SELECT FROM names n WHERE lower(n.label)=lower(extra.label))
)
INSERT INTO private.rabota_payment_categories(name,advertising,ordinal)
  SELECT label,lower(label)=lower('Реклама'),row_number() OVER (ORDER BY ord)
  FROM extended ORDER BY ord LIMIT 20;

CREATE OR REPLACE FUNCTION private.rabota_payment_categories_v1() RETURNS jsonb
LANGUAGE sql STABLE SET search_path=''
RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'advertising',advertising)
         ORDER BY ordinal,id),'[]') FROM private.rabota_payment_categories WHERE ordinal>0);

-- Category saves from an earlier client continue to use versioned settings.
-- Never relabel recorded expenses or reinterpret their advertising metadata.
CREATE FUNCTION private.rabota_payment_category_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  UPDATE private.rabota_payment_categories SET ordinal=0
   WHERE ordinal>0 AND NOT ((NEW.settings->'categories')?name);
  INSERT INTO private.rabota_payment_categories(name,advertising,ordinal)
   SELECT label,lower(label)=lower('Реклама'),ord
    FROM jsonb_array_elements_text(NEW.settings->'categories') WITH ORDINALITY AS c(label,ord)
   ON CONFLICT(name) WHERE ordinal>0 DO UPDATE SET ordinal=excluded.ordinal;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_payment_category_sync AFTER INSERT ON private.rabota_business_settings_versions
 FOR EACH ROW WHEN(NEW.section='expenses') EXECUTE FUNCTION private.rabota_payment_category_sync();

CREATE FUNCTION private.rabota_payment_category_save(p_data jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  label text:=btrim(p_data->>'name');
  selected uuid;
  previous private.rabota_payment_categories%rowtype;
  desired jsonb;
  rev integer;
  total integer;
BEGIN
  IF jsonb_typeof(p_data->'name') IS DISTINCT FROM 'string' OR length(label) NOT BETWEEN 1 AND 25
     OR label~'[[:cntrl:]·]' OR strpos(label,'[')>0 OR strpos(label,']')>0 THEN
    RAISE EXCEPTION 'Проверьте название категории, до 25 символов без скобок и разделителя' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(74005204,3);
  SELECT revision INTO STRICT rev FROM private.rabota_business_settings_versions
   WHERE section='expenses' ORDER BY revision DESC LIMIT 1;
  IF p_data?'id' THEN
    IF p_data-ARRAY['id','expected_name','name']<>'{}'::jsonb THEN
      RAISE EXCEPTION 'Проверьте поля категории' USING ERRCODE='22023';
    END IF;
    selected:=(p_data->>'id')::uuid;
    SELECT * INTO previous FROM private.rabota_payment_categories WHERE id=selected AND ordinal>0 FOR UPDATE;
    IF NOT FOUND OR previous.name IS DISTINCT FROM p_data->>'expected_name' THEN
      RAISE EXCEPTION 'Категория изменилась. Откройте её заново' USING ERRCODE='PT409';
    END IF;
  ELSIF p_data-ARRAY['name','advertising']<>'{}'::jsonb OR
       (p_data?'advertising' AND jsonb_typeof(p_data->'advertising')<>'boolean') THEN
    RAISE EXCEPTION 'Проверьте поля категории' USING ERRCODE='22023';
  END IF;
  IF EXISTS(SELECT FROM private.rabota_payment_categories c WHERE c.ordinal>0
           AND lower(c.name)=lower(label) AND c.id IS DISTINCT FROM selected) THEN
    RAISE EXCEPTION 'Такая категория уже существует' USING ERRCODE='23514';
  END IF;
  IF selected IS NULL THEN
    SELECT count(*) INTO total FROM private.rabota_payment_categories WHERE ordinal>0;
    IF total>=20 THEN RAISE EXCEPTION 'Можно добавить до 20 категорий' USING ERRCODE='23514'; END IF;
    INSERT INTO private.rabota_payment_categories(name,advertising,ordinal)
      VALUES(label,coalesce((p_data->>'advertising')::boolean,false) OR lower(label)=lower('Реклама'),total+1)
      RETURNING id INTO selected;
  ELSE
    UPDATE private.rabota_payment_categories SET name=label WHERE id=selected;
  END IF;
  SELECT jsonb_build_object('categories',jsonb_agg(name ORDER BY ordinal,id)) INTO desired
    FROM private.rabota_payment_categories WHERE ordinal>0;
  PERFORM public.rabota_business_settings_save_v1('expenses',rev,desired,gen_random_uuid(),NULL);
  RETURN jsonb_build_object('ok',true,'id',selected);
END $$;

CREATE OR REPLACE FUNCTION private.rabota_payments_manual_v1()
RETURNS TABLE(id uuid,kind text,at_time timestamptz,cash bigint,card bigint,actor uuid,data jsonb,status text)
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT a.id,a.kind,a.at_time,a.cash,a.card,a.actor,
    jsonb_build_object('title',a.title,'note',coalesce(a.input->>'note',''),'input',a.input,
      'amount',CASE WHEN a.kind='transfer' THEN abs(a.cash) ELSE abs(a.cash+a.card) END,
      'order_id',a.order_id,'order_number',a.order_number,'member_id',a.member_id,
      'category_id',a.category_id,'source',a.input->>'source','months',(a.input->>'months')::int,
      'profit_expense',CASE WHEN a.kind='expense' THEN -a.cash-a.card ELSE 0 END,
      'finance_ids',to_jsonb(a.finance_ids),'cashbook_ids','[]'::jsonb,
      'recorded_at',a.recorded_at,'replaces',a.replaces,'voided_at',a.voided_at,'voided_by',a.voided_by,
      'reason',coalesce(a.void_reason,a.input->>'reason')),
    CASE WHEN a.voided_at IS NULL THEN 'active' ELSE 'void' END
  FROM private.rabota_payment_actions a
$$;

-- Only the parent RPC can retire both legs. It stamps the parent first and
-- seals the command last, in this transaction. No session flag is trusted.
CREATE FUNCTION private.rabota_payment_can_void(f public.rabota_finance_operations,g public.rabota_finance_operations)
RETURNS boolean LANGUAGE sql STABLE SET search_path=''
RETURN f.voided_at IS NULL AND g.voided_at IS NOT NULL AND g.voided_by=auth.uid()
  AND (to_jsonb(f)-ARRAY['voided_at','voided_by'])=(to_jsonb(g)-ARRAY['voided_at','voided_by'])
  AND private.rabota_access_actor()='owner'
  AND EXISTS(SELECT FROM private.rabota_payment_actions a
    WHERE a.finance_ids @> ARRAY[f.id] AND a.voided_at=g.voided_at AND a.voided_by=g.voided_by
      AND a.void_request IS NOT NULL AND NOT EXISTS(
        SELECT FROM private.rabota_payment_commands c WHERE c.request_id=a.void_request));

-- Do not overwrite an unexpected guard revision. All unlinked operations
-- keep the original behaviour, including every payout predating the release.
DO $$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='private.rabota_manager_payout_guard()'::regprocedure)
      IS DISTINCT FROM '03e57efd306fb67679d4995b8623c518'
   OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='private.rabota_helper_finance_guard()'::regprocedure)
      IS DISTINCT FROM '8c5aa4299ea6e52f151b5f3b68115839'
   OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='private.rabota_helper_notice_payout()'::regprocedure)
      IS DISTINCT FROM '427e6d993b2c4fe487edb3fb2e151ea7' THEN
    RAISE EXCEPTION 'Проверьте версию защиты выплат перед установкой';
  END IF;
END $$;
CREATE OR REPLACE FUNCTION private.rabota_manager_payout_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF OLD.kind='manager_payout' OR (TG_OP='UPDATE' AND NEW.kind='manager_payout') THEN
    IF TG_OP='UPDATE' AND private.rabota_payment_can_void(OLD,NEW) THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'Проведённая зарплата защищена от отмены без сверки' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION private.rabota_helper_finance_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF OLD.kind='helper_payout' OR (TG_OP='UPDATE' AND NEW.kind='helper_payout') THEN
    IF TG_OP='UPDATE' AND private.rabota_payment_can_void(OLD,NEW) THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'Выплата помощнику защищена от отмены без сверки' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

-- A mixed helper payout has two postings but only one in-app notice.
CREATE OR REPLACE FUNCTION private.rabota_helper_notice_payout() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NEW.kind='helper_payout' AND NOT EXISTS(SELECT FROM private.rabota_payment_actions
      WHERE card_request=NEW.request_id AND cash_request IS NOT NULL) THEN
    INSERT INTO private.rabota_helper_notices(helper_id,kind) VALUES(NEW.master_user_id,'payout');
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION private.rabota_payment_leg_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  a private.rabota_payment_actions%rowtype;
  is_cash boolean;
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT * INTO a FROM private.rabota_payment_actions
     WHERE cash_request=NEW.request_id OR card_request=NEW.request_id;
    IF NOT FOUND THEN RETURN NEW; END IF;
    is_cash:=NEW.request_id IS NOT DISTINCT FROM a.cash_request;
    IF a.actor IS DISTINCT FROM auth.uid() OR a.actor IS DISTINCT FROM NEW.created_by
        OR a.voided_at IS NOT NULL OR cardinality(a.finance_ids)<>0
        OR a.member_id IS DISTINCT FROM NEW.master_user_id
        OR NEW.payment_method IS DISTINCT FROM (CASE WHEN is_cash THEN 'cash' ELSE 'card' END)
        OR NEW.amount*100 IS DISTINCT FROM (CASE WHEN is_cash THEN -a.cash ELSE -a.card END)
        OR NOT ((a.kind='expense' AND NEW.kind='expense') OR
                (a.kind='payout' AND NEW.kind IN ('manager_payout','helper_payout','raul_payout'))) THEN
      RAISE EXCEPTION 'Реквизиты не совпадают с операцией в Платежах' USING ERRCODE='23514';
    END IF;
    -- The base payroll and legacy expense reports use created_at as the
    -- business date. The exact registration time stays in the parent audit.
    -- The travel allocator sorts successive legs by created_at.
    NEW.created_at:=a.at_time+CASE WHEN NOT is_cash AND a.cash_request IS NOT NULL
      THEN interval '1 microsecond' ELSE interval '0' END;
    RETURN NEW;
  END IF;
  IF EXISTS(SELECT FROM private.rabota_payment_actions WHERE finance_ids @> ARRAY[OLD.id]) THEN
    IF TG_OP='UPDATE' AND private.rabota_payment_can_void(OLD,NEW) THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'Исправьте всю операцию в Платежах с указанием причины' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_payment_leg_guard BEFORE INSERT OR UPDATE OR DELETE
 ON public.rabota_finance_operations FOR EACH ROW EXECUTE FUNCTION private.rabota_payment_leg_guard();

-- Neither an edit nor a backdated payout may change what a later settlement
-- considered paid. Refuse ambiguous travel allocations and reviewed payouts.
CREATE FUNCTION private.rabota_payment_check_pay(p_member uuid,p_at timestamptz,p_ids uuid[]) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  PERFORM 1 FROM public.rabota_members m WHERE m.user_id=p_member FOR UPDATE;
  IF EXISTS(SELECT FROM private.rabota_payroll_payout_review_v3 WHERE operation_id=ANY(p_ids))
     OR EXISTS(SELECT FROM private.rabota_trip_payout_links t
        JOIN public.rabota_orders o ON o.id=t.order_id
        JOIN public.rabota_finance_operations f ON f.id=t.operation_id
        WHERE f.master_user_id=p_member AND f.voided_at IS NULL AND
          ((t.operation_id=ANY(p_ids) AND o.paid) OR
           (NOT (t.operation_id=ANY(p_ids)) AND f.created_at>=p_at)))
     OR EXISTS(SELECT FROM private.rabota_payroll_refunds_v3 r
        JOIN public.rabota_orders o ON o.id=r.order_id
        LEFT JOIN private.rabota_payroll_earnings_v3 e ON e.order_id=o.id
        WHERE p_member IN (o.assigned_user_id,o.created_by,e.helper_id) AND r.refunded_at>=p_at) THEN
    RAISE EXCEPTION 'Выплата связана со сверкой, дорогой или возвратом. Нужна проверка расчётов' USING ERRCODE='23514';
  END IF;
END $$;

CREATE FUNCTION private.rabota_payment_retire(p_id uuid,p_kind text,p_request uuid,p_reason text)
RETURNS private.rabota_payment_actions LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  old_row private.rabota_payment_actions%rowtype;
  affected integer;
  stamp timestamptz:=clock_timestamp();
BEGIN
  SELECT * INTO old_row FROM private.rabota_payment_actions a WHERE a.id=p_id FOR UPDATE;
  IF NOT FOUND OR old_row.voided_at IS NOT NULL OR (p_kind<>'void' AND old_row.kind<>p_kind) THEN
    RAISE EXCEPTION 'Операция недоступна или уже исправлена. Обновите Платежи' USING ERRCODE='PT409';
  END IF;
  IF old_row.kind='payout' THEN
    PERFORM private.rabota_payment_check_pay(old_row.member_id,old_row.at_time,old_row.finance_ids);
  END IF;
  UPDATE private.rabota_payment_actions
     SET voided_at=stamp,voided_by=auth.uid(),void_request=p_request,void_reason=p_reason WHERE id=old_row.id;
  IF old_row.kind IN ('expense','payout') THEN
    UPDATE public.rabota_finance_operations
      SET voided_at=stamp,voided_by=auth.uid()
      WHERE id=ANY(old_row.finance_ids) AND voided_at IS NULL AND order_id IS NULL;
    GET DIAGNOSTICS affected=ROW_COUNT;
    IF affected<>num_nonnulls(old_row.cash_request,old_row.card_request) OR affected=0 THEN
      RAISE EXCEPTION 'Неполная операция. Нужна проверка расчётов' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN old_row;
END $$;

-- A current debt can include work that had not yet been earned on a chosen
-- earlier day. Walk the same payroll postings backwards. The largest net
-- increase since that instant is still unavailable on the chosen date.
-- Refunds and settled travel are checked separately before this function.
CREATE FUNCTION private.rabota_payment_later_earnings(p_member uuid,p_role text,p_stamp timestamptz)
RETURNS bigint LANGUAGE sql STABLE SET search_path='' AS $$
 WITH events AS (
   SELECT p.occurred_at AS ts,p.amount FROM private.rabota_manager_postings p
      WHERE p_role='manager' AND p.member_id=p_member
   UNION ALL
   SELECT ((m.month+interval '1 month') AT TIME ZONE 'Europe/Moscow')-interval '1 microsecond',m.amount
      FROM private.rabota_manager_months m WHERE p_role='manager' AND m.member_id=p_member
   UNION ALL
   SELECT e.earned_at,e.helper_amount FROM private.rabota_payroll_earnings_v3 e
      WHERE p_role='helper' AND e.helper_id=p_member
        AND NOT EXISTS(SELECT FROM private.rabota_payroll_refunds_v3 r WHERE r.order_id=e.order_id)
   UNION ALL
   SELECT e.earned_at,e.earned_amount FROM private.rabota_payroll_earnings_v3 e
      WHERE p_role='master' AND e.master_user_id=p_member
        AND NOT EXISTS(SELECT FROM private.rabota_payroll_refunds_v3 r WHERE r.order_id=e.order_id)
        AND NOT EXISTS(SELECT FROM private.rabota_payroll_cutover_holds_v3 h WHERE h.order_id=e.order_id AND h.payroll_on_hold)
   UNION ALL
   SELECT m.at_time,((m.facts->>'master')::numeric-(m.prior->>'master')::numeric)/100
      FROM private.rabota_order_money_events m JOIN public.rabota_orders o ON o.id=m.order_id
      WHERE p_role='master' AND o.assigned_user_id=p_member AND m.wallet AND m.action='correct'
   UNION ALL
   SELECT t.occurred_at,t.delta FROM private.rabota_payroll_travel_events t
      WHERE p_role='master' AND t.master_user_id=p_member
   UNION ALL
   SELECT (v->>'occurred_at')::timestamptz,(v->>'amount')::numeric*k.sign
      FROM (VALUES ('held',-1),('payroll_reallocated',1)) k(field,sign)
      CROSS JOIN LATERAL jsonb_array_elements(private.rabota_order_payroll_events(p_member,k.field)) v
      WHERE p_role='master'
   UNION ALL
   SELECT f.created_at,-f.amount FROM public.rabota_finance_operations f
      WHERE f.master_user_id=p_member AND f.voided_at IS NULL
        AND ((p_role='manager' AND f.kind='manager_payout') OR (p_role='helper' AND f.kind='helper_payout'))
   UNION ALL
   SELECT f.created_at,-f.amount FROM private.rabota_payroll_policy_v3 t
      CROSS JOIN LATERAL private.rabota_payroll_operations_v3(p_member,t.activated_at) f WHERE p_role='master'
 ), history AS (
   SELECT sum(amount) OVER (ORDER BY ts DESC) AS later FROM events WHERE ts>p_stamp
 )
 SELECT greatest(0,max(later)*100)::bigint FROM history
$$;

CREATE FUNCTION private.rabota_payment_post(a private.rabota_payment_actions, p_role text,p_memo text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  leg record;
  operation uuid;
  keys uuid[]:='{}';
BEGIN
  FOR leg IN SELECT * FROM (VALUES
      ('cash',a.cash_request,-a.cash/100::numeric),('card',a.card_request,-a.card/100::numeric)
    ) AS parts(method,request,amount) WHERE request IS NOT NULL ORDER BY method DESC
  LOOP
    IF a.kind='expense' THEN
      operation:=public.rabota_record_expense_v2(leg.amount,p_memo,leg.request,leg.method);
    ELSIF p_role='master' THEN
      operation:=(public.rabota_payroll_payout_v3(leg.amount,leg.method,p_memo,leg.request,a.member_id)->>'id')::uuid;
    ELSIF p_role='manager' THEN
      operation:=(public.rabota_manager_payroll_payout_v1(a.member_id,leg.amount,leg.method,p_memo,leg.request)->>'id')::uuid;
    ELSIF p_role='helper' THEN
      operation:=(public.rabota_helper_payout_v1(a.member_id,leg.amount,leg.method,p_memo,leg.request)->>'id')::uuid;
    ELSE
      RAISE EXCEPTION 'Проверьте сотрудника' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS(SELECT FROM public.rabota_finance_operations f WHERE f.id=operation
          AND f.request_id=leg.request AND f.voided_at IS NULL) THEN
      RAISE EXCEPTION 'Не удалось подтвердить проведение операции' USING ERRCODE='23514';
    END IF;
    keys:=array_append(keys,operation);
  END LOOP;
  UPDATE private.rabota_payment_actions SET finance_ids=keys WHERE id=a.id;
END $$;

-- JSON numbers only. Never round a fractional kopeck or interpret an empty
-- string, a missing field or JSON null as zero.
CREATE FUNCTION private.rabota_payment_number(v jsonb) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
BEGIN
  IF jsonb_typeof(v) IS DISTINCT FROM 'number' OR v::numeric<>trunc(v::numeric)
     OR abs(v::numeric)>9007199254740991 THEN
    RAISE EXCEPTION 'Укажите сумму с точностью до копейки' USING ERRCODE='22023';
  END IF;
  RETURN v::bigint;
END $$;

CREATE FUNCTION private.rabota_payment_write(
  p_action text,p_request uuid,p_data jsonb,p_stock jsonb,p_old private.rabota_payment_actions
) RETURNS uuid LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  item private.rabota_payment_actions%rowtype;
  fields text[]:=ARRAY['cash','card','date','note'];
  stamp timestamptz:=clock_timestamp();
  today date:=(stamp AT TIME ZONE 'Europe/Moscow')::date;
  start_at timestamptz:=(p_stock->>'started_at')::timestamptz;
  day date;
  v_cash bigint:=0;
  v_card bigint:=0;
  v_order uuid;
  v_number integer;
  v_person uuid;
  v_role text;
  due bigint;
  v_title text;
  memo text:=btrim(coalesce(p_data->>'note',''));
  cat private.rabota_payment_categories%rowtype;
  kind text:=CASE WHEN p_action='void' THEN p_old.kind ELSE p_action END;
  delta bigint;
  shortage bigint;
BEGIN
  IF p_action='void' THEN
    fields:=ARRAY['id','reason'];
  ELSE
    IF p_old.id IS NOT NULL THEN fields:=fields||ARRAY['replace_id','reason']; END IF;
    IF jsonb_typeof(p_data->'date') IS DISTINCT FROM 'string' OR
       p_data->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
      RAISE EXCEPTION 'Проверьте дату операции' USING ERRCODE='22023';
    END IF;
    day:=(p_data->>'date')::date;
    IF day NOT BETWEEN (start_at AT TIME ZONE 'Europe/Moscow')::date AND today THEN
      RAISE EXCEPTION 'Укажите дату с начала учёта по сегодняшний день' USING ERRCODE='23514';
    END IF;
    IF day=(p_old.at_time AT TIME ZONE 'Europe/Moscow')::date THEN
      stamp:=p_old.at_time;
    ELSIF day<today THEN
      -- A salary can cover work completed throughout the selected day.
      stamp:=greatest(start_at,(day+CASE WHEN kind='payout' THEN time '23:59:59.999998'
                       ELSE time '12:00' END) AT TIME ZONE 'Europe/Moscow');
    END IF;
    IF p_data?'note' AND (jsonb_typeof(p_data->'note')<>'string' OR length(p_data->>'note')>160) THEN
      RAISE EXCEPTION 'Комментарий должен быть не длиннее 160 символов' USING ERRCODE='22023';
    END IF;
    v_cash:=private.rabota_payment_number(p_data->'cash');
    v_card:=private.rabota_payment_number(p_data->'card');
    IF greatest(abs(v_cash),abs(v_card))>1000000000 OR
       (kind<>'transfer' AND least(v_cash,v_card)<0) OR
       (kind NOT IN ('adjust','transfer') AND v_cash+v_card NOT BETWEEN 1 AND 1000000000) THEN
      RAISE EXCEPTION 'Проверьте сумму и разбивку. Лимит 10 000 000 ₽' USING ERRCODE='23514';
    END IF;
    CASE kind
      WHEN 'deposit' THEN v_title:='Внесение личных средств';
      WHEN 'withdraw' THEN v_title:='Личное изъятие';
      WHEN 'transfer' THEN
        IF v_cash+v_card<>0 OR v_cash=0 THEN
          RAISE EXCEPTION 'Укажите одинаковые суммы списания и зачисления' USING ERRCODE='23514';
        END IF;
        v_title:=CASE WHEN v_cash<0 THEN 'Наличные → Карта' ELSE 'Карта → Наличные' END;
      WHEN 'adjust' THEN
        fields:=fields||ARRAY['expected_cash','expected_card'];
        IF day<>today OR memo !~ '[^[:space:]]' OR p_old.id IS NOT NULL THEN
          RAISE EXCEPTION 'Укажите причину сверки на сегодня' USING ERRCODE='23514';
        END IF;
        IF private.rabota_payment_number(p_data->'expected_cash') IS DISTINCT FROM (p_stock->>'cash')::bigint
          OR private.rabota_payment_number(p_data->'expected_card') IS DISTINCT FROM (p_stock->>'card')::bigint THEN
          RAISE EXCEPTION 'Остатки изменились. Проверьте их ещё раз' USING ERRCODE='PT409';
        END IF;
        v_cash:=v_cash-(p_stock->>'cash')::bigint;
        v_card:=v_card-(p_stock->>'card')::bigint;
        IF v_cash=0 AND v_card=0 THEN RAISE EXCEPTION 'Остатки совпадают' USING ERRCODE='23514'; END IF;
        v_title:='Сверка кассы';
      WHEN 'expense' THEN
        fields:=fields||ARRAY['category_id','order_id'];
        SELECT * INTO cat FROM private.rabota_payment_categories
          WHERE id=(p_data->>'category_id')::uuid AND ordinal>0 FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Выберите категорию расхода' USING ERRCODE='23514'; END IF;
        v_title:=cat.name;
        IF cat.advertising THEN
          fields:=fields||ARRAY['months','source'];
          IF jsonb_typeof(p_data->'source') IS DISTINCT FROM 'string' OR
             p_data->>'source' NOT IN ('avito','instagram','2gis','yandex','google','vk','telegram','website',
                                        'recommendation','walk_in','regular','other','unknown')
             OR private.rabota_payment_number(p_data->'months') NOT BETWEEN 1 AND 60 THEN
            RAISE EXCEPTION 'Выберите источник рекламы и срок от 1 до 60 месяцев' USING ERRCODE='23514';
          END IF;
        END IF;
        -- Keep the exact legacy label + order suffix for existing reports,
        -- but derive it only from a real order and keep the UUID on the row.
        memo:=btrim(regexp_replace(memo,'[[:space:]]+',' ','g'));
        IF memo ~ '(^| )· Заказ №[0-9]{1,8}$' THEN
          RAISE EXCEPTION 'Выберите заказ в поле привязки' USING ERRCODE='23514';
        END IF;
        memo:='['||cat.name||']'||CASE WHEN memo<>'' THEN ' '||memo ELSE '' END;
        IF p_data?'order_id' THEN
          SELECT o.id,o.order_number INTO v_order,v_number FROM public.rabota_orders o
            WHERE o.id=(p_data->>'order_id')::uuid AND o.order_number BETWEEN 1 AND 99999999 FOR SHARE;
          IF NOT FOUND THEN RAISE EXCEPTION 'Заказ не найден' USING ERRCODE='23514'; END IF;
          memo:=memo||' · Заказ №'||v_number;
        END IF;
      WHEN 'payout' THEN
        fields:=fields||ARRAY['member_id'];
        v_person:=(p_data->>'member_id')::uuid;
        PERFORM private.rabota_payment_check_pay(v_person,stamp,'{}');
        SELECT t.role,'Зарплата · '||t.name,t.due INTO v_role,v_title,due
          FROM private.rabota_payment_staff_totals() t
          WHERE t.id=v_person AND t.active AND NOT t.review AND t.id<>auth.uid() AND t.due>=v_cash+v_card;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Проверьте сотрудника, сумму к выплате и незакрытые сверки' USING ERRCODE='23514';
        END IF;
        IF (day<today OR p_old.id IS NOT NULL)
           AND v_cash+v_card>due-private.rabota_payment_later_earnings(v_person,v_role,stamp) THEN
          RAISE EXCEPTION 'Выплата превышает долг на выбранную дату. Проверьте сумму и дату' USING ERRCODE='23514';
        END IF;
        IF v_role='master' AND NOT EXISTS(
           SELECT FROM private.rabota_payroll_policy_v3 WHERE activated_at<=stamp) THEN
          RAISE EXCEPTION 'Дата выплаты раньше начала расчёта зарплаты' USING ERRCODE='23514';
        END IF;
        memo:=coalesce(nullif(memo,''),'Выплата зарплаты');
      ELSE RAISE EXCEPTION 'Неизвестная операция' USING ERRCODE='22023';
    END CASE;
    IF kind IN ('expense','payout','withdraw') THEN v_cash:=-v_cash; v_card:=-v_card; END IF;
  END IF;
  IF kind IN ('withdraw','deposit') THEN
    fields:=array_append(fields,'confirm');
    IF p_data?'confirm' AND jsonb_typeof(p_data->'confirm')<>'boolean' THEN
      RAISE EXCEPTION 'Проверьте подтверждение' USING ERRCODE='22023';
    END IF;
    delta:=v_cash+v_card-coalesce(p_old.cash+p_old.card,0);
    shortage:=(p_stock->>'salary_due')::bigint-(p_stock->>'cash')::bigint-(p_stock->>'card')::bigint-delta;
    IF p_data->'confirm'='true'::jsonb THEN
      fields:=array_append(fields,'expected_free');
      IF private.rabota_payment_number(p_data->'expected_free') IS DISTINCT FROM -shortage-delta THEN
        RAISE EXCEPTION 'Остатки изменились. Обновите Платежи и проверьте сумму ещё раз' USING ERRCODE='PT409';
      END IF;
    END IF;
    -- If a physical box goes negative the normal balance guard must reject
    -- it outright. Never offer an override for missing physical money.
    IF delta<0 AND shortage>0 AND NOT coalesce((p_data->>'confirm')::boolean,false)
       AND (p_stock->>'cash')::bigint+v_cash>=coalesce(p_old.cash,0)
       AND (p_stock->>'card')::bigint+v_card>=coalesce(p_old.card,0) THEN
      RAISE EXCEPTION 'На зарплаты не хватит % ₽',replace(round(shortage::numeric/100,2)::text,'.',',') USING ERRCODE='23514';
    END IF;
  END IF;
  IF p_data-fields<>'{}'::jsonb THEN
    RAISE EXCEPTION 'Проверьте поля операции' USING ERRCODE='22023';
  END IF;
  IF p_action='void' THEN RETURN p_old.id; END IF;
  INSERT INTO private.rabota_payment_actions(
    request_id,kind,actor,at_time,cash,card,title,input,order_id,order_number,category_id,member_id,
    cash_request,card_request,replaces
  ) VALUES(
    p_request,kind,auth.uid(),stamp,v_cash,v_card,v_title,p_data,v_order,v_number,cat.id,v_person,
    CASE WHEN kind IN ('payout','expense') AND v_cash<>0 THEN gen_random_uuid() END,
    CASE WHEN kind IN ('payout','expense') AND v_card<>0 THEN gen_random_uuid() END,
    p_old.id
  ) RETURNING * INTO item;
  IF kind IN ('payout','expense') THEN PERFORM private.rabota_payment_post(item,v_role,memo); END IF;
  RETURN item.id;
END $$;


CREATE FUNCTION private.rabota_payment_action_v1(p_action text,p_request_id uuid,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE
  actor_id uuid:=auth.uid();
  receipt private.rabota_payment_commands%rowtype;
  prior private.rabota_payment_actions%rowtype;
  stock jsonb;
  reason text;
  previous jsonb;
  answer jsonb;
BEGIN
  IF actor_id IS NULL OR private.rabota_my_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Платежи доступны владельцу' USING ERRCODE='42501';
  END IF;
  PERFORM private.rabota_payments_lock();
  IF private.rabota_staff_order_or_push_actor() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Проверьте доступ' USING ERRCODE='42501';
  END IF;
  IF p_request_id IS NULL OR p_action IS NULL OR jsonb_typeof(p_data) IS DISTINCT FROM 'object'
    OR octet_length(p_data::text)>8192 THEN
    RAISE EXCEPTION 'Проверьте данные операции' USING ERRCODE='22023';
  END IF;
  SELECT * INTO receipt FROM private.rabota_payment_commands WHERE request_id=p_request_id;
  IF p_action='check' THEN
    IF p_data<>'{}'::jsonb THEN RAISE EXCEPTION 'Проверьте номер запроса' USING ERRCODE='22023'; END IF;
    RETURN CASE WHEN receipt.actor=actor_id THEN receipt.result ELSE '{"ok":false}'::jsonb END;
  ELSIF FOUND THEN
    IF (receipt.actor,receipt.action,receipt.input) IS DISTINCT FROM (actor_id,p_action,p_data) THEN
      RAISE EXCEPTION 'Идентификатор уже использован для другой операции' USING ERRCODE='23505';
    END IF;
    RETURN receipt.result;
  END IF;

  IF p_action='start' THEN
    IF p_data-ARRAY['cash','card','version']<>'{}'::jsonb OR jsonb_typeof(p_data->'version') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'Обновите Платежи и проверьте остатки' USING ERRCODE='22023';
    END IF;
    answer:=private.rabota_payments_begin_v1(private.rabota_payment_number(p_data->'cash'),
      private.rabota_payment_number(p_data->'card'),p_request_id,p_data->>'version');
  ELSIF private.rabota_payments_started() IS NULL THEN
    RAISE EXCEPTION 'Сначала укажите остатки наличных и карты' USING ERRCODE='23514';
  ELSIF p_action='category' THEN
    previous:=private.rabota_payment_categories_v1();
    answer:=private.rabota_payment_category_save(p_data);
  ELSIF p_action IN ('adjust','deposit','withdraw','transfer','expense','payout','void') THEN
    stock:=private.rabota_payments_stock();
    IF p_action='void' OR p_data?'replace_id' THEN
      reason:=btrim(p_data->>'reason');
      IF p_action='adjust' OR jsonb_typeof(p_data->'reason') IS DISTINCT FROM 'string'
         OR length(reason) NOT BETWEEN 1 AND 240 OR reason !~ '[^[:space:]]' THEN
        RAISE EXCEPTION 'Укажите причину исправления или отмены до 240 символов' USING ERRCODE='22023';
      END IF;
      prior:=private.rabota_payment_retire(
        (CASE WHEN p_action='void' THEN p_data->>'id' ELSE p_data->>'replace_id' END)::uuid,
         p_action,p_request_id,reason);
      previous:=to_jsonb(prior);
    END IF;
    answer:=jsonb_build_object('ok',true,'id',private.rabota_payment_write(p_action,p_request_id,p_data,stock,prior));
  ELSE
    RAISE EXCEPTION 'Неизвестная операция' USING ERRCODE='22023';
  END IF;
  INSERT INTO private.rabota_payment_commands(request_id,actor,action,input,previous,result)
    VALUES(p_request_id,actor_id,p_action,p_data,previous,answer);
  RETURN answer;
END $$;

CREATE FUNCTION public.rabota_payment_action_v1(p_action text,p_request_id uuid,p_data jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_payment_action_v1(p_action,p_request_id,p_data);

REVOKE ALL ON FUNCTION private.rabota_payment_categories_v1(),private.rabota_payments_manual_v1(),
  private.rabota_payment_category_sync(),private.rabota_payment_category_save(jsonb),
  private.rabota_payment_can_void(public.rabota_finance_operations,public.rabota_finance_operations),
  private.rabota_payment_leg_guard(),private.rabota_payment_check_pay(uuid,timestamptz,uuid[]),
  private.rabota_payment_retire(uuid,text,uuid,text),private.rabota_payment_later_earnings(uuid,text,timestamptz),
  private.rabota_payment_post(private.rabota_payment_actions,text,text),private.rabota_payment_number(jsonb),
  private.rabota_payment_write(text,uuid,jsonb,jsonb,private.rabota_payment_actions),
  private.rabota_payment_action_v1(text,uuid,jsonb),public.rabota_payment_action_v1(text,uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_payment_action_v1(text,uuid,jsonb),
  public.rabota_payment_action_v1(text,uuid,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
