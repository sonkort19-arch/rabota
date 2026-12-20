-- Apply with the previous three migrations under one transaction at release.
-- A later rerun scans only unlinked receipts. No balance reset or synthetic payment.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path='';

CREATE OR REPLACE FUNCTION private.rabota_wallet_import_v1()
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  start_at constant timestamptz:='2026-12-20 00:00:00+03';
  master_id uuid:=private.rabota_wallet_master();
  o public.rabota_orders%ROWTYPE;
  issue text;
  cause text;
BEGIN
  IF master_id IS NULL OR master_id IS DISTINCT FROM
    (SELECT master_user_id FROM private.rabota_payroll_policy_v3 WHERE singleton) THEN
    RAISE EXCEPTION 'Проверьте привязку кассы и действующую политику мастера';
  END IF;
  PERFORM private.rabota_wallet_lock();
  PERFORM 1 FROM public.rabota_members WHERE user_id=master_id FOR UPDATE;
  FOR o IN SELECT a.* FROM public.rabota_orders a
     WHERE a.assigned_user_id=master_id AND a.paid AND
       (a.paid_at>=start_at OR (a.paid_at IS NULL AND (a.completed_at>=start_at OR EXISTS(
         SELECT FROM private.rabota_payroll_earnings_v3 e WHERE e.order_id=a.id AND e.earned_at>=start_at))))
       AND NOT EXISTS (SELECT FROM private.rabota_order_money_events x WHERE x.order_id=a.id)
       AND NOT EXISTS (SELECT FROM private.rabota_wallet_issues i WHERE i.id=a.id)
     ORDER BY a.paid_at,a.id FOR UPDATE
  LOOP
    issue:='payment';
    cause:=NULL;
    IF o.paid_at IS NULL THEN cause:='Неизвестен момент оплаты. Дата визита не заменяет время платежа.';
    ELSIF o.payment_amount IS NULL OR o.payment_amount IS DISTINCT FROM o.price+o.travel_amount
       OR o.payment_method IS NULL OR o.paid_by IS NULL THEN
      cause:='Не подтверждены сумма, способ или автор клиентской оплаты.';
    ELSIF EXISTS(SELECT FROM private.rabota_payroll_refunds_v3 r WHERE r.order_id=o.id) THEN
      cause:='Уже был возврат. Требуется сверить плательщика и распределение.';
    ELSIF EXISTS(SELECT FROM public.rabota_cash_transfer_events t WHERE t.order_id=o.id)
       OR EXISTS(SELECT FROM public.rabota_cash_collections c WHERE c.order_id=o.id)
       OR EXISTS(SELECT FROM public.rabota_finance_operations f WHERE f.voided_at IS NULL
         AND (f.order_id=o.id OR (f.master_user_id=master_id AND f.kind='raul_payout' AND f.created_at>=o.paid_at))) THEN
      cause:='Есть связанная выплата, передача или расход. Повторный учёт приостановлен.';
    ELSIF o.payment_received_by IS NULL THEN cause:='Не сохранён получатель.';
    ELSIF o.payment_received_by='company' OR o.paid_by IS DISTINCT FROM master_id THEN
      -- The old RPC always wrote "company" for a manager or owner. Preserve
      -- that historical field. Only a verified fact can change custody.
      issue:='legacy_receiver';
      cause:='Старая форма выбрала получателя по роли. Уточните, у кого остались деньги клиента.';
    ELSE
      BEGIN
        PERFORM private.rabota_register_paid_order(o.id);
      EXCEPTION WHEN check_violation OR no_data_found THEN
        cause:='Проверьте условия начислений, дорогу и ранее проведённые операции.';
      END;
    END IF;
    IF cause IS NOT NULL THEN
      INSERT INTO private.rabota_wallet_issues(id,kind,reason,version,order_number,amount)
      VALUES(o.id,issue,cause,o.updated_at,o.order_number,o.payment_amount*100);
    END IF;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION private.rabota_wallet_import_v1() FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.rabota_wallet_resolve_v1(
  p_order_id uuid,p_version timestamptz,p_receiver text,p_reason text,p_request_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  o public.rabota_orders%ROWTYPE;
  prior private.rabota_wallet_requests%ROWTYPE;
  result jsonb;
  fp bytea;
BEGIN
  PERFORM private.rabota_wallet_lock();
  IF private.rabota_wallet_actor() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Уточнить получателя может только владелец' USING ERRCODE='42501';
  END IF;
  IF p_order_id IS NULL OR p_request_id IS NULL OR p_version IS NULL OR
     p_receiver IS NULL OR p_receiver NOT IN ('master','company') OR
     length(btrim(coalesce(p_reason,''))) NOT BETWEEN 1 AND 240 OR p_reason !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'Укажите получателя и основание сверки' USING ERRCODE='23514';
  END IF;
  fp:=sha256(convert_to(jsonb_build_array('resolve',p_order_id,extract(epoch from p_version),p_receiver,p_reason)::text,'UTF8'));
  SELECT * INTO prior FROM private.rabota_wallet_requests WHERE request_id=p_request_id;
  IF FOUND THEN
    IF prior.actor<>auth.uid() OR prior.fingerprint<>fp THEN
      RAISE EXCEPTION 'Другие реквизиты того же запроса' USING ERRCODE='23505';
    END IF;
    RETURN prior.result;
  END IF;
  PERFORM 1 FROM public.rabota_members WHERE user_id=private.rabota_wallet_master() FOR UPDATE;
  SELECT * INTO o FROM public.rabota_orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND OR o.updated_at IS DISTINCT FROM p_version OR NOT EXISTS(
    SELECT FROM private.rabota_wallet_issues i WHERE i.id=p_order_id AND i.kind='legacy_receiver'
      AND i.version=p_version AND i.amount=o.payment_amount*100 AND i.resolved_at IS NULL)
    OR EXISTS(SELECT FROM private.rabota_order_money_events WHERE order_id=p_order_id) THEN
    RAISE EXCEPTION 'Сверка уже выполнена или заказ изменился' USING ERRCODE='40001';
  END IF;
  PERFORM private.rabota_register_paid_order(o.id,p_receiver);
  UPDATE private.rabota_wallet_issues SET resolved_at=clock_timestamp() WHERE id=o.id;
  result:=jsonb_build_object('ok',true,'request_id',p_request_id,'receiver',p_receiver);
  INSERT INTO private.rabota_wallet_requests(request_id,actor,actor_name,action,fingerprint,result,previous,current_record)
   VALUES(p_request_id,auth.uid(),private.rabota_wallet_name(auth.uid()),'resolve',fp,result,
     jsonb_build_object('order_id',o.id,'receiver',o.payment_received_by,'version',o.updated_at),
     jsonb_build_object('order_id',o.id,'order_number',o.order_number,'receiver',p_receiver,'reason',p_reason,'amount',o.payment_amount*100));
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION private.rabota_wallet_resolution_v1(p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM private.rabota_wallet_lock();
  IF private.rabota_wallet_actor() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Нет доступа к сверке' USING ERRCODE='42501';
  END IF;
  RETURN (SELECT result FROM private.rabota_wallet_requests
    WHERE request_id=p_request_id AND actor=auth.uid() AND action='resolve');
END $$;

CREATE OR REPLACE FUNCTION public.rabota_wallet_resolve_v1(
  p_order_id uuid,p_version timestamptz,p_receiver text,p_reason text,p_request_id uuid
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_wallet_resolve_v1(p_order_id,p_version,p_receiver,p_reason,p_request_id);
CREATE OR REPLACE FUNCTION public.rabota_wallet_resolution_v1(p_request_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_wallet_resolution_v1(p_request_id);
REVOKE ALL ON FUNCTION private.rabota_wallet_resolution_v1(uuid),public.rabota_wallet_resolution_v1(uuid),
  private.rabota_wallet_resolve_v1(uuid,timestamptz,text,text,uuid),public.rabota_wallet_resolve_v1(uuid,timestamptz,text,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_wallet_resolution_v1(uuid),public.rabota_wallet_resolution_v1(uuid),
  private.rabota_wallet_resolve_v1(uuid,timestamptz,text,text,uuid),public.rabota_wallet_resolve_v1(uuid,timestamptz,text,text,uuid)
  TO authenticated;

-- Guard payouts from both new and older clients until the historical
-- attribution is resolved. No restriction is applied to other employees.
CREATE OR REPLACE FUNCTION private.rabota_check_unresolved_pay()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NEW.master_user_id=private.rabota_wallet_master() AND EXISTS(
      SELECT FROM private.rabota_wallet_issues WHERE resolved_at IS NULL) THEN
    RAISE EXCEPTION 'Сначала уточните спорные оплаты в кассе Рауля' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.rabota_check_unresolved_pay() FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER rabota_check_unresolved_pay BEFORE INSERT ON public.rabota_finance_operations
 FOR EACH ROW WHEN (NEW.kind='raul_payout') EXECUTE FUNCTION private.rabota_check_unresolved_pay();

SELECT private.rabota_wallet_import_v1();
NOTIFY pgrst,'reload schema';
COMMIT;
