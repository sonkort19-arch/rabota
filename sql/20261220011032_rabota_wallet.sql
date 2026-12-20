-- Settlements use kopecks, including all amounts in JSON. The existing receipt
-- remains the sale. Only the company's expense share is a business cost.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='45s';

CREATE TABLE private.rabota_wallet_issues (
  version timestamptz, order_number integer, amount bigint,
  id uuid PRIMARY KEY,
  kind text NOT NULL,
  reason text NOT NULL,
  resolved_at timestamptz
);

CREATE TABLE private.rabota_wallet_journal (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('payment','refund','correction','expense','void','transfer')),
  source_id uuid NOT NULL,
  order_id uuid REFERENCES public.rabota_orders(id),
  delta bigint NOT NULL,
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail)='object'),
  actor uuid, actor_name text,
  created_at timestamptz NOT NULL CHECK (created_at >= '2026-12-20 00:00:00+03'::timestamptz),
  UNIQUE (kind,source_id),
  CHECK ((kind IN ('payment','refund','correction')) = (order_id IS NOT NULL))
);
CREATE INDEX rabota_wallet_order_journal ON private.rabota_wallet_journal(order_id,id)
  WHERE order_id IS NOT NULL;
CREATE UNIQUE INDEX rabota_wallet_single_payment ON private.rabota_wallet_journal(order_id)
  WHERE kind='payment';
CREATE UNIQUE INDEX rabota_wallet_single_refund ON private.rabota_wallet_journal(order_id)
  WHERE kind='refund';

-- Immutable entries and a closed interval preserve each snapshot. A later
-- payment cannot enter a previously closed interval, even if backdated.
CREATE TABLE private.rabota_wallet_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  direction text NOT NULL CHECK (direction IN ('to_company','to_master')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected')),
  amount bigint NOT NULL CHECK (amount>0),
  cash bigint CHECK (cash BETWEEN 0 AND amount),
  card bigint GENERATED ALWAYS AS (amount-cash) STORED,
  sender_id uuid NOT NULL, sender text NOT NULL,
  receiver_id uuid, receiver text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_at timestamptz, reason text,
  prior_id bigint NOT NULL,
  cutoff_id bigint NOT NULL REFERENCES private.rabota_wallet_journal(id),
  opening bigint NOT NULL,
  CHECK (prior_id < cutoff_id),
  CHECK (sender_id <> receiver_id),
  CHECK ((status='pending') = (receiver_id IS NULL AND decided_at IS NULL)),
  CHECK (cash IS NOT NULL OR (direction='to_company' AND status<>'confirmed')),
  CHECK (status<>'rejected' OR length(btrim(reason))>0)
);
CREATE UNIQUE INDEX rabota_wallet_single_pending ON private.rabota_wallet_transfers((1))
  WHERE status='pending';
CREATE UNIQUE INDEX rabota_wallet_single_confirmation ON private.rabota_wallet_transfers(cutoff_id)
  WHERE status='confirmed';

CREATE TABLE private.rabota_wallet_expenses (
  revision integer NOT NULL DEFAULT 1,
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected','void')),
  author_id uuid NOT NULL, author text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reviewer_id uuid, reviewer text, decided_at timestamptz, reason text,
  voided_at timestamptz, voided_by uuid,
  amount bigint NOT NULL CHECK (amount BETWEEN 1 AND 1000000000),
  purpose text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 240),
  linked_order uuid REFERENCES public.rabota_orders(id),
  payer text NOT NULL CHECK (payer IN ('master','company')),
  method text CHECK (method IN ('cash','card')),
  allocation text CHECK (allocation IN ('half','company','master')),
  company bigint CHECK (company BETWEEN 0 AND amount),
  master bigint GENERATED ALWAYS AS (amount-company) STORED,
  operation_id uuid UNIQUE REFERENCES public.rabota_finance_operations(id),
  CHECK (payer='master' OR method IS NOT NULL),
  CHECK ((status IN ('confirmed','void')) = (company IS NOT NULL)),
  CHECK (company IS NULL OR (allocation IS NOT NULL AND ((company>0)=(operation_id IS NOT NULL)))),
  CHECK ((status='void')=(voided_at IS NOT NULL))
);
CREATE INDEX rabota_wallet_expense_pending ON private.rabota_wallet_expenses(author_id)
  WHERE status='pending';

-- No public URLs. Receipt bytes never enter list responses, audit or push.
CREATE TABLE private.rabota_wallet_receipts (
  expense_id uuid PRIMARY KEY REFERENCES private.rabota_wallet_expenses(id),
  media_type text NOT NULL CHECK (media_type IN ('image/jpeg','image/webp','image/png')),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 12 AND 2097152)
);
CREATE TABLE private.rabota_wallet_requests (
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  actor_name text NOT NULL,
  request_id uuid PRIMARY KEY,
  actor uuid NOT NULL,
  action text NOT NULL,
  fingerprint bytea NOT NULL,
  result jsonb NOT NULL,
  previous jsonb, current_record jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE private.rabota_wallet_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient uuid NOT NULL,
  kind text NOT NULL,
  source_id uuid NOT NULL,
  detail jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  claimed_at timestamptz, finished_at timestamptz, delivered boolean
);
CREATE INDEX rabota_wallet_recipient ON private.rabota_wallet_notices(recipient,created_at DESC);
CREATE INDEX rabota_wallet_notice_event ON private.rabota_wallet_notices(recipient,source_id,created_at DESC);
CREATE INDEX rabota_wallet_outbox ON private.rabota_wallet_notices(created_at) WHERE claimed_at IS NULL;

DO $secure$
DECLARE rel regclass;
BEGIN
  FOREACH rel IN ARRAY ARRAY[
    'private.rabota_wallet_issues'::regclass,'private.rabota_wallet_journal'::regclass,
    'private.rabota_wallet_transfers'::regclass,'private.rabota_wallet_expenses'::regclass,
    'private.rabota_wallet_receipts'::regclass,'private.rabota_wallet_requests'::regclass,
    'private.rabota_wallet_notices'::regclass
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',rel);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,anon,authenticated,service_role',rel);
  END LOOP;
END $secure$;
REVOKE ALL ON SEQUENCE private.rabota_wallet_journal_id_seq,private.rabota_wallet_requests_seq_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.rabota_wallet_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  RAISE EXCEPTION 'Закрытый журнал. Добавьте отдельную корректировку' USING ERRCODE='55000';
END $$;
CREATE TRIGGER rabota_wallet_immutable_journal BEFORE UPDATE OR DELETE OR TRUNCATE
  ON private.rabota_wallet_journal FOR EACH STATEMENT EXECUTE FUNCTION private.rabota_wallet_immutable();
CREATE TRIGGER rabota_wallet_immutable_requests BEFORE UPDATE OR DELETE OR TRUNCATE
  ON private.rabota_wallet_requests FOR EACH STATEMENT EXECUTE FUNCTION private.rabota_wallet_immutable();

CREATE FUNCTION private.rabota_wallet_lock()
RETURNS void LANGUAGE sql VOLATILE SET search_path='' AS $$
  SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rabota.wallet.v1',0))
$$;

CREATE FUNCTION private.rabota_wallet_order_status(p_order_id uuid)
RETURNS text LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce((
    SELECT t.status
      FROM private.rabota_wallet_journal j
      JOIN private.rabota_wallet_transfers t ON j.id>t.prior_id AND j.id<=t.cutoff_id
    WHERE j.order_id=p_order_id AND t.status<>'rejected'
    ORDER BY t.status='confirmed' DESC LIMIT 1
  ),'open')
$$;

-- Caller obtains the actor row under FOR SHARE after serializing the ledger.
CREATE FUNCTION private.rabota_wallet_actor()
RETURNS text LANGUAGE plpgsql VOLATILE SET search_path='' AS $$
DECLARE r text := private.rabota_staff_order_or_push_actor();
BEGIN
  IF auth.uid() IS NULL OR r IS NULL OR private.rabota_wallet_master() IS NULL
      OR private.rabota_can('wallet.enabled') IS NOT TRUE THEN
    RAISE EXCEPTION 'Нет доступа к кассе' USING ERRCODE='42501';
  END IF;
  RETURN r;
END $$;

CREATE FUNCTION private.rabota_wallet_name(p_actor uuid)
RETURNS text LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce(nullif(btrim(m.full_name),''),nullif(btrim(m.master_name),''),
                  CASE m.role WHEN 'owner' THEN 'Владелец' ELSE 'Сотрудник' END)
    FROM public.rabota_members m WHERE m.user_id=p_actor
$$;

CREATE FUNCTION private.rabota_wallet_notify(p_kind text,p_source uuid,p_detail jsonb,p_target uuid DEFAULT NULL)
RETURNS void LANGUAGE sql SET search_path='' AS $$
  INSERT INTO private.rabota_wallet_notices(recipient,kind,source_id,detail)
  SELECT m.user_id,p_kind,p_source,
    CASE WHEN m.role='owner' THEN p_detail ELSE
      jsonb_strip_nulls(jsonb_build_object('status',p_detail->'status',
        'amount',p_detail->'amount','reason',p_detail->'reason')) END
  FROM public.rabota_members m
  WHERE m.active AND m.archived_at IS NULL AND m.blocked_at IS NULL
    AND private.rabota_can_for(m.user_id,'wallet.enabled')
    AND (m.role='owner' OR m.user_id=p_target OR
      (p_kind='expense' AND p_detail->>'status'='pending' AND m.user_id<>auth.uid()
        AND (private.rabota_can_for(m.user_id,'wallet.allocate')
          OR private.rabota_can_for(m.user_id,'wallet.approve')
          OR private.rabota_can_for(m.user_id,'wallet.expense_reject'))) OR
      (p_kind='transfer' AND p_detail->>'status'='pending' AND p_detail->>'direction'='to_company'
        AND m.user_id<>auth.uid()
        AND (private.rabota_can_for(m.user_id,'wallet.receive')
          OR private.rabota_can_for(m.user_id,'wallet.reject'))))
$$;

CREATE FUNCTION private.rabota_wallet_append(p_kind text,p_source_id uuid,p_order_id uuid,p_delta bigint,
    p_detail jsonb,p_at timestamptz DEFAULT clock_timestamp(),p_actor uuid DEFAULT auth.uid())
RETURNS bigint LANGUAGE plpgsql SET search_path='' AS $$
DECLARE entry_id bigint;
BEGIN
  PERFORM private.rabota_wallet_lock();
  IF p_at < '2026-12-20 00:00:00+03'::timestamptz THEN
    RAISE EXCEPTION 'Расчёты до начала учёта закрыты' USING ERRCODE='23514';
  END IF;
  IF p_order_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.rabota_orders WHERE id=p_order_id AND assigned_user_id=private.rabota_wallet_master()
  ) THEN
    RAISE EXCEPTION 'Заказ не относится к этой кассе' USING ERRCODE='23514';
  END IF;
  INSERT INTO private.rabota_wallet_journal(kind,source_id,order_id,delta,detail,actor,actor_name,created_at)
    VALUES(p_kind,p_source_id,p_order_id,p_delta,p_detail,p_actor,private.rabota_wallet_name(p_actor),p_at)
    ON CONFLICT(kind,source_id) DO NOTHING RETURNING id INTO entry_id;
  IF entry_id IS NULL THEN
    SELECT id INTO entry_id FROM private.rabota_wallet_journal
      WHERE kind=p_kind AND source_id=p_source_id AND order_id IS NOT DISTINCT FROM p_order_id
        AND delta=p_delta AND detail=p_detail;
    IF entry_id IS NULL THEN
      RAISE EXCEPTION 'Реквизиты проведённой операции отличаются' USING ERRCODE='23505';
    END IF;
  ELSIF auth.uid() IS NOT NULL AND (p_kind IN ('correction','refund') OR
        (p_kind='payment' AND ((p_detail->>'discount')::bigint>0 OR p_detail->>'volume_changed'='true'))) THEN
    PERFORM private.rabota_wallet_notify(p_kind,p_source_id,p_detail||
      jsonb_build_object('delta',p_delta,'actor',private.rabota_wallet_name(auth.uid()),'order_id',p_order_id));
  END IF;
  RETURN entry_id;
END $$;

CREATE FUNCTION private.rabota_wallet_guard_expense()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.rabota_wallet_expenses WHERE operation_id=OLD.id AND status<>'void') THEN
    RAISE EXCEPTION 'Отмените связанный расход в кассе Рауля с указанием причины' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_wallet_guard_expense BEFORE UPDATE OR DELETE ON public.rabota_finance_operations
  FOR EACH ROW WHEN (OLD.kind='expense') EXECUTE FUNCTION private.rabota_wallet_guard_expense();

-- The accounting ledger contains the company share exactly once. Outgoing
-- physical cash is the full purchase only when the company actually paid.
CREATE FUNCTION private.rabota_wallet_totals()
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  WITH transfers AS (
    SELECT coalesce(sum(CASE direction WHEN 'to_company' THEN cash ELSE -cash END),0) AS cash,
           coalesce(sum(CASE direction WHEN 'to_company' THEN card ELSE -card END),0) AS card
      FROM private.rabota_wallet_transfers WHERE status='confirmed'
  ), purchases AS (
    SELECT coalesce(sum(amount) FILTER (WHERE status='confirmed' AND payer='company' AND method='cash'),0) AS cash,
           coalesce(sum(amount) FILTER (WHERE status='confirmed' AND payer='company' AND method='card'),0) AS card,
           coalesce(jsonb_agg(jsonb_build_object('id',id,'amount',amount,'method',method,'payer',payer,
              'master',master,'company',company,'created_at',created_at,'status',status,'purpose',purpose,
              'operation_id',operation_id) ORDER BY created_at,id),'[]') AS items
      FROM private.rabota_wallet_expenses WHERE status IN ('confirmed','void')
  )
  SELECT jsonb_build_object('cash',t.cash-p.cash,'card',t.card-p.card,'expenses',p.items)
    FROM transfers t CROSS JOIN purchases p WHERE private.rabota_my_role()='owner'
$$;


CREATE FUNCTION private.rabota_wallet_save_receipt(p_id uuid,p_data text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE mime text; body bytea;
BEGIN
  IF p_data IS NULL THEN RETURN; END IF;
  IF length(p_data)>2796240 OR p_data !~ '^data:image/(jpeg|png|webp);base64,' THEN
    RAISE EXCEPTION 'Нужна фотография чека до 2 МБ' USING ERRCODE='23514';
  END IF;
  mime:=split_part(substr(p_data,6),';',1);
  body:=decode(substr(p_data,strpos(p_data,',')+1),'base64');
  IF octet_length(body) NOT BETWEEN 12 AND 2097152 OR NOT (
      (mime='image/jpeg' AND substring(body,1,3)=decode('ffd8ff','hex'))
      OR (mime='image/png' AND substring(body,1,8)=decode('89504e470d0a1a0a','hex'))
      OR (mime='image/webp' AND substring(body,1,4)=decode('52494646','hex')
         AND substring(body,9,4)=decode('57454250','hex'))) THEN
    RAISE EXCEPTION 'Неверный формат фотографии чека' USING ERRCODE='23514';
  END IF;
  INSERT INTO private.rabota_wallet_receipts(expense_id,media_type,content) VALUES(p_id,mime,body);
END $$;

CREATE FUNCTION private.rabota_wallet_transfer_command(p_action text,p_data jsonb)
RETURNS private.rabota_wallet_transfers LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  t private.rabota_wallet_transfers%ROWTYPE;
  actor uuid:=auth.uid();
  master_id uuid:=private.rabota_wallet_master();
  amount_requested bigint:=(p_data->>'amount')::bigint;
  cash_part bigint:=(p_data->>'cash')::bigint;
  explanation text:=nullif(btrim(p_data->>'reason'),'');
  balance bigint;
  revision bigint;
  prior bigint;
  opening_balance bigint;
BEGIN
  IF p_action IN ('send','reverse') THEN
    IF (p_action='send' AND actor<>master_id) OR (p_action='reverse' AND actor=master_id) THEN
      RAISE EXCEPTION 'Неверное направление передачи' USING ERRCODE='42501';
    END IF;
    IF EXISTS (SELECT 1 FROM private.rabota_wallet_transfers WHERE status='pending') THEN
      RAISE EXCEPTION 'Предыдущая передача ожидает подтверждения' USING ERRCODE='23514';
    END IF;
    IF EXISTS (SELECT 1 FROM private.rabota_wallet_issues WHERE resolved_at IS NULL) THEN
      RAISE EXCEPTION 'До передачи нужна сверка спорных записей' USING ERRCODE='23514';
    END IF;
    IF p_action='send' AND EXISTS (SELECT 1 FROM private.rabota_wallet_expenses WHERE status='pending') THEN
      RAISE EXCEPTION 'Передача станет доступна после проверки расходов' USING ERRCODE='23514';
    END IF;
    SELECT coalesce(sum(delta),0),coalesce(max(id),0) INTO balance,revision
      FROM private.rabota_wallet_journal;
    IF revision IS DISTINCT FROM (p_data->>'revision')::bigint OR
      amount_requested IS DISTINCT FROM abs(balance) OR
      (p_action='send' AND balance<=0) OR (p_action='reverse' AND balance>=0) THEN
      RAISE EXCEPTION 'Баланс изменился. Обновите экран и проверьте сумму заново' USING ERRCODE='40001';
    END IF;
    IF (p_action='send' AND cash_part IS NOT NULL) OR
       (p_action='reverse' AND (cash_part BETWEEN 0 AND amount_requested) IS NOT TRUE) THEN
      RAISE EXCEPTION 'Проверьте разбивку передачи' USING ERRCODE='23514';
    END IF;
    SELECT coalesce(max(cutoff_id),0) INTO prior FROM private.rabota_wallet_transfers WHERE status='confirmed';
    SELECT coalesce(sum(delta),0) INTO opening_balance FROM private.rabota_wallet_journal WHERE id<=prior;
    INSERT INTO private.rabota_wallet_transfers(direction,amount,cash,sender_id,sender,prior_id,cutoff_id,opening)
      VALUES(CASE p_action WHEN 'send' THEN 'to_company' ELSE 'to_master' END,
         amount_requested,cash_part,actor,private.rabota_wallet_name(actor),prior,revision,opening_balance)
      RETURNING * INTO t;
  ELSE
    SELECT * INTO t FROM private.rabota_wallet_transfers WHERE id=(p_data->>'id')::uuid FOR UPDATE;
    IF NOT FOUND OR t.sender_id=actor OR (t.direction='to_master')<>(actor=master_id) THEN
      RAISE EXCEPTION 'Подтверждать может только получатель' USING ERRCODE='42501';
    END IF;
    IF t.status<>'pending' OR amount_requested<>t.amount THEN
      RAISE EXCEPTION 'Передача уже обработана или сумма не совпадает' USING ERRCODE='40001';
    END IF;
    IF p_action='receive' THEN
      IF t.direction='to_master' THEN
        IF cash_part IS NOT NULL AND cash_part<>t.cash THEN
          RAISE EXCEPTION 'Нельзя менять разбивку отправителя' USING ERRCODE='23514';
        END IF;
        cash_part:=t.cash;
      END IF;
      IF (cash_part BETWEEN 0 AND t.amount) IS NOT TRUE THEN
        RAISE EXCEPTION 'Проверьте сумму наличными' USING ERRCODE='23514';
      END IF;
      explanation:=NULL;
    ELSE
      IF explanation IS NULL THEN
        RAISE EXCEPTION 'Укажите причину отклонения' USING ERRCODE='23514';
      END IF;
      cash_part:=t.cash;
    END IF;
    UPDATE private.rabota_wallet_transfers SET receiver_id=actor,receiver=private.rabota_wallet_name(actor),
      status=CASE p_action WHEN 'receive' THEN 'confirmed' ELSE 'rejected' END,
      reason=explanation,decided_at=clock_timestamp(),cash=cash_part WHERE id=t.id RETURNING * INTO t;
    IF t.status='confirmed' THEN
      PERFORM private.rabota_wallet_append('transfer',t.id,NULL,
        CASE t.direction WHEN 'to_company' THEN -t.amount ELSE t.amount END,
        jsonb_build_object('amount',t.amount,'direction',t.direction,'cash',t.cash,'card',t.card,
                           'sender',t.sender,'receiver',t.receiver),t.decided_at);
    END IF;
  END IF;
  PERFORM private.rabota_wallet_notify('transfer',t.id,to_jsonb(t),
    CASE WHEN t.status<>'pending' THEN t.sender_id WHEN t.direction='to_master' THEN master_id END);
  RETURN t;
END $$;

CREATE FUNCTION private.rabota_wallet_expense_command(p_action text,p_data jsonb)
RETURNS private.rabota_wallet_expenses LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  e private.rabota_wallet_expenses%ROWTYPE;
  actor uuid:=auth.uid();
  master_id uuid:=private.rabota_wallet_master();
  owner_role boolean:=private.rabota_staff_order_or_push_actor()='owner';
  amount_requested bigint:=(p_data->>'amount')::bigint;
  chosen text:=p_data->>'allocation';
  paid_by text:=coalesce(p_data->>'payer','master');
  pay_method text:=p_data->>'method';
  purpose_value text:=nullif(btrim(p_data->>'purpose'),'');
  explanation text:=nullif(btrim(p_data->>'reason'),'');
  direct boolean:=false;
  cost bigint;
  operation uuid;
  linked_id uuid;
  linked_number text;
  accounting_note text;
  delta bigint;
BEGIN
  IF chosen IS NOT NULL AND chosen NOT IN ('company','master','half') THEN
    RAISE EXCEPTION 'Выберите распределение расхода' USING ERRCODE='23514';
  END IF;
  IF p_action='expense' THEN
    IF purpose_value IS NULL OR length(purpose_value)>240 OR amount_requested>1000000000
      OR paid_by NOT IN ('company','master') OR (pay_method IS NOT NULL AND pay_method NOT IN ('cash','card'))
      OR (paid_by='company' AND pay_method IS NULL) THEN
      RAISE EXCEPTION 'Проверьте сумму, способ оплаты и назначение расхода' USING ERRCODE='23514';
    END IF;
    IF actor=master_id AND (paid_by<>'master' OR pay_method IS NOT NULL OR chosen IS NOT NULL) THEN
      RAISE EXCEPTION 'Плательщик и распределение недоступны' USING ERRCODE='42501';
    END IF;
    direct:=owner_role OR (paid_by='company' AND private.rabota_can('wallet.expense_post'));
    IF chosen IS NOT NULL AND private.rabota_can('wallet.allocate') IS NOT TRUE THEN
      RAISE EXCEPTION 'Нет права распределять расход' USING ERRCODE='42501';
    END IF;
    -- The ordinary expense form encodes an order link in its historical
    -- note suffix. Free text in a wallet request must never attach a cost
    -- to an arbitrary order in the existing profit report.
    IF left(purpose_value,1)='[' THEN
      linked_number:=substring(purpose_value FROM ' · Заказ №([0-9]{1,8})$');
      IF linked_number IS NOT NULL AND private.rabota_finance_allowed('expenses.create',actor,NULL) THEN
        SELECT o.id INTO linked_id FROM public.rabota_orders o WHERE o.order_number=linked_number::int
          AND o.assigned_user_id=master_id AND private.rabota_order_allowed('orders.full',o.id);
        IF linked_id IS NULL THEN
          RAISE EXCEPTION 'Проверьте номер и доступ к заказу Рауля' USING ERRCODE='23514';
        END IF;
      END IF;
    END IF;
    INSERT INTO private.rabota_wallet_expenses(author_id,author,amount,purpose,payer,method,allocation,linked_order)
      VALUES(actor,private.rabota_wallet_name(actor),amount_requested,purpose_value,paid_by,pay_method,chosen,linked_id)
      RETURNING * INTO e;
    PERFORM private.rabota_wallet_save_receipt(e.id,p_data->>'receipt');
    IF direct THEN chosen:=coalesce(chosen,'half'); END IF;
  ELSE
    SELECT * INTO e FROM private.rabota_wallet_expenses WHERE id=(p_data->>'id')::uuid FOR UPDATE;
    IF NOT FOUND OR (e.author_id=actor AND p_action<>'void') THEN
      RAISE EXCEPTION 'Заявку рассматривает другой сотрудник' USING ERRCODE='42501';
    END IF;
    IF e.status<>(CASE WHEN p_action='void' THEN 'confirmed' ELSE 'pending' END)
       OR e.amount<>amount_requested OR e.revision IS DISTINCT FROM (p_data->>'revision')::integer THEN
      RAISE EXCEPTION 'Расход изменился. Проверьте сумму и распределение' USING ERRCODE='40001';
    END IF;
    IF p_action IN ('void','expense_reject') AND explanation IS NULL THEN
      RAISE EXCEPTION 'Укажите причину' USING ERRCODE='23514';
    END IF;
    IF p_action='allocate' THEN
      IF chosen IS NULL THEN RAISE EXCEPTION 'Выберите распределение' USING ERRCODE='23514'; END IF;
      UPDATE private.rabota_wallet_expenses SET allocation=chosen,revision=revision+1
        WHERE id=e.id RETURNING * INTO e;
    ELSIF p_action='expense_reject' THEN
      UPDATE private.rabota_wallet_expenses SET status='rejected',reviewer_id=actor,
        reviewer=private.rabota_wallet_name(actor),reason=explanation,decided_at=clock_timestamp(),revision=revision+1
        WHERE id=e.id RETURNING * INTO e;
    ELSIF p_action='approve' THEN
      chosen:=coalesce(chosen,e.allocation);
      IF chosen IS NULL OR (chosen IS DISTINCT FROM e.allocation AND private.rabota_can('wallet.allocate') IS NOT TRUE) THEN
        RAISE EXCEPTION 'Сначала необходимо распределить расход' USING ERRCODE='42501';
      END IF;
    ELSE
      UPDATE private.rabota_wallet_expenses SET status='void',voided_at=clock_timestamp(),
        voided_by=actor,reason=explanation,revision=revision+1 WHERE id=e.id RETURNING * INTO e;
      IF e.operation_id IS NOT NULL THEN
        UPDATE public.rabota_finance_operations SET voided_at=e.voided_at,voided_by=actor
          WHERE id=e.operation_id AND kind='expense' AND voided_at IS NULL;
        IF NOT FOUND THEN RAISE EXCEPTION 'Связанный расход не найден' USING ERRCODE='23514'; END IF;
      END IF;
    END IF;
  END IF;

  IF direct OR p_action='approve' THEN
    -- For 1.01 ₽ the company bears 0.51 ₽, the master the remaining 0.50 ₽.
    cost:=CASE chosen WHEN 'half' THEN (e.amount+1)/2 WHEN 'company' THEN e.amount ELSE 0 END;
    IF cost>0 THEN
      accounting_note:=e.purpose;
      IF e.linked_order IS NULL AND left(accounting_note,1)='[' THEN
        accounting_note:=replace(accounting_note,' · Заказ №',' — Заказ №');
      ELSIF e.linked_order IS NOT NULL AND NOT EXISTS (
        SELECT FROM public.rabota_orders o WHERE o.id=e.linked_order AND o.assigned_user_id=master_id
          AND o.order_number=substring(accounting_note FROM ' · Заказ №([0-9]{1,8})$')::int FOR SHARE
      ) THEN
        RAISE EXCEPTION 'Проверьте назначение связанного заказа' USING ERRCODE='40001';
      END IF;
      INSERT INTO public.rabota_finance_operations(kind,amount,note,created_by,request_id,payment_method)
        VALUES('expense',cost/100.0,accounting_note,e.author_id,e.id,CASE WHEN e.payer='company' THEN e.method END)
        RETURNING id INTO operation;
    END IF;
    UPDATE private.rabota_wallet_expenses SET status='confirmed',reviewer_id=actor,
      reviewer=private.rabota_wallet_name(actor),decided_at=clock_timestamp(),allocation=chosen,company=cost,
      operation_id=operation,revision=revision+1 WHERE id=e.id RETURNING * INTO e;
  END IF;

  IF e.status IN ('confirmed','void') THEN
    delta:=CASE e.payer WHEN 'master' THEN -e.company ELSE e.master END;
    PERFORM private.rabota_wallet_append(CASE WHEN e.status='void' THEN 'void' ELSE 'expense' END,
      e.id,NULL,CASE WHEN e.status='void' THEN -delta ELSE delta END,
      jsonb_build_object('amount',e.amount,'purpose',e.purpose,'company',e.company,'master',e.master,
        'allocation',e.allocation,'payer',e.payer,'method',e.method,'reason',e.reason,
        'profit_delta',CASE WHEN e.status='void' THEN e.company ELSE -e.company END),
      coalesce(e.voided_at,e.decided_at));
  END IF;
  PERFORM private.rabota_wallet_notify(CASE WHEN e.status='void' THEN 'void' ELSE 'expense' END,
    e.id,to_jsonb(e),CASE WHEN e.status='pending' THEN NULL
                           WHEN e.author_id=master_id OR direct THEN master_id ELSE e.author_id END);
  RETURN e;
END $$;


CREATE FUNCTION private.rabota_wallet_action_key(p_action text)
RETURNS text LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT CASE
    WHEN p_action IN ('receive','reject') AND auth.uid()=private.rabota_wallet_master() THEN 'wallet.confirm_reverse'
    WHEN p_action IN ('send','reverse','receive','reject','approve','allocate','expense_reject') THEN 'wallet.'||p_action
    WHEN p_action='expense' THEN 'wallet.expense_add'
    WHEN p_action='void' THEN 'wallet.expense_void' END
$$;

CREATE FUNCTION private.rabota_wallet_act_v1(p_action text,p_data jsonb,p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  key_name text;
  actor uuid:=auth.uid();
  digest_value bytea;
  prior private.rabota_wallet_requests%ROWTYPE;
  old_data jsonb;
  new_data jsonb;
  receipt jsonb;
BEGIN
  PERFORM private.rabota_wallet_lock();
  PERFORM private.rabota_wallet_actor();
  key_name:=private.rabota_wallet_action_key(p_action);
  IF key_name IS NULL OR private.rabota_can(key_name) IS NOT TRUE THEN
    RAISE EXCEPTION 'Нет права на это действие в кассе' USING ERRCODE='42501';
  END IF;
  IF p_request_id IS NULL OR jsonb_typeof(p_data) IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_data->'amount') IS DISTINCT FROM 'number'
    OR (p_data->>'amount') !~ '^[1-9][0-9]{0,14}$'
    OR (p_data->>'cash') !~ '^(0|[1-9][0-9]{0,14})$'
    OR (p_data->>'revision') !~ '^(0|[1-9][0-9]{0,14})$'
    OR (p_data->>'purpose' IS NOT NULL AND (jsonb_typeof(p_data->'purpose')<>'string' OR p_data->>'purpose' !~ '[^[:space:]]'))
    OR (p_data->>'reason' IS NOT NULL AND (jsonb_typeof(p_data->'reason')<>'string' OR p_data->>'reason' !~ '[^[:space:]]'))
    OR length(p_data->>'reason')>240 OR pg_column_size(p_data)>2800000
    OR (p_data->>'card' IS NOT NULL AND ((p_data->>'cash') IS NULL OR
       (p_data->>'card')::bigint+(p_data->>'cash')::bigint<>(p_data->>'amount')::bigint)) THEN
    RAISE EXCEPTION 'Проверьте реквизиты операции' USING ERRCODE='23514';
  END IF;
  digest_value:=sha256(convert_to(jsonb_build_array(p_action,p_data)::text,'UTF8'));
  SELECT * INTO prior FROM private.rabota_wallet_requests WHERE request_id=p_request_id;
  IF FOUND THEN
    IF prior.actor<>actor OR prior.fingerprint<>digest_value THEN
      RAISE EXCEPTION 'Номер запроса уже использован для других реквизитов' USING ERRCODE='23505';
    END IF;
    RETURN prior.result;
  END IF;
  IF p_action IN ('send','reverse','receive','reject') THEN
    IF p_action IN ('receive','reject') THEN
      SELECT to_jsonb(t) INTO old_data FROM private.rabota_wallet_transfers t WHERE id=(p_data->>'id')::uuid;
    END IF;
    new_data:=to_jsonb(private.rabota_wallet_transfer_command(p_action,p_data));
  ELSE
    IF p_action<>'expense' THEN
      SELECT to_jsonb(e) INTO old_data FROM private.rabota_wallet_expenses e WHERE id=(p_data->>'id')::uuid;
    END IF;
    new_data:=to_jsonb(private.rabota_wallet_expense_command(p_action,p_data));
  END IF;
  receipt:=jsonb_build_object('id',new_data->'id','status',new_data->'status');
  INSERT INTO private.rabota_wallet_requests(request_id,actor,action,fingerprint,result,previous,current_record,actor_name)
    VALUES(p_request_id,actor,p_action,digest_value,receipt,old_data,new_data,private.rabota_wallet_name(actor));
  RETURN receipt;
END $$;

CREATE FUNCTION private.rabota_wallet_request_v1(p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM private.rabota_wallet_lock();
  PERFORM private.rabota_wallet_actor();
  RETURN (SELECT result FROM private.rabota_wallet_requests
    WHERE request_id=p_request_id AND actor=auth.uid() AND private.rabota_can(private.rabota_wallet_action_key(action)));
END $$;

CREATE FUNCTION private.rabota_wallet_receipt_v1(p_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result text;
BEGIN
  PERFORM private.rabota_wallet_actor();
  IF private.rabota_can('wallet.receipts') IS NOT TRUE THEN
    RAISE EXCEPTION 'Нет доступа к чекам' USING ERRCODE='42501';
  END IF;
  SELECT 'data:'||media_type||';base64,'||replace(encode(content,'base64'),chr(10),'')
    INTO result FROM private.rabota_wallet_receipts WHERE expense_id=p_id;
  IF result IS NULL THEN RAISE EXCEPTION 'Чек не найден' USING ERRCODE='22023'; END IF;
  RETURN result;
END $$;


-- Never return a raw financial snapshot to a delegate. A nested before/after
-- object goes through exactly the same field allow-list as the current values.
CREATE FUNCTION private.rabota_wallet_detail(d jsonb,mode text,accruals boolean,depth int DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE
  keys text[]:=ARRAY['order_number'];
  result jsonb;
  child text;
BEGIN
  IF mode='owner' THEN RETURN d; END IF;
  IF mode IN ('reconcile','corrections') THEN
    keys:=keys||ARRAY['receiver','service','travel','total','cash','card','radiators','loops',
       'discount','discount_reason','volume_changed','payer','refund_company','refund_master',
       'company','company_share','method','direction','amount','allocation','price_before_discount','travel_taken'];
    IF mode='corrections' THEN keys:=keys||ARRAY['reason','comment']; END IF;
  ELSIF mode='discounts' THEN
    keys:=keys||ARRAY['discount','discount_reason','comment','service'];
  END IF;
  IF accruals OR (d?'allocation' AND d?'company' AND NOT d?'refund_company') THEN keys:=keys||ARRAY['master','travel']; END IF;
  SELECT coalesce(jsonb_object_agg(k,v),'{}') INTO result FROM jsonb_each(d) a(k,v)
    WHERE k=ANY(keys) AND jsonb_typeof(v) IN ('string','number','boolean');
  IF depth=0 AND mode IN ('reconcile','corrections','accruals') THEN
    FOREACH child IN ARRAY ARRAY['before','after'] LOOP
      IF jsonb_typeof(d->child)='object' THEN
        result:=result||jsonb_build_object(child,private.rabota_wallet_detail(d->child,mode,accruals,1));
      END IF;
    END LOOP;
  END IF;
  RETURN result;
END $$;

CREATE FUNCTION private.rabota_wallet_entries(mode text,accruals boolean,prior bigint DEFAULT 0,
    cutoff bigint DEFAULT NULL,opening bigint DEFAULT 0)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce(jsonb_agg(
    jsonb_build_object('id',r.id,'kind',r.kind,'created_at',r.created_at,'order_id',r.order_id,
      'detail',private.rabota_wallet_detail(r.detail,mode,accruals))
    ||CASE WHEN mode IN ('owner','reconcile') THEN jsonb_build_object('delta',r.delta,'saldo',r.saldo)
           ELSE '{}'::jsonb END
    ||CASE WHEN mode='owner' THEN jsonb_build_object('source_id',r.source_id,'actor',r.actor,'actor_name',r.actor_name)
           ELSE '{}'::jsonb END ORDER BY r.id),'[]')
  FROM (
    SELECT j.*,opening+sum(j.delta) OVER (ORDER BY j.id) AS saldo
    FROM private.rabota_wallet_journal j
    WHERE j.id>prior AND (cutoff IS NULL OR j.id<=cutoff)
      AND (mode IN ('owner','reconcile')
       OR (mode='corrections' AND j.kind='correction')
       OR (mode='discounts' AND j.kind IN ('payment','correction') AND (j.detail->>'discount')::bigint>0)
       OR (mode='accruals' AND j.order_id IS NOT NULL))
  ) r
$$;

CREATE FUNCTION private.rabota_wallet_transfer_view(t private.rabota_wallet_transfers,
    mode text,accruals boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT jsonb_build_object('id',t.id,'direction',t.direction,'status',t.status,
    'amount',t.amount,'cash',t.cash,'card',t.card,'created_at',t.created_at,'sender',t.sender,
    'receiver',t.receiver,'decided_at',t.decided_at,'reason',t.reason,'mine',t.sender_id=auth.uid())
  || CASE WHEN mode IN ('owner','reconcile') THEN jsonb_build_object(
       'opening',t.opening,'closing',CASE t.direction WHEN 'to_company' THEN t.amount ELSE -t.amount END,
       'entries',private.rabota_wallet_entries(mode,accruals,t.prior_id,t.cutoff_id,t.opening))
     ELSE '{}'::jsonb END
$$;

CREATE FUNCTION private.rabota_wallet_v1(p_count boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid:=auth.uid();
  actor_role text:=private.rabota_access_actor();
  flags jsonb:=private.rabota_my_rights();
  holder boolean:=actor=private.rabota_wallet_master();
  owner_role boolean:=actor_role='owner';
  see_balance boolean:=(flags->>'wallet.balance')::boolean;
  reconcile boolean:=(flags->>'wallet.reconcile')::boolean;
  transfers boolean:=(flags->>'wallet.transfers')::boolean;
  expenses boolean:=(flags->>'wallet.expenses')::boolean;
  receipts boolean:=(flags->>'wallet.receipts')::boolean;
  can_void boolean:=(flags->>'wallet.expense_void')::boolean;
  allocate boolean:=(flags->>'wallet.allocate')::boolean;
  approve boolean:=(flags->>'wallet.approve')::boolean;
  deny boolean:=(flags->>'wallet.expense_reject')::boolean;
  earnings boolean:=(flags->>'wallet.accruals')::boolean;
  sender boolean:=CASE WHEN holder THEN (flags->>'wallet.send')::boolean ELSE (flags->>'wallet.reverse')::boolean END;
  view_mode text:=CASE WHEN owner_role THEN 'owner' WHEN reconcile THEN 'reconcile' ELSE 'summary' END;
  pending private.rabota_wallet_transfers%ROWTYPE;
  decisions int;
  recipient boolean;
  result jsonb;
  last_id bigint;
  pending_count integer;
  last_transfer jsonb;
BEGIN
  IF actor IS NULL OR actor_role IS NULL OR holder IS NULL OR flags->'wallet.enabled' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'Нет доступа к кассе' USING ERRCODE='42501';
  END IF;
  SELECT * INTO pending FROM private.rabota_wallet_transfers WHERE status='pending';
  recipient:=pending.id IS NOT NULL AND pending.sender_id<>actor AND
    CASE pending.direction WHEN 'to_company' THEN NOT holder AND
      ((flags->>'wallet.receive')::boolean OR (flags->>'wallet.reject')::boolean)
    ELSE holder AND (flags->>'wallet.confirm_reverse')::boolean END;

  SELECT count(*) FILTER (WHERE author_id<>actor AND
    (deny OR (allocate AND allocation IS NULL) OR (approve AND (allocate OR allocation IS NOT NULL)))),
    count(*) INTO decisions,pending_count FROM private.rabota_wallet_expenses WHERE status='pending';
  result:=jsonb_build_object('count',decisions+CASE WHEN recipient THEN 1 ELSE 0 END);
  IF p_count THEN RETURN result; END IF;
  result:=result||jsonb_build_object('master',holder,'can_export',flags->'wallet.export');

  IF recipient OR reconcile OR transfers OR (sender AND pending.sender_id=actor) THEN
    result:=result||jsonb_build_object('pending',CASE WHEN pending.id IS NOT NULL
       THEN private.rabota_wallet_transfer_view(pending,view_mode,earnings)
         ||jsonb_build_object('event_id',(SELECT n.id FROM private.rabota_wallet_notices n
            WHERE n.recipient=actor AND n.source_id=pending.id AND n.kind='transfer'
            ORDER BY n.created_at DESC LIMIT 1)) END);
  ELSIF see_balance AND pending.id IS NOT NULL THEN
    result:=result||jsonb_build_object('pending',jsonb_build_object(
      'status',pending.status,'amount',pending.amount,'direction',pending.direction,
      'created_at',pending.created_at));
  END IF;
  IF see_balance OR reconcile OR (sender AND pending.id IS NULL) THEN
    result:=result||(SELECT CASE WHEN see_balance OR reconcile OR (holder AND sum(delta)>0)
        OR (NOT holder AND sum(delta)<0) THEN
       jsonb_build_object('balance',coalesce(sum(delta),0),
         'blocked',EXISTS(SELECT 1 FROM private.rabota_wallet_issues WHERE resolved_at IS NULL))
       || CASE WHEN sender THEN jsonb_build_object('revision',coalesce(max(id),0)) ELSE '{}'::jsonb END
       ELSE '{}'::jsonb END
      FROM private.rabota_wallet_journal);
  END IF;
  IF owner_role OR (holder AND sender) OR expenses THEN
    result:=result||jsonb_build_object('unreviewed',pending_count);
  END IF;
  IF transfers OR reconcile THEN
    SELECT t.cutoff_id,private.rabota_wallet_transfer_view(t,'summary',false)
      INTO last_id,last_transfer FROM private.rabota_wallet_transfers t
      WHERE t.status='confirmed' ORDER BY t.cutoff_id DESC LIMIT 1;
    IF transfers THEN
      result:=result||jsonb_build_object('last',last_transfer,'transfers',(
        SELECT coalesce(jsonb_agg(private.rabota_wallet_transfer_view(t,view_mode,earnings)
          ORDER BY t.created_at DESC,t.id),'[]')
          FROM private.rabota_wallet_transfers t WHERE t.status<>'pending'));
    END IF;
    IF reconcile THEN
      result:=result||(SELECT jsonb_build_object('orders',count(*) FILTER(WHERE kind='payment'),
        'share',coalesce(sum(delta) FILTER(WHERE kind='payment'),0),
        'costs',coalesce(sum(delta) FILTER(WHERE kind IN ('expense','void')),0))
        FROM private.rabota_wallet_journal WHERE id>coalesce(last_id,0));
      result:=result||jsonb_build_object('entries',private.rabota_wallet_entries(view_mode,earnings));
    END IF;
  END IF;
  IF earnings THEN
    -- A correction changes compensation by the difference. A refund reverses
    -- the earning once, retaining travel if the trip actually took place.
    result:=result||jsonb_build_object('accruals',(
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'order_id',order_id,
        'created_at',created_at,'detail',jsonb_build_object('order_number',detail->'order_number',
        'master',CASE kind
            WHEN 'correction' THEN (detail->>'master')::bigint-(detail#>>'{before,master}')::bigint
            WHEN 'refund' THEN -(detail->>'master')::bigint
            ELSE (detail->>'master')::bigint END,
        'travel',CASE kind
            WHEN 'correction' THEN (detail->>'travel')::bigint-(detail#>>'{before,travel}')::bigint
            WHEN 'refund' THEN CASE WHEN detail->>'travel_taken'='false' THEN -(detail->>'travel')::bigint ELSE 0 END
            ELSE (detail->>'travel')::bigint END)) ORDER BY id),'[]')
        FROM private.rabota_wallet_journal WHERE order_id IS NOT NULL
    ));
  END IF;
  IF (flags->>'wallet.discounts')::boolean THEN
    result:=result||jsonb_build_object('discounts',private.rabota_wallet_entries('discounts',false));
  END IF;
  IF (flags->>'wallet.corrections')::boolean THEN
    result:=result||jsonb_build_object('corrections',private.rabota_wallet_entries('corrections',earnings));
  END IF;
  IF (flags->>'wallet.analytics')::boolean THEN
    result:=result||jsonb_build_object('analytics',(SELECT jsonb_build_object(
      'orders',count(*) FILTER(WHERE kind='payment'),
      'share',coalesce(sum(delta) FILTER(WHERE kind='payment'),0),
      'costs',coalesce(sum(delta) FILTER(WHERE kind IN ('expense','void')),0),
      'refunds',coalesce(sum(delta) FILTER(WHERE kind='refund'),0),
      'corrections',coalesce(sum(delta) FILTER(WHERE kind='correction'),0),
      'transfers',coalesce(sum(delta) FILTER(WHERE kind='transfer'),0),
      'discounts',coalesce(sum(coalesce((detail->>'discount')::bigint,0)
         -CASE WHEN kind='correction' THEN coalesce((detail#>>'{before,discount}')::bigint,0) ELSE 0 END)
           FILTER(WHERE kind IN ('payment','correction')),0))
      FROM private.rabota_wallet_journal));
  END IF;
  IF (flags->>'wallet.profit')::boolean THEN
    result:=result||jsonb_build_object('profit',(SELECT
      CASE WHEN count(*)=count(detail->>'profit_delta') THEN coalesce(sum((detail->>'profit_delta')::bigint),0) END
      FROM private.rabota_wallet_journal WHERE kind<>'transfer'));
  END IF;

  IF expenses OR allocate OR approve OR deny OR receipts OR can_void OR (flags->>'wallet.expense_add')::boolean THEN
    result:=result||jsonb_build_object('expenses',(
      SELECT coalesce(jsonb_agg(
        jsonb_build_object('id',e.id,'status',e.status,'created_at',e.created_at,
          'event_id',(SELECT n.id FROM private.rabota_wallet_notices n WHERE n.recipient=actor
            AND n.source_id=e.id AND n.kind IN ('expense','void') ORDER BY n.created_at DESC LIMIT 1),
          'receipt',receipts AND r.expense_id IS NOT NULL)
        || CASE WHEN e.visible THEN
          jsonb_build_object('revision',e.revision,'mine',e.author_id=actor,'amount',e.amount,'purpose',e.purpose,
            'author',e.author,'reviewer',e.reviewer,'reason',e.reason,'decided_at',e.decided_at,
            'voided_at',e.voided_at,'method',e.method,'payer',e.payer,'allocation',e.allocation,
            'master',e.master,'company',e.company)
          || CASE WHEN can_void THEN jsonb_build_object('operation_id',e.operation_id) ELSE '{}'::jsonb END
        ELSE '{}'::jsonb END ORDER BY e.created_at DESC,e.id),'[]')
      FROM (
        SELECT x.*,expenses OR
          (x.status='pending' AND ((x.author_id=actor AND (flags->>'wallet.expense_add')::boolean)
            OR (x.author_id<>actor AND (deny OR allocate OR (approve AND x.allocation IS NOT NULL))))) AS visible
          FROM private.rabota_wallet_expenses x
      ) e LEFT JOIN private.rabota_wallet_receipts r ON r.expense_id=e.id
      WHERE e.visible OR (receipts AND r.expense_id IS NOT NULL)
    ));
  END IF;

  IF owner_role THEN
    result:=result||jsonb_build_object('issues',(SELECT coalesce(jsonb_agg(to_jsonb(i)),'[]')
      FROM private.rabota_wallet_issues i WHERE i.resolved_at IS NULL));
  END IF;
  -- Managers with a receipt-only grant see exclusively the live incoming
  -- transfer. Never turn push history into an alternative reporting endpoint.
  IF owner_role OR holder OR (flags->>'wallet.expense_add')::boolean OR sender THEN
    result:=result||jsonb_build_object('notices',(SELECT coalesce(jsonb_agg(to_jsonb(u) ORDER BY u.created_at DESC),'[]')
      FROM (SELECT n.id,n.kind,n.created_at,n.detail,n.source_id FROM private.rabota_wallet_notices n
        WHERE n.recipient=actor AND (owner_role OR
          (n.kind IN ('expense','void') AND (flags->>'wallet.expense_add')::boolean
            AND n.detail->>'status'<>'pending' AND EXISTS (SELECT 1 FROM private.rabota_wallet_expenses e
              WHERE e.id=n.source_id AND (e.author_id=actor OR (holder AND expenses)))
            AND (expenses OR n.id=(SELECT recent.id FROM private.rabota_wallet_notices recent
              JOIN private.rabota_wallet_expenses own ON own.id=recent.source_id AND own.author_id=actor
              WHERE recent.recipient=actor AND recent.kind IN ('expense','void')
                AND recent.detail->>'status'<>'pending' ORDER BY recent.created_at DESC LIMIT 1))) OR
          (n.kind='transfer' AND sender AND n.detail->>'status'<>'pending'
            AND EXISTS (SELECT 1 FROM private.rabota_wallet_transfers t WHERE t.id=n.source_id AND t.sender_id=actor)
            AND (transfers OR n.source_id=(SELECT sent.id FROM private.rabota_wallet_transfers sent
              WHERE sent.sender_id=actor ORDER BY sent.created_at DESC LIMIT 1))))
        ORDER BY n.created_at DESC LIMIT 40) u));
  END IF;
  RETURN result;
END $$;


CREATE FUNCTION private.rabota_wallet_audit_v1(p_before bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF private.rabota_my_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Журнал доступен владельцу' USING ERRCODE='42501';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(to_jsonb(row_data) ORDER BY row_data.seq DESC),'[]')
    FROM (SELECT seq,actor_name AS actor,action,previous,current_record,created_at
      FROM private.rabota_wallet_requests WHERE p_before IS NULL OR seq<p_before
      ORDER BY seq DESC LIMIT 50) row_data);
END $$;

CREATE FUNCTION public.rabota_wallet_v1(p_count boolean DEFAULT false)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_wallet_v1(p_count);
CREATE FUNCTION public.rabota_wallet_act_v1(p_action text,p_data jsonb,p_request_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_wallet_act_v1(p_action,p_data,p_request_id);
CREATE FUNCTION public.rabota_wallet_request_v1(p_request_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_wallet_request_v1(p_request_id);
CREATE FUNCTION public.rabota_wallet_receipt_v1(p_id uuid)
RETURNS text LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_wallet_receipt_v1(p_id);
CREATE FUNCTION public.rabota_wallet_audit_v1(p_before bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_wallet_audit_v1(p_before);


-- A claim is irreversible: a timeout after the push provider accepted a
-- request must not resend it. Neither a claim nor delivery changes a decision.
CREATE FUNCTION private.rabota_wallet_push_jobs_v1(p_limit int,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  job private.rabota_wallet_notices%ROWTYPE;
  flags jsonb;
  allowed boolean;
  subscriptions jsonb;
  result jsonb:='[]';
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 40 THEN
    RAISE EXCEPTION 'Invalid job batch size' USING ERRCODE='22023';
  END IF;
  FOR job IN SELECT * FROM private.rabota_wallet_notices
    WHERE claimed_at IS NULL AND (p_id IS NULL OR id=p_id)
    ORDER BY created_at,id LIMIT 60 FOR UPDATE SKIP LOCKED
  LOOP
    flags:=private.rabota_rights_for(job.recipient);
    allowed:=flags->'wallet.enabled'='true'::jsonb AND flags->'settings.notifications'='true'::jsonb AND CASE
      WHEN job.kind='transfer' AND job.detail->>'status'='pending' THEN
        EXISTS (SELECT 1 FROM private.rabota_wallet_transfers t
          WHERE t.id=job.source_id AND t.status='pending' AND t.sender_id<>job.recipient
            AND CASE t.direction WHEN 'to_master' THEN
              job.recipient=private.rabota_wallet_master() AND (flags->>'wallet.confirm_reverse')::boolean
            ELSE (flags->>'wallet.receive')::boolean OR (flags->>'wallet.reject')::boolean END)
      WHEN job.kind='expense' AND job.detail->>'status'='pending' THEN
        EXISTS (SELECT 1 FROM private.rabota_wallet_expenses e
          WHERE e.id=job.source_id AND e.status='pending' AND e.author_id<>job.recipient
            AND ((flags->>'wallet.allocate')::boolean OR (flags->>'wallet.expense_reject')::boolean
              OR ((flags->>'wallet.approve')::boolean AND e.allocation IS NOT NULL)))
      WHEN job.kind='transfer' THEN
        (flags->>'wallet.send')::boolean OR (flags->>'wallet.reverse')::boolean
      WHEN job.kind IN ('expense','void') THEN
        (flags->>'wallet.expense_add')::boolean OR (flags->>'wallet.expenses')::boolean
      ELSE EXISTS (SELECT 1 FROM public.rabota_members WHERE user_id=job.recipient AND role='owner')
    END;
    subscriptions:=NULL;
    IF allowed THEN
      SELECT jsonb_agg(d.subscription) INTO subscriptions FROM (
        SELECT DISTINCT ON (endpoint) endpoint,subscription FROM (
          SELECT pd.endpoint,pd.subscription FROM private.rabota_prospect_devices pd
            JOIN auth.sessions s ON s.id=pd.session_id AND s.user_id=pd.user_id
            JOIN public.rabota_members m ON m.user_id=pd.user_id
          WHERE pd.user_id=job.recipient AND (s.not_after IS NULL OR s.not_after>now())
            AND (m.staff_sessions_revoked_at IS NULL OR s.created_at>m.staff_sessions_revoked_at)
          UNION ALL
          SELECT ms.endpoint,ms.subscription FROM public.rabota_push_subscriptions ms
            JOIN public.rabota_members m ON m.user_id=ms.user_id AND m.role='master'
          WHERE ms.user_id=job.recipient AND ms.active
            AND (m.staff_sessions_revoked_at IS NULL OR ms.updated_at>m.staff_sessions_revoked_at)
            AND NOT EXISTS (SELECT 1 FROM private.rabota_prospect_devices pd
              WHERE pd.endpoint=ms.endpoint AND pd.user_id<>ms.user_id)
        ) eligible
        WHERE subscription->>'endpoint'=endpoint AND endpoint ~
          '^https://(fcm[.]googleapis[.]com|updates[.]push[.]services[.]mozilla[.]com|[a-z0-9.-]+[.]push[.]apple[.]com)/[^[:space:]#]+$'
      ) d;
    END IF;
    UPDATE private.rabota_wallet_notices SET claimed_at=clock_timestamp(),
      finished_at=CASE WHEN subscriptions IS NULL THEN clock_timestamp() END,
      delivered=CASE WHEN subscriptions IS NULL THEN false END WHERE id=job.id;
    IF subscriptions IS NOT NULL THEN
      result:=result||jsonb_build_array(jsonb_build_object('id',job.id,'recipient',job.recipient,'subscriptions',subscriptions));
      IF jsonb_array_length(result)>=p_limit THEN EXIT; END IF;
    END IF;
  END LOOP;
  RETURN result;
END $$;

CREATE FUNCTION private.rabota_wallet_push_done_v1(p_id uuid,p_ok boolean)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  UPDATE private.rabota_wallet_notices SET finished_at=clock_timestamp(),delivered=p_ok
    WHERE id=p_id AND claimed_at IS NOT NULL AND finished_at IS NULL
$$;
CREATE FUNCTION public.rabota_wallet_push_jobs_v1(p_limit int DEFAULT 1,p_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_wallet_push_jobs_v1(p_limit,p_id);
CREATE FUNCTION public.rabota_wallet_push_done_v1(p_id uuid,p_ok boolean)
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_wallet_push_done_v1(p_id,p_ok);

REVOKE ALL ON FUNCTION
  private.rabota_wallet_immutable(),private.rabota_wallet_lock(),private.rabota_wallet_order_status(uuid),
  private.rabota_wallet_actor(),private.rabota_wallet_name(uuid),private.rabota_wallet_notify(text,uuid,jsonb,uuid),
  private.rabota_wallet_append(text,uuid,uuid,bigint,jsonb,timestamptz,uuid),private.rabota_wallet_guard_expense(),
  private.rabota_wallet_totals(),private.rabota_wallet_save_receipt(uuid,text),
  private.rabota_wallet_transfer_command(text,jsonb),private.rabota_wallet_expense_command(text,jsonb),
  private.rabota_wallet_action_key(text),private.rabota_wallet_detail(jsonb,text,boolean,int),
  private.rabota_wallet_entries(text,boolean,bigint,bigint,bigint),
  private.rabota_wallet_transfer_view(private.rabota_wallet_transfers,text,boolean),
  private.rabota_wallet_v1(boolean),private.rabota_wallet_act_v1(text,jsonb,uuid),
  private.rabota_wallet_request_v1(uuid),private.rabota_wallet_receipt_v1(uuid),
  private.rabota_wallet_audit_v1(bigint),private.rabota_wallet_push_jobs_v1(int,uuid),
  private.rabota_wallet_push_done_v1(uuid,boolean),public.rabota_wallet_v1(boolean),
  public.rabota_wallet_act_v1(text,jsonb,uuid),public.rabota_wallet_request_v1(uuid),
  public.rabota_wallet_receipt_v1(uuid),public.rabota_wallet_audit_v1(bigint),
  public.rabota_wallet_push_jobs_v1(int,uuid),public.rabota_wallet_push_done_v1(uuid,boolean)
FROM PUBLIC,anon,authenticated,service_role;

GRANT EXECUTE ON FUNCTION
  private.rabota_wallet_v1(boolean),private.rabota_wallet_act_v1(text,jsonb,uuid),
  private.rabota_wallet_request_v1(uuid),private.rabota_wallet_receipt_v1(uuid),
  private.rabota_wallet_audit_v1(bigint),public.rabota_wallet_v1(boolean),
  public.rabota_wallet_act_v1(text,jsonb,uuid),public.rabota_wallet_request_v1(uuid),
  public.rabota_wallet_receipt_v1(uuid),public.rabota_wallet_audit_v1(bigint)
TO authenticated;
GRANT EXECUTE ON FUNCTION
  private.rabota_wallet_push_jobs_v1(int,uuid),private.rabota_wallet_push_done_v1(uuid,boolean),
  public.rabota_wallet_push_jobs_v1(int,uuid),public.rabota_wallet_push_done_v1(uuid,boolean)
TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
