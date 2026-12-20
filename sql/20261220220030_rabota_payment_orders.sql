-- Order details, closing a job and refund splits use the existing order RPCs.
-- No copies of receipts, payouts, transfers or historical earnings.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';

-- Profit before linked expenses. Keep the original shares so reports can put
-- a reversal in the month of the actual refund. All money columns are kopecks.
CREATE VIEW private.rabota_payment_order_margins WITH (security_invoker=true) AS
WITH travel AS (
  SELECT order_id,sum(delta) AS earned FROM private.rabota_payroll_travel_events GROUP BY order_id
), managers AS (
  SELECT order_id,(sum(amount)*100)::bigint AS total,
    (sum(amount) FILTER (WHERE kind<>'refund')*100)::bigint AS original
  FROM private.rabota_manager_postings GROUP BY order_id
), expenses AS (
  -- Same deduplication and company share as the unified history.
  SELECT (s.data->>'order_id')::uuid AS order_id,sum((s.data->>'profit_expense')::bigint)::bigint AS total
  FROM private.rabota_payment_sources s
  WHERE s.kind='expense' AND s.status='active' AND s.data->>'order_id' IS NOT NULL GROUP BY 1
), receipts AS (
  SELECT r.order_id,(r.amount*100)::bigint AS revenue,r.paid_at,f.refunded_at,
    (r.paid_at IS NOT NULL AND NOT coalesce(h.payroll_on_hold,false) AND (e.order_id IS NOT NULL OR
      (o.assigned_user_id IS DISTINCT FROM private.rabota_wallet_master() AND o.service_type<>'diagnostic'))) AS verified,
    coalesce(c.total,0) AS expense,
    ((r.amount-coalesce(e.company_share,r.amount-o.travel_amount)-coalesce(p.helper_amount,0)
      +greatest(0,coalesce(t.earned,0)-o.travel_amount))*100)::bigint AS original_master,
    (coalesce(p.helper_amount,0)*100)::bigint AS original_helper,
    coalesce(m.original,0) AS original_manager,coalesce(m.total,0) AS manager,
    w.wallet,(w.facts->>'refund_master')::bigint AS refund_master,
    (greatest(0,coalesce(t.earned,0))*100)::bigint AS travel_earned
  FROM private.rabota_accounting_receipts_v1(NULL::uuid) r
  JOIN public.rabota_orders o ON o.id=r.order_id
  LEFT JOIN private.rabota_order_earnings e ON e.order_id=r.order_id
  LEFT JOIN private.rabota_payroll_earnings_v3 p ON p.order_id=r.order_id
  LEFT JOIN private.rabota_payroll_cutover_holds_v3 h ON h.order_id=r.order_id
  LEFT JOIN private.rabota_payroll_refunds_v3 f ON f.order_id=r.order_id
  LEFT JOIN private.rabota_order_money_current w ON w.order_id=r.order_id
  LEFT JOIN managers m ON m.order_id=r.order_id
  LEFT JOIN travel t ON t.order_id=r.order_id
  LEFT JOIN expenses c ON c.order_id=r.order_id
), shares AS (
  SELECT *,CASE WHEN refunded_at IS NULL THEN original_master
    WHEN wallet THEN original_master-refund_master ELSE travel_earned END AS master,
    CASE WHEN refunded_at IS NULL THEN original_helper ELSE 0 END AS helper
  FROM receipts
)
SELECT order_id,revenue,paid_at,refunded_at,verified,expense,master,helper,manager,
  CASE WHEN refunded_at IS NULL THEN revenue ELSE 0 END-master-helper-manager AS profit,
  original_master,original_helper,original_manager,
  revenue-original_master-original_helper-original_manager AS original_profit
FROM shares;
REVOKE ALL ON private.rabota_payment_order_margins FROM PUBLIC,anon,authenticated,service_role;

-- Apply even to older API paths. A historical unpaid completion may still
-- be annotated, cancelled or fully paid. Never manufacture a zero payment.
CREATE FUNCTION private.rabota_require_order_payment() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF NEW.status='Выполнен' AND NEW.paid IS NOT TRUE AND
     (NEW.service_type='diagnostic' AND NEW.price=0 AND NEW.travel_amount=0) IS NOT TRUE THEN
    IF TG_OP='UPDATE' AND OLD.status='Выполнен' AND OLD.paid IS NOT TRUE AND
       ROW(OLD.service_type,OLD.price,OLD.travel_amount) IS NOT DISTINCT FROM
       ROW(NEW.service_type,NEW.price,NEW.travel_amount) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Для завершения заказа примите полную оплату. Если кнопки нет, обновите приложение'
      USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_require_order_payment AFTER INSERT OR UPDATE ON public.rabota_orders
  FOR EACH ROW EXECUTE FUNCTION private.rabota_require_order_payment();
REVOKE ALL ON FUNCTION private.rabota_require_order_payment() FROM PUBLIC,anon,authenticated,service_role;

-- Return a single breakdown only to the owner. A transfer settles all entries
-- up to its cutoff. Any later correction is shown separately while still open.
CREATE FUNCTION private.rabota_payment_order_detail(o public.rabota_orders) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE
  row_data private.rabota_payment_order_margins%ROWTYPE;
  m private.rabota_order_money_events%ROWTYPE;
  settlement jsonb;
  recipient text;
BEGIN
  IF private.rabota_access_actor() IS DISTINCT FROM 'owner' OR o.paid IS NOT TRUE OR o.status<>'Выполнен' THEN
    RETURN '{}'::jsonb;
  END IF;
  SELECT * INTO row_data FROM private.rabota_payment_order_margins WHERE order_id=o.id;
  IF row_data.verified IS NOT TRUE THEN
    RETURN '{"income":{"verified":false}}'::jsonb;
  END IF;
  SELECT * INTO m FROM private.rabota_order_money_current WHERE order_id=o.id;
  recipient:=coalesce(m.facts->>'receiver',o.payment_received_by);
  IF o.assigned_user_id=private.rabota_wallet_master() AND
      o.paid_at>='2026-12-20 00:00:00+03'::timestamptz AND m.wallet IS NOT TRUE THEN
    recipient:=NULL;
  END IF;
  IF recipient='master' AND m.wallet THEN
    SELECT jsonb_build_object(
      'open',coalesce(sum(j.delta) FILTER (WHERE t.id IS NULL),0),
      'pending',sum(j.delta) FILTER (WHERE t.status='pending'),
      'confirmed_at',max(t.decided_at),
      'transfer_ids',coalesce(jsonb_agg(DISTINCT t.id) FILTER (WHERE t.status='confirmed'),'[]'::jsonb))
    INTO settlement
    FROM private.rabota_wallet_journal j
      LEFT JOIN private.rabota_wallet_transfers t
        ON j.id>t.prior_id AND j.id<=t.cutoff_id AND t.status<>'rejected'
    WHERE j.order_id=o.id AND j.kind IN ('payment','correction');
  END IF;
  RETURN jsonb_build_object('income',jsonb_build_object(
    'verified',true,'revenue',row_data.revenue,'master',row_data.master,'helper',row_data.helper,
    'manager',row_data.manager,'expense',row_data.expense,'profit',row_data.profit-row_data.expense,
    'receiver',recipient,'settlement',settlement));
END $$;

-- The cash returned may differ from the original split. Clients that predate
-- this field use the *verified* receipt split. Never infer missing money.
CREATE FUNCTION private.rabota_payment_refund_split(o public.rabota_orders, prior jsonb, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE
  cash bigint;
  card bigint;
BEGIN
  IF p_data ?| ARRAY['refund_cash','refund_card'] THEN
    cash:=private.rabota_money_units(p_data,'refund_cash');
    card:=private.rabota_money_units(p_data,'refund_card');
  ELSE
    cash:=private.rabota_money_units(prior,'cash');
    card:=private.rabota_money_units(prior,'card');
  END IF;
  IF cash+card IS DISTINCT FROM o.payment_amount*100 OR cash+card<=0 THEN
    RAISE EXCEPTION 'Укажите полную сумму возврата наличными и на карту' USING ERRCODE='23514';
  END IF;
  IF (cash>0 AND private.rabota_finance_allowed('refunds.create',o.assigned_user_id,'cash') IS NOT TRUE)
     OR (card>0 AND private.rabota_finance_allowed('refunds.create',o.assigned_user_id,'card') IS NOT TRUE) THEN
    RAISE EXCEPTION 'Нет доступа к выбранной кассе' USING ERRCODE='42501';
  END IF;
  RETURN jsonb_build_object('refund_cash',cash,'refund_card',card);
END $$;

-- Outside the wallet the original full-refund contract still decides whether
-- the earnings can be reversed. Attach the split to that very same request.
CREATE FUNCTION private.rabota_payment_legacy_refund(o public.rabota_orders, info jsonb, p_request_id uuid, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  prior jsonb;
  facts jsonb;
  receipt jsonb;
  total bigint:=private.rabota_money_units(p_data,'total');
BEGIN
  IF private.rabota_access_actor() IS DISTINCT FROM 'owner' OR info->'can_refund' IS DISTINCT FROM 'true'::jsonb
    OR info->'wallet' IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'Нет доступа к возврату' USING ERRCODE='42501';
  END IF;
  IF total IS DISTINCT FROM o.payment_amount*100 OR p_data->>'payer' IS DISTINCT FROM 'company'
    OR jsonb_typeof(p_data->'reason') IS DISTINCT FROM 'string' OR p_data->>'reason' !~ '[^[:space:]]'
    OR coalesce(jsonb_typeof(p_data->'travel_taken'),'null') NOT IN ('boolean','null')
    OR o.payment_received_by IS NULL OR total IS DISTINCT FROM
      private.rabota_money_units(info,'cash')+private.rabota_money_units(info,'card') THEN
    RAISE EXCEPTION 'Проверьте платёж, причину возврата и решение о поездке' USING ERRCODE='23514';
  END IF;
  SELECT m.facts INTO prior FROM private.rabota_order_money_current m WHERE m.order_id=o.id;
  prior:=coalesce(prior,jsonb_build_object('service',info->'service','travel',info->'travel','total',total,
    'receiver',o.payment_received_by,'method',o.payment_method,'cash',info->'cash','card',info->'card'));
  facts:=prior||private.rabota_payment_refund_split(o,prior,p_data)||jsonb_build_object(
    'payer','company','refund_master',0,'refund_company',total,'reason',btrim(p_data->>'reason'));
  receipt:=public.rabota_payroll_refund_v3(o.id,o.payment_amount,btrim(p_data->>'reason'),
    p_request_id,(p_data->>'travel_taken')::boolean);
  RETURN private.rabota_order_money_post(o.id,p_request_id,auth.uid(),'refund',o.updated_at,
    p_data,prior,facts,false,(receipt->>'refunded_at')::timestamptz);
END $$;

REVOKE ALL ON FUNCTION private.rabota_payment_order_detail(public.rabota_orders),
  private.rabota_payment_refund_split(public.rabota_orders,jsonb,jsonb),
  private.rabota_payment_legacy_refund(public.rabota_orders,jsonb,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;

-- Leave existing locking, ACL, idempotency and payroll logic in place. Fail
-- the entire migration if the upstream function contracts have changed.
DO $$
DECLARE
  ddl text;
  anchor text;
  method text;
BEGIN
  ddl:=pg_get_functiondef('private.rabota_order_money_info_v1(uuid)'::regprocedure);
  anchor:=$s$RETURN jsonb_build_object('version',o.updated_at,'wallet',$s$;
  IF strpos(ddl,anchor)=0 THEN RAISE EXCEPTION 'Order information contract changed'; END IF;
  EXECUTE replace(ddl,anchor,$s$RETURN private.rabota_payment_order_detail(o)||
    jsonb_build_object('version',o.updated_at,'wallet',$s$);

  ddl:=pg_get_functiondef('private.rabota_order_money_v1(uuid,timestamptz,uuid,text,jsonb)'::regprocedure);
  anchor:=$s$applies:=(info->>'wallet')::boolean;$s$;
  IF strpos(ddl,anchor)=0 THEN RAISE EXCEPTION 'Order money contract changed'; END IF;
  ddl:=replace(ddl,anchor,anchor||$s$
  IF p_action='refund' AND NOT applies AND private.rabota_access_actor()='owner' THEN
    RETURN private.rabota_payment_legacy_refund(o,info,p_request_id,p_data);
  END IF;$s$);
  anchor:='facts:=private.rabota_order_refund_facts(o,prior,p_data);';
  IF strpos(ddl,anchor)=0 THEN RAISE EXCEPTION 'Wallet refund contract changed'; END IF;
  EXECUTE replace(ddl,anchor,$s$facts:=private.rabota_order_refund_facts(o,prior,p_data)
      ||private.rabota_payment_refund_split(o,prior,p_data);$s$);

  ddl:=pg_get_functiondef('private.rabota_order_money_projection()'::regprocedure);
  FOREACH method IN ARRAY ARRAY['cash','card'] LOOP
    anchor:=format($s$%L,CASE WHEN r.order_id IS NOT NULL THEN (m.facts->>%L)::bigint$s$,'refund_'||method,method);
    IF strpos(ddl,anchor)=0 THEN RAISE EXCEPTION 'Order projection contract changed'; END IF;
    ddl:=replace(ddl,anchor,format($s$%L,CASE WHEN r.order_id IS NOT NULL THEN
      coalesce((m.facts->>%L)::bigint,(m.facts->>%L)::bigint)$s$,'refund_'||method,'refund_'||method,method));
  END LOOP;
  EXECUTE ddl;
END $$;

NOTIFY pgrst,'reload schema';
COMMIT;
