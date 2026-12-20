-- The owner's two physical balances are projections of the existing immutable
-- financial sources. A single opening snapshot only records the real count
-- and keys already covered by it. No payment, payout or transfer is replayed.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

CREATE TABLE private.rabota_payment_opening (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  started_at timestamptz NOT NULL,
  actor uuid NOT NULL,
  request_id uuid NOT NULL UNIQUE,
  cash bigint NOT NULL CHECK (cash BETWEEN 0 AND 1000000000),
  card bigint NOT NULL CHECK (card BETWEEN 0 AND 1000000000)
);
CREATE TABLE private.rabota_payment_existing (
  origin text NOT NULL,
  source uuid NOT NULL,
  PRIMARY KEY(origin,source)
);
-- One transaction lock shared by every physical source, including legacy
-- RPCs. An actual row write also gives repeatable-read writers a conflict.
CREATE TABLE private.rabota_payment_gate (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision bigint NOT NULL DEFAULT 0
);
INSERT INTO private.rabota_payment_gate DEFAULT VALUES;
ALTER TABLE private.rabota_payment_gate ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_payment_existing ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_payment_opening ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_payment_gate, private.rabota_payment_existing,
  private.rabota_payment_opening FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.rabota_payments_started() RETURNS timestamptz
LANGUAGE sql STABLE SET search_path=''
RETURN (SELECT started_at FROM private.rabota_payment_opening WHERE singleton);

CREATE FUNCTION private.rabota_payments_lock() RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  PERFORM private.rabota_wallet_lock();
  PERFORM 1 FROM private.rabota_payment_gate WHERE singleton FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Касса недоступна' USING ERRCODE='55000'; END IF;
END $$;

CREATE FUNCTION private.rabota_payments_gate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  UPDATE private.rabota_payment_gate SET revision=revision+1 WHERE singleton;
  IF NOT FOUND THEN RAISE EXCEPTION 'Касса недоступна' USING ERRCODE='55000'; END IF;
  RETURN NULL;
END $$;

-- Implemented by the manual operations migration. An expense or a salary paid
-- from both boxes is one operation with references to both existing postings.
CREATE FUNCTION private.rabota_payments_manual_v1()
RETURNS TABLE(id uuid, kind text, at_time timestamptz, cash bigint, card bigint, actor uuid, data jsonb, status text)
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT NULL::uuid,NULL::text,NULL::timestamptz,NULL::bigint,NULL::bigint,NULL::uuid,NULL::jsonb,NULL::text
    WHERE false
$$;
CREATE FUNCTION private.rabota_payment_categories_v1() RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $$ SELECT '[]'::jsonb $$;

-- Signed kopecks. The original source keys do not change if an old uncertain
-- receipt is later verified, or a full refund is supplemented with a split.
CREATE VIEW private.rabota_payment_sources WITH (security_invoker=true) AS
WITH manual AS MATERIALIZED (SELECT * FROM private.rabota_payments_manual_v1()),
linked_finance AS (
  SELECT x.id::uuid AS id FROM manual m
    CROSS JOIN LATERAL jsonb_array_elements_text(nullif(m.data->'finance_ids','null'::jsonb)) AS x(id)
  UNION ALL
  SELECT operation_id FROM private.rabota_wallet_expenses WHERE operation_id IS NOT NULL
),
linked_book AS (
  SELECT x.id::uuid AS id FROM manual m
    CROSS JOIN LATERAL jsonb_array_elements_text(nullif(m.data->'cashbook_ids','null'::jsonb)) AS x(id)
),
receipts AS (
  SELECT o.id,o.order_number,i.reason AS review_reason,
    m.at_time IS NULL AND a.paid_at IS NULL AS undated,
    coalesce(m.actor,o.paid_by) AS actor,coalesce(m.at_time,a.occurred_at) AS at_time,
    -- Older clients inferred custody from the recorder's role. An open
    -- reconciliation takes precedence over that inference, including history.
    CASE WHEN i.id IS NULL THEN coalesce(m.facts->>'receiver',o.payment_received_by) END AS receiver,
    coalesce((m.facts->>'total')::bigint,(a.amount*100)::bigint) AS amount,
    coalesce((m.facts->>'cash')::bigint,CASE WHEN o.payment_method='cash' THEN (a.amount*100)::bigint ELSE 0 END) AS cash,
    coalesce((m.facts->>'card')::bigint,CASE WHEN o.payment_method='card' THEN (a.amount*100)::bigint ELSE 0 END) AS card
  FROM private.rabota_accounting_receipts_v1(NULL::uuid) a
    JOIN public.rabota_orders o ON o.id=a.order_id
    LEFT JOIN private.rabota_order_money_events m ON m.order_id=o.id AND m.action='pay'
    LEFT JOIN private.rabota_wallet_issues i ON i.id=o.id AND i.resolved_at IS NULL
),
refunds AS (
  SELECT r.order_id,o.order_number,r.refunded_at,r.refunded_by,r.note,
    coalesce(m.facts->>'payer','company') AS payer,(r.amount*100)::bigint AS amount,
    coalesce((m.facts->>'refund_cash')::bigint,(m.facts->>'cash')::bigint,(p.facts->>'cash')::bigint,
      CASE WHEN o.payment_method='cash' THEN (r.amount*100)::bigint ELSE 0 END) AS cash,
    coalesce((m.facts->>'refund_card')::bigint,(m.facts->>'card')::bigint,(p.facts->>'card')::bigint,
      CASE WHEN o.payment_method='card' THEN (r.amount*100)::bigint ELSE 0 END) AS card
  FROM private.rabota_payroll_refunds_v3 r JOIN public.rabota_orders o ON o.id=r.order_id
    LEFT JOIN private.rabota_order_money_events m ON m.order_id=r.order_id AND m.action='refund'
    LEFT JOIN private.rabota_order_money_events p ON p.order_id=r.order_id AND p.action='pay'
),
unique_numbers AS (
  SELECT order_number,(array_agg(id))[1] AS id FROM public.rabota_orders
  WHERE order_number>0 GROUP BY order_number HAVING count(*)=1
),
expenses AS (
  SELECT f.*,coalesce(f.order_id,o.id) AS linked_order,
    (coalesce(r.credited_amount,f.amount)*100)::bigint AS cents
  FROM public.rabota_finance_operations f
    LEFT JOIN private.rabota_payroll_payout_review_v3 r ON r.operation_id=f.id
    LEFT JOIN unique_numbers o ON f.kind='expense' AND f.order_id IS NULL AND
      o.order_number=substring(f.note FROM '^\[[^\]\r\n]{1,25}\][^\r\n]* · Заказ №([0-9]{1,8})$')::int
  WHERE NOT EXISTS (SELECT FROM linked_finance l WHERE l.id=f.id)
)
SELECT 'manual'::text AS origin,m.id,m.kind,m.at_time,m.cash,m.card,m.actor,
  m.data||jsonb_build_object('manual',true) AS data,m.status,
  true AS valid
FROM manual m
UNION ALL
SELECT 'receipt',r.id,'receipt',r.at_time,
  CASE WHEN r.receiver='company' THEN r.cash ELSE 0 END,
  CASE WHEN r.receiver='company' THEN r.card ELSE 0 END,r.actor,
  jsonb_build_object('order_id',r.id,'order_number',r.order_number,'receiver',r.receiver,
    'customer_amount',r.amount,'customer_cash',r.cash,'customer_card',r.card,
    'title','Оплата заказа','undated',r.undated,'review',r.review_reason IS NOT NULL,
    'note',coalesce(r.review_reason,CASE WHEN r.receiver='master' THEN 'Получил мастер' ELSE '' END)),
  'active',r.receiver IS NOT NULL AND r.receiver IN ('master','company') AND r.cash>=0 AND r.card>=0 AND r.cash+r.card=r.amount
FROM receipts r
UNION ALL
SELECT 'correction',m.request_id,'correction',m.at_time,
  CASE WHEN m.facts->>'receiver'='company' THEN (m.facts->>'cash')::bigint ELSE 0 END
    -CASE WHEN m.prior->>'receiver'='company' THEN (m.prior->>'cash')::bigint ELSE 0 END,
  CASE WHEN m.facts->>'receiver'='company' THEN (m.facts->>'card')::bigint ELSE 0 END
    -CASE WHEN m.prior->>'receiver'='company' THEN (m.prior->>'card')::bigint ELSE 0 END,m.actor,
  jsonb_build_object('order_id',m.order_id,'order_number',o.order_number,'receiver',m.facts->>'receiver',
    'customer_amount',(m.facts->>'total')::bigint-(m.prior->>'total')::bigint,
    'title','Исправление оплаты','note',m.params->>'reason'),
  'active',m.facts->>'receiver' IN ('company','master') AND m.prior->>'receiver' IN ('company','master')
FROM private.rabota_order_money_events m JOIN public.rabota_orders o ON o.id=m.order_id
WHERE m.action='correct'
UNION ALL
SELECT 'refund',f.order_id,'refund',f.refunded_at,
  CASE WHEN f.payer='company' THEN -f.cash ELSE 0 END,
  CASE WHEN f.payer='company' THEN -f.card ELSE 0 END,f.refunded_by,
  jsonb_build_object('order_id',f.order_id,'order_number',f.order_number,'payer',f.payer,
    'title','Возврат клиенту','note',f.note,'customer_amount',-f.amount,
    'customer_cash',-f.cash,'customer_card',-f.card),
  'active',f.cash>=0 AND f.card>=0 AND f.amount=f.cash+f.card AND f.payer IN ('company','master')
FROM refunds f
UNION ALL
SELECT 'wallet',t.id,CASE WHEN t.direction='to_company' THEN 'wallet_in' ELSE 'wallet_out' END,
  t.decided_at,CASE WHEN t.direction='to_company' THEN t.cash ELSE -t.cash END,
  CASE WHEN t.direction='to_company' THEN t.card ELSE -t.card END,t.receiver_id,
  jsonb_build_object('title',CASE WHEN t.direction='to_company' THEN 'Получено от Рауля' ELSE 'Передано Раулю' END,
    'sender',t.sender,'receiver',t.receiver,'note',t.sender||' → '||t.receiver),
  'active',t.cash+t.card=t.amount
FROM private.rabota_wallet_transfers t WHERE t.status='confirmed'
UNION ALL
SELECT 'wallet_expense',w.id,'expense',w.decided_at,
  CASE WHEN w.payer='company' AND w.method='cash' THEN -w.amount ELSE 0 END,
  CASE WHEN w.payer='company' AND w.method='card' THEN -w.amount ELSE 0 END,w.author_id,
  jsonb_build_object('title','Расход с Раулем','note',w.purpose,'payer',w.payer,'amount',w.amount,
    'profit_expense',w.company,'order_id',w.linked_order,'voided_at',w.voided_at,'reason',w.reason,
    'finance_ids',CASE WHEN w.operation_id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(w.operation_id) END),
  CASE WHEN w.status='confirmed' THEN 'active' ELSE 'void' END,
  w.payer='master' OR w.method IN ('cash','card')
FROM private.rabota_wallet_expenses w WHERE w.status IN ('confirmed','void')
UNION ALL
SELECT 'finance',e.id,CASE WHEN e.kind='expense' THEN 'expense' ELSE 'payout' END,e.created_at,
  CASE WHEN e.payment_method='cash' THEN -e.cents ELSE 0 END,
  CASE WHEN e.payment_method='card' THEN -e.cents ELSE 0 END,e.created_by,
  jsonb_build_object('title',CASE WHEN e.kind='expense' THEN 'Расход' ELSE 'Выплата зарплаты' END,
    'note',e.note,'amount',e.cents,'profit_expense',CASE WHEN e.kind='expense' THEN e.cents ELSE 0 END,
    'order_id',e.linked_order,'member_id',e.master_user_id,'voided_at',e.voided_at,
    'finance_ids',jsonb_build_array(e.id)),
  CASE WHEN e.voided_at IS NULL THEN 'active' ELSE 'void' END,e.payment_method IN ('cash','card')
FROM expenses e
UNION ALL
SELECT 'book',b.id,CASE WHEN b.kind='income' THEN 'deposit' ELSE b.kind END,b.created_at,
  CASE WHEN b.to_account='cash' THEN b.amount*100 WHEN b.from_account='cash' THEN -b.amount*100 ELSE 0 END::bigint,
  CASE WHEN b.to_account='card' THEN b.amount*100 WHEN b.from_account='card' THEN -b.amount*100 ELSE 0 END::bigint,
  b.created_by,jsonb_build_object('title',CASE b.kind WHEN 'expense' THEN 'Расход кассы'
    WHEN 'income' THEN 'Поступление' ELSE 'Перевод' END,
    'note',b.note,'profit_expense',CASE WHEN b.kind='expense' THEN (b.amount*100)::bigint ELSE 0 END),
  'active',true
FROM public.rabota_cashbook_entries b WHERE NOT EXISTS (SELECT FROM linked_book l WHERE l.id=b.id);

CREATE VIEW private.rabota_payment_flows WITH (security_invoker=true) AS
SELECT s.id,s.kind,
  CASE WHEN b.source IS NULL AND a.started_at IS NOT NULL AND s.at_time<a.started_at
       THEN a.started_at ELSE s.at_time END AS at_time,
  s.cash,s.card,s.actor,
  s.data||jsonb_build_object('origin',s.origin,'before_start',b.source IS NOT NULL OR a.started_at IS NULL,
    'cash_effect',s.cash<>0 OR s.card<>0,'valid',s.valid) AS data,s.status
FROM private.rabota_payment_sources s
  LEFT JOIN private.rabota_payment_existing b ON b.origin=s.origin AND b.source=s.id
  LEFT JOIN private.rabota_payment_opening a ON a.singleton;
REVOKE ALL ON private.rabota_payment_sources,private.rabota_payment_flows
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.rabota_payments_stock() RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $$
  WITH movements AS (
    SELECT coalesce(sum(f.cash),0) AS cash,coalesce(sum(f.card),0) AS card
      FROM private.rabota_payment_flows f
      WHERE f.status='active' AND f.data->'before_start'='false'::jsonb
  )
  SELECT jsonb_build_object('verified',true,'version',g.revision::text,
    'started_at',a.started_at,'initial_cash',a.cash,'initial_card',a.card,
    'cash',a.cash+m.cash,'card',a.card+m.card,'salary_due',private.rabota_payment_salary_due())
  FROM private.rabota_payment_gate g CROSS JOIN movements m
    LEFT JOIN private.rabota_payment_opening a ON a.singleton
$$;

CREATE FUNCTION private.rabota_payments_begin_v1(p_cash bigint,p_card bigint,p_request_id uuid,p_version text)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  started private.rabota_payment_opening%rowtype;
  actor_id uuid:=auth.uid();
  replay boolean:=false;
BEGIN
  IF actor_id IS NULL OR private.rabota_my_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Начальные остатки указывает владелец' USING ERRCODE='42501';
  END IF;
  PERFORM private.rabota_payments_lock();
  IF private.rabota_staff_order_or_push_actor() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Проверьте доступ' USING ERRCODE='42501';
  END IF;
  IF p_request_id IS NULL OR p_cash IS NULL OR p_card IS NULL OR
     p_cash NOT BETWEEN 0 AND 1000000000 OR p_card NOT BETWEEN 0 AND 1000000000 THEN
    RAISE EXCEPTION 'Укажите остатки карты и наличных от 0 до 10 000 000 ₽' USING ERRCODE='23514';
  END IF;
  SELECT * INTO started FROM private.rabota_payment_opening WHERE singleton;
  IF FOUND THEN
    IF (started.request_id,started.actor,started.cash,started.card)
       IS DISTINCT FROM (p_request_id,actor_id,p_cash,p_card) THEN
      RAISE EXCEPTION 'Начальные остатки уже сохранены. Обновите Платежи' USING ERRCODE='23505';
    END IF;
    replay:=true;
  ELSE
    IF p_version IS DISTINCT FROM (SELECT revision::text FROM private.rabota_payment_gate WHERE singleton) THEN
      RAISE EXCEPTION 'В кассе были операции. Обновите Платежи и проверьте остатки' USING ERRCODE='PT409';
    END IF;
    INSERT INTO private.rabota_payment_opening(started_at,actor,request_id,cash,card)
      VALUES(clock_timestamp(),actor_id,p_request_id,p_cash,p_card) RETURNING * INTO started;
    INSERT INTO private.rabota_payment_existing(origin,source)
      SELECT origin,id FROM private.rabota_payment_sources
      UNION SELECT 'receipt',id FROM public.rabota_orders WHERE paid;
    UPDATE private.rabota_payment_gate SET revision=revision+1 WHERE singleton;
  END IF;
  RETURN jsonb_build_object('ok',true,'id',p_request_id,'replayed',replay,'started_at',started.started_at);
END $$;

-- Deferred checks see the final split, void + replacement in one edit, both
-- halves of salary, and the matching wallet row. One shared row is locked
-- BEFORE all source changes, so competing debits cannot both spend a balance.
CREATE FUNCTION private.rabota_payments_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  opening private.rabota_payment_opening%rowtype;
  bad record;
BEGIN
  SELECT * INTO opening FROM private.rabota_payment_opening WHERE singleton;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Do not let a later receipt on the same day cover an earlier overdraft.
  -- Equal instants (including date-only entries booked at noon) form one
  -- point. Never infer a sequence between them from random source UUIDs.
  WITH points AS (
    SELECT at_time,
      sum(cash) AS cash,sum(card) AS card,
      bool_and((data->'valid'='true'::jsonb AND cash IS NOT NULL AND card IS NOT NULL AND at_time IS NOT NULL) IS TRUE) AS valid
    FROM private.rabota_payment_flows
    WHERE status='active' AND data->'before_start'='false'::jsonb
    GROUP BY 1
  ), running AS (
    SELECT at_time AT TIME ZONE 'Europe/Moscow' AS local_time,valid,
      opening.cash+sum(cash) OVER (ORDER BY at_time) AS cash,
      opening.card+sum(card) OVER (ORDER BY at_time) AS card FROM points
  )
  SELECT * INTO bad FROM running WHERE NOT valid OR least(cash,card)<0
    OR local_time::date>(clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date
    ORDER BY local_time LIMIT 1;
  IF FOUND THEN
    IF NOT bad.valid THEN
      RAISE EXCEPTION 'Не удалось определить кассу. Обновите приложение и выберите наличные или карту'
        USING ERRCODE='23514';
    ELSIF bad.local_time::date>(clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date THEN
      RAISE EXCEPTION 'Укажите дату не позднее сегодняшней' USING ERRCODE='23514';
    ELSE
      -- A narrowly delegated expense must not disclose the balance.
      IF private.rabota_my_role() IS DISTINCT FROM 'owner' THEN
        RAISE EXCEPTION 'Проверьте кассу с владельцем. Операция не проведена' USING ERRCODE='23514';
      END IF;
      RAISE EXCEPTION 'На % МСК %. Не хватает % ₽', to_char(bad.local_time,'DD.MM.YYYY HH24:MI'),
        CASE WHEN bad.cash<0 THEN 'недостаточно наличных' ELSE 'недостаточно денег на карте' END,
        replace(round((CASE WHEN bad.cash<0 THEN -bad.cash ELSE -bad.card END)/100,2)::text,'.',',')
        USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;

DO $guards$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['public.rabota_finance_operations','public.rabota_cashbook_entries',
      'private.rabota_order_money_events','private.rabota_payroll_refunds_v3',
      'private.rabota_wallet_expenses','private.rabota_wallet_transfers']
  LOOP
    EXECUTE format('CREATE TRIGGER rabota_payments_gate BEFORE INSERT OR UPDATE OR DELETE ON %s
                    FOR EACH STATEMENT EXECUTE FUNCTION private.rabota_payments_gate()',tbl);
    EXECUTE format('CREATE CONSTRAINT TRIGGER rabota_payments_guard AFTER INSERT OR UPDATE OR DELETE ON %s
                    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.rabota_payments_guard()',tbl);
  END LOOP;
END $guards$;

-- Legacy expense forms never supplied a box. After activation such a write
-- cannot pass the deferred guard. The scoped form supplies it explicitly and
-- gets only the existing expense RPC's UUID in return.
CREATE FUNCTION private.rabota_record_expense_v2(
  p_amount numeric,p_note text,p_request_id uuid,p_payment_method text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid:=auth.uid();
  memo text:=btrim(coalesce(p_note,''));
  saved public.rabota_finance_operations%rowtype;
BEGIN
  IF actor IS NULL OR private.rabota_staff_order_or_push_actor() IS NULL OR
      NOT private.rabota_finance_allowed('expenses.create',actor,p_payment_method) THEN
    RAISE EXCEPTION 'Нет права на расход из этой кассы' USING ERRCODE='42501';
  END IF;
  IF p_amount IS NULL OR p_amount<=0 OR p_amount>10000000 OR p_amount<>round(p_amount,2)
     OR char_length(memo)>240 OR p_request_id IS NULL OR p_payment_method IS NULL OR p_payment_method NOT IN ('cash','card') THEN
    RAISE EXCEPTION 'Проверьте сумму, описание и способ оплаты' USING ERRCODE='23514';
  END IF;
  IF left(memo,1)='[' AND memo ~ ' · Заказ №[0-9]{1,8}$'
     AND NOT EXISTS(SELECT FROM public.rabota_orders o
       WHERE o.order_number=substring(memo FROM ' · Заказ №([0-9]{1,8})$')::int
         AND private.rabota_order_allowed('orders.full',o.id) FOR SHARE) THEN
    RAISE EXCEPTION 'Проверьте номер и доступ к заказу' USING ERRCODE='42501';
  END IF;
  INSERT INTO public.rabota_finance_operations(kind,amount,note,created_by,request_id,payment_method)
    VALUES('expense',p_amount,memo,actor,p_request_id,p_payment_method)
    ON CONFLICT(request_id) DO NOTHING RETURNING * INTO saved;
  IF FOUND THEN RETURN saved.id; END IF;
  SELECT * INTO saved FROM public.rabota_finance_operations WHERE request_id=p_request_id;
  IF NOT FOUND OR saved.voided_at IS NOT NULL OR (saved.kind,saved.amount,saved.note,saved.created_by,saved.payment_method)
      IS DISTINCT FROM ('expense'::text,p_amount,memo,actor,p_payment_method) THEN
    RAISE EXCEPTION 'Запрос уже использован для другой операции' USING ERRCODE='23505';
  END IF;
  RETURN saved.id;
END $$;

CREATE FUNCTION private.rabota_payments_v1() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  issues integer;
  stock jsonb;
  wallet_allowed boolean;
BEGIN
  IF auth.uid() IS NULL OR private.rabota_my_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Платежи доступны владельцу' USING ERRCODE='42501';
  END IF;
  stock:=private.rabota_payments_stock();
  SELECT count(*) INTO issues FROM private.rabota_wallet_issues WHERE resolved_at IS NULL;
  wallet_allowed:=private.rabota_wallet_master() IS NOT NULL AND private.rabota_can('wallet.enabled');
  RETURN stock||jsonb_build_object(
    'wallet_issues',issues,
    'wallet_balance',CASE WHEN wallet_allowed AND issues=0 THEN
        (SELECT coalesce(sum(delta),0) FROM private.rabota_wallet_journal) END,
    'wallet_pending',CASE WHEN wallet_allowed AND issues=0 THEN
        coalesce((SELECT CASE WHEN direction='to_company' THEN amount ELSE -amount END
                  FROM private.rabota_wallet_transfers WHERE status='pending'),0) END,
    'wallet_count',CASE WHEN wallet_allowed THEN (private.rabota_wallet_v1(true)->>'count')::int ELSE 0 END,
    'staff',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.name,t.id)
                     FROM private.rabota_payment_staff_totals() t),'[]'::jsonb),
    'categories',private.rabota_payment_categories_v1(),
    'rows',coalesce((SELECT jsonb_agg(to_jsonb(f)||jsonb_build_object('data',f.data||
                jsonb_build_object('actor_name',coalesce(nullif(btrim(m.full_name),''),nullif(btrim(m.master_name),''),
                  CASE WHEN m.role='owner' THEN 'Владелец' WHEN f.actor IS NOT NULL THEN 'Сотрудник' END)))
               ORDER BY f.at_time DESC NULLS LAST,f.kind,f.id)
        FROM private.rabota_payment_flows f LEFT JOIN public.rabota_members m ON f.actor=m.user_id),'[]'::jsonb)
  );
END $$;

CREATE FUNCTION public.rabota_payments_v1() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_payments_v1();
CREATE FUNCTION public.rabota_record_expense_v2(
  p_amount numeric,p_note text,p_request_id uuid,p_payment_method text
) RETURNS uuid LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_record_expense_v2(p_amount,p_note,p_request_id,p_payment_method);
REVOKE ALL ON FUNCTION private.rabota_payments_started(),private.rabota_payments_lock(),
  private.rabota_payments_gate(),private.rabota_payments_guard(),
  private.rabota_payments_manual_v1(),private.rabota_payment_categories_v1(),
  private.rabota_payments_stock(),private.rabota_payments_begin_v1(bigint,bigint,uuid,text),
  private.rabota_payments_v1(),public.rabota_payments_v1(),
  private.rabota_record_expense_v2(numeric,text,uuid,text),public.rabota_record_expense_v2(numeric,text,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_payments_v1(),public.rabota_payments_v1(),
  private.rabota_record_expense_v2(numeric,text,uuid,text),public.rabota_record_expense_v2(numeric,text,uuid,text)
  TO authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;
