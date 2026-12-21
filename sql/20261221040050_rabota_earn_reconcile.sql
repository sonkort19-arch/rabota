-- Only documented pre-cutover receipts. Preserve marked_at, order versions,
-- existing payroll credit, cash history and the actual uncertainty about time.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';
CREATE FUNCTION private.rabota_prior_receipt(
  p_owner uuid,p_order uuid,p_day date,p_amount bigint,p_retained bigint,p_basis text,p_request uuid
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  o public.rabota_orders%ROWTYPE;
  old private.rabota_prior_receipts%ROWTYPE;
  holder uuid:=private.rabota_wallet_master();
BEGIN
  PERFORM private.rabota_payments_lock();
  IF NOT EXISTS(SELECT FROM public.rabota_members WHERE user_id=p_owner AND role='owner'
    AND active AND blocked_at IS NULL AND archived_at IS NULL) THEN
    RAISE EXCEPTION 'Проверьте владельца' USING ERRCODE='42501';
  END IF;
  SELECT * INTO old FROM private.rabota_prior_receipts WHERE order_id=p_order;
  IF FOUND THEN
    IF (old.approved_by,old.paid_day,old.retained+old.share,old.retained,old.basis,old.request_id)
      IS NOT DISTINCT FROM (p_owner,p_day,p_amount,p_retained,p_basis,p_request) THEN RETURN; END IF;
    RAISE EXCEPTION 'Сведения уже подтверждены' USING ERRCODE='23505';
  END IF;
  SELECT * INTO STRICT o FROM public.rabota_orders WHERE id=p_order FOR UPDATE;
  IF NOT EXISTS(SELECT FROM private.rabota_wallet_issues i
      JOIN private.rabota_payroll_baseline_orders a ON a.order_id=i.id AND a.disputed
      JOIN private.rabota_payroll_baseline b ON b.id=a.baseline_id AND b.role='master'
      JOIN private.rabota_order_earnings e ON e.order_id=i.id AND e.master_user_id=b.member_id
      JOIN private.rabota_payment_opening t ON t.started_at=b.cutoff
      WHERE i.id=p_order AND i.kind='legacy_receiver' AND i.resolved_at IS NULL AND i.version=o.updated_at
        AND i.amount=p_amount AND o.payment_amount*100=p_amount AND o.travel_amount=0 AND o.price=o.payment_amount
        AND o.assigned_user_id=holder AND o.paid AND o.status='Выполнен' AND b.member_id=holder
        AND o.paid_at<t.started_at AND p_day<=b.settled_on AND b.settled>=p_retained
        AND e.earned_amount*100=p_retained AND e.earned_amount>0)
    OR EXISTS(SELECT FROM private.rabota_order_money_events WHERE order_id=p_order)
    OR EXISTS(SELECT FROM private.rabota_wallet_journal WHERE order_id=p_order)
    OR EXISTS(SELECT FROM private.rabota_payroll_refunds_v3 WHERE order_id=p_order)
    OR NOT EXISTS(SELECT FROM private.rabota_payment_existing WHERE origin='receipt' AND source=p_order) THEN
    RAISE EXCEPTION 'Нужна новая сверка заказа, выплаты и кассы' USING ERRCODE='40001';
  END IF;
  INSERT INTO private.rabota_prior_receipts(order_id,master_id,paid_day,recorded_payment_at,retained,share,approved_by,basis,request_id)
    VALUES(p_order,holder,p_day,o.paid_at,p_retained,p_amount-p_retained,p_owner,btrim(p_basis),p_request);
  UPDATE private.rabota_wallet_issues SET resolved_at=clock_timestamp() WHERE id=p_order AND resolved_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Заказ уже проверен' USING ERRCODE='40001'; END IF;
END $$;
REVOKE ALL ON FUNCTION private.rabota_prior_receipt(uuid,uuid,date,bigint,bigint,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;

-- The history retains registration time. Day-only evidence changes the day
-- used by reports, without fabricating a time of day or a new movement.
DO $dates$
DECLARE ddl text;
BEGIN
  ddl:=pg_get_viewdef('private.rabota_payment_sources'::regclass,true);
  IF cardinality(string_to_array(ddl,'o.payment_received_by'))<>2
    OR position($a$'customer_amount', r.amount$a$ IN ddl)=0 THEN
    RAISE EXCEPTION 'Review receipt projection';
  END IF;
  ddl:=replace(ddl,'o.payment_received_by',
    $a$CASE WHEN EXISTS(SELECT FROM private.rabota_prior_receipts z WHERE z.order_id=o.id)
      THEN 'master' ELSE o.payment_received_by END$a$);
  ddl:=replace(ddl,$a$'customer_amount', r.amount$a$,
    $a$'customer_amount', r.amount, 'paid_day',(SELECT paid_day FROM private.rabota_prior_receipts z WHERE z.order_id=r.id)$a$);
  EXECUTE 'CREATE OR REPLACE VIEW private.rabota_payment_sources WITH (security_invoker=true) AS '||ddl;
  ddl:=pg_get_functiondef('private.rabota_payment_holder_statement(uuid,boolean,date,date)'::regprocedure);
  IF position('AND o.paid_at>=start_at' IN ddl)=0 THEN RAISE EXCEPTION 'Review holder date filter'; END IF;
  EXECUTE replace(ddl,'AND o.paid_at>=start_at',
    'AND o.paid_at>=start_at AND NOT EXISTS(SELECT FROM private.rabota_prior_receipts a WHERE a.order_id=o.id)');
  ddl:=pg_get_functiondef('private.rabota_payment_income_v1()'::regprocedure);
  IF position('o.paid_at,m.refunded_at' IN ddl)=0 THEN RAISE EXCEPTION 'Review income dates'; END IF;
  EXECUTE replace(ddl,'o.paid_at,m.refunded_at','o.paid_at,(SELECT paid_day FROM private.rabota_prior_receipts a WHERE a.order_id=o.id) AS paid_day,m.refunded_at');
  ddl:=pg_get_functiondef('private.rabota_payment_order_detail(public.rabota_orders)'::regprocedure);
  IF position($a$IF recipient='master' AND m.wallet THEN$a$ IN ddl)=0 THEN
    RAISE EXCEPTION 'Review receipt details';
  END IF;
  EXECUTE replace(ddl,$a$IF recipient='master' AND m.wallet THEN$a$,$b$IF EXISTS (
    SELECT FROM private.rabota_prior_receipts z WHERE z.order_id=o.id
  ) THEN
    recipient:='master';
    SELECT jsonb_build_object('prior_day',z.paid_day,'registered_at',z.recorded_payment_at,
      'open',0,'transfer_ids','[]'::jsonb) INTO settlement
      FROM private.rabota_prior_receipts z WHERE z.order_id=o.id;
  ELSIF recipient='master' AND m.wallet THEN$b$);
END $dates$;

-- A real, previously recorded deposit must exist for a post-opening offset.
-- A confirmed transfer already allocates its whole amount and cannot be reused.
CREATE TABLE private.rabota_earn_links(
  order_id uuid PRIMARY KEY REFERENCES public.rabota_orders(id),
  deposit uuid NOT NULL UNIQUE REFERENCES private.rabota_payment_actions(id),
  actor uuid NOT NULL REFERENCES public.rabota_members(user_id),
  request_id uuid NOT NULL UNIQUE,
  version text NOT NULL,
  amount bigint NOT NULL CHECK(amount>0),
  basis text NOT NULL CHECK(length(btrim(basis)) BETWEEN 3 AND 240),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE private.rabota_earn_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_earn_links FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.rabota_check_deposit_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF EXISTS(SELECT FROM private.rabota_earn_links WHERE deposit=OLD.id) THEN
    RAISE EXCEPTION 'Эта операция уже учтена в расчёте с мастером' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_check_deposit_link BEFORE UPDATE OR DELETE ON private.rabota_payment_actions
  FOR EACH ROW WHEN(OLD.kind IN ('deposit','adjust')) EXECUTE FUNCTION private.rabota_check_deposit_link();

CREATE VIEW private.rabota_earn_matches WITH (security_invoker=true) AS
 SELECT o.id AS order_id,o.order_number,o.paid_at,
   j.delta AS amount,j.id::text||'/'||extract(epoch FROM o.updated_at)::text AS version,
   a.id,a.at_time,a.cash,a.card,a.title
 FROM private.rabota_order_money_events e
 JOIN public.rabota_orders o ON o.id=e.order_id AND o.paid AND o.status='Выполнен'
   AND o.assigned_user_id=private.rabota_wallet_master() AND o.paid_at=e.at_time
 JOIN private.rabota_wallet_journal j ON j.order_id=o.id AND j.kind='payment' AND j.source_id=e.request_id
 JOIN private.rabota_payment_actions a ON a.kind IN ('deposit','adjust') AND a.voided_at IS NULL
   AND a.cash>=0 AND a.card>=0 AND a.cash+a.card=j.delta AND a.recorded_at<(e.facts->>'recorded_at')::timestamptz
   AND a.at_time>=date_trunc('day',e.at_time,'Europe/Moscow') AND a.recorded_at>=e.at_time
 WHERE e.wallet AND e.action='pay' AND e.facts @> '{"receiver":"master","backdated":true}'
   AND e.at_time>='2026-12-20T00:00:00+03' AND j.delta>0
   AND NOT EXISTS(SELECT FROM private.rabota_earn_links l WHERE l.deposit=a.id OR l.order_id=o.id)
   AND NOT EXISTS(SELECT FROM private.rabota_order_money_events x WHERE x.order_id=o.id AND x.action<>'pay')
   AND NOT EXISTS(SELECT FROM private.rabota_wallet_transfers t
     WHERE t.status<>'rejected' AND j.id>t.prior_id AND j.id<=t.cutoff_id);
REVOKE ALL ON private.rabota_earn_matches FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.rabota_earn_links_v1(p_request uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF private.rabota_access_actor() IS DISTINCT FROM 'owner' THEN RAISE EXCEPTION 'Только владелец' USING ERRCODE='42501'; END IF;
  IF p_request IS NOT NULL THEN
    RETURN jsonb_build_object('linked',EXISTS(SELECT FROM private.rabota_earn_links WHERE actor=auth.uid() AND request_id=p_request));
  END IF;
  RETURN jsonb_build_object('orders',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.paid_at DESC,x.order_id)
    FROM (SELECT order_id,order_number,amount,paid_at,version,jsonb_agg(jsonb_build_object(
      'id',id,'at_time',at_time,'amount',amount,'cash',cash,'card',card,'title',title) ORDER BY at_time DESC,id) AS receipts
      FROM private.rabota_earn_matches GROUP BY order_id,order_number,amount,paid_at,version) x),'[]'));
END $$;
CREATE FUNCTION private.rabota_earn_link_v1(p_order uuid,p_version text,p_receipt uuid,p_reason text,p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE prior private.rabota_earn_links; item private.rabota_earn_matches; actor_id uuid:=auth.uid();
BEGIN
  IF private.rabota_access_actor() IS DISTINCT FROM 'owner' OR actor_id IS NULL THEN
    RAISE EXCEPTION 'Только владелец' USING ERRCODE='42501';
  END IF;
  IF p_request IS NULL OR coalesce(length(btrim(p_reason)),0) NOT BETWEEN 3 AND 240 THEN
    RAISE EXCEPTION 'Укажите основание' USING ERRCODE='23514';
  END IF;
  PERFORM private.rabota_payments_lock();
  IF private.rabota_wallet_actor() IS DISTINCT FROM 'owner' THEN RAISE EXCEPTION 'Доступ закрыт' USING ERRCODE='42501'; END IF;
  SELECT * INTO prior FROM private.rabota_earn_links WHERE request_id=p_request;
  IF FOUND THEN
    IF (prior.order_id,prior.version,prior.deposit,prior.basis,prior.actor)
      IS DISTINCT FROM (p_order,p_version,p_receipt,btrim(p_reason),actor_id) THEN
      RAISE EXCEPTION 'Данные запроса изменились' USING ERRCODE='23505';
    END IF;
    RETURN '{"linked":true}'::jsonb;
  END IF;
  PERFORM 1 FROM private.rabota_payment_actions WHERE id=p_receipt FOR UPDATE;
  SELECT * INTO item FROM private.rabota_earn_matches
    WHERE order_id=p_order AND version=p_version AND id=p_receipt;
  IF NOT FOUND THEN RAISE EXCEPTION 'Состав расчёта изменился. Обновите кассу' USING ERRCODE='40001'; END IF;
  INSERT INTO private.rabota_earn_links(order_id,deposit,actor,request_id,version,amount,basis)
    VALUES(p_order,p_receipt,actor_id,p_request,p_version,item.amount,btrim(p_reason));
  PERFORM private.rabota_wallet_append('correction',p_request,p_order,-item.amount,
    jsonb_build_object('order_number',item.order_number,'early_deposit',true,'deposit_id',p_receipt,
      'reason',btrim(p_reason),'actor',private.rabota_wallet_name(actor_id)));
  RETURN '{"linked":true}'::jsonb;
END $$;

DO $frozen$
DECLARE ddl text:=pg_get_functiondef('private.rabota_wallet_order_status(uuid)'::regprocedure);
BEGIN
  IF position('SELECT coalesce((' IN ddl)=0 THEN RAISE EXCEPTION 'Review historical corrections'; END IF;
  EXECUTE replace(ddl,'SELECT coalesce((', $a$SELECT coalesce((SELECT 'confirmed'::text
    FROM private.rabota_earn_links WHERE order_id=p_order_id),($a$);
END $frozen$;

CREATE FUNCTION public.rabota_earn_links_v1(p_request uuid DEFAULT NULL) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_earn_links_v1(p_request);
CREATE FUNCTION public.rabota_earn_link_v1(p_order uuid,p_version text,p_receipt uuid,p_reason text,p_request uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_earn_link_v1(p_order,p_version,p_receipt,p_reason,p_request);
REVOKE ALL ON FUNCTION private.rabota_check_deposit_link(),private.rabota_earn_links_v1(uuid),public.rabota_earn_links_v1(uuid),
  private.rabota_earn_link_v1(uuid,text,uuid,text,uuid),public.rabota_earn_link_v1(uuid,text,uuid,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_earn_links_v1(uuid),public.rabota_earn_links_v1(uuid),
  private.rabota_earn_link_v1(uuid,text,uuid,text,uuid),public.rabota_earn_link_v1(uuid,text,uuid,text,uuid)
  TO authenticated;
COMMIT;
