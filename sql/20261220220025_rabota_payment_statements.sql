-- A personal statement and the owner's matching read-only calculation.
-- All RPC amounts are integer kopecks, calendar days use Moscow time.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='55s';

-- Extract the existing allocation calculation once. Its two guarded callers
-- set the viewer and the detail flag. A direct employee RPC still has exactly
-- the original role, account, wallet and accrual checks.
DO $split$
DECLARE
  previous text;
  calculate text;
BEGIN
  SELECT prosrc INTO STRICT previous FROM pg_proc
    WHERE oid='private.rabota_raul_earnings_v1(date,date)'::regprocedure;
  IF md5(previous)<>'bb89c49a03957b1e5826c82b40c92235' THEN
    RAISE EXCEPTION 'Проверьте версию выписки мастера перед обновлением';
  END IF;
  calculate:='DECLARE '||substring(previous FROM position('start_at constant' IN previous)
    FOR position('  IF viewer IS NULL' IN previous)-position('start_at constant' IN previous))
    ||substring(previous FROM position('  IF p_from IS NULL' IN previous));
  EXECUTE format('CREATE FUNCTION private.rabota_payment_holder_statement(viewer uuid,details boolean,p_from date,p_to date)
    RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='''' AS %L',calculate);
END $split$;
REVOKE ALL ON FUNCTION private.rabota_payment_holder_statement(uuid,boolean,date,date)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.rabota_raul_earnings_v1(p_from date,p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  viewer uuid:=auth.uid();
  rights jsonb:=private.rabota_my_rights();
BEGIN
  IF viewer IS NULL OR viewer IS DISTINCT FROM private.rabota_wallet_master()
    OR private.rabota_access_actor() IS DISTINCT FROM 'master'
    OR rights->'wallet.enabled' IS DISTINCT FROM 'true'::jsonb
    OR rights->'wallet.accruals' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'Нет доступа к личному заработку' USING ERRCODE='42501';
  END IF;
  RETURN private.rabota_payment_holder_statement(viewer,rights->'wallet.reconcile'='true'::jsonb,p_from,p_to);
END $$;

CREATE FUNCTION private.rabota_payment_staff_v1(p_member uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  viewer uuid:=auth.uid();
  viewer_role text:=private.rabota_access_actor();
  subject uuid:=coalesce(p_member,viewer);
  rights jsonb:=private.rabota_finance_context();
  is_owner boolean:=viewer_role='owner';
  today date:=(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date;
  result jsonb;
  member_role text;
  terms jsonb;
  history jsonb;
  master_start timestamptz;
  see_orders boolean;
BEGIN
  IF viewer IS NULL OR viewer_role IS NULL OR
     (NOT is_owner AND (viewer_role<>'manager' OR subject<>viewer
        OR NOT private.rabota_in_ledger(rights,'salary.enabled',subject,NULL))) THEN
    RAISE EXCEPTION 'Нет доступа к этой выписке' USING ERRCODE='42501';
  END IF;
  IF is_owner THEN
    SELECT to_jsonb(p),p.role INTO result,member_role
      FROM private.rabota_payment_staff_totals() p WHERE p.id=subject;
    IF result IS NULL THEN RAISE EXCEPTION 'Сотрудник не найден' USING ERRCODE='22023'; END IF;
    SELECT activated_at INTO master_start FROM private.rabota_payroll_policy_v3 WHERE singleton;
    IF result->'holder'='true'::jsonb AND today>=date '2026-12-20' THEN
      result:=result||jsonb_build_object('statement',
        private.rabota_payment_holder_statement(subject,false,date '2026-12-20',today)->'orders');
    END IF;
  ELSE
    -- Do not compute a staff directory, other employees' balances or their
    -- transactions when a manager opens their own statement.
    member_role:='manager';
    SELECT jsonb_build_object('id',subject,'role',member_role,'active',true,'holder',false,
      'earned',(100*earned)::bigint,'paid',(100*paid)::bigint,'due',(100*greatest(earned-paid,0))::bigint,
      'review',false) INTO result FROM private.rabota_manager_totals(subject);
  END IF;
  result:=result||jsonb_build_object('today',today,'restricted',NOT is_owner AND
    NOT (private.rabota_in_ledger(rights,'salary.enabled',subject,'cash')
      AND private.rabota_in_ledger(rights,'salary.enabled',subject,'card')));
  IF member_role='manager' THEN
    terms:=private.rabota_manager_snapshot(subject);
    result:=result||jsonb_build_object('configured',terms->'configured',
      'months',coalesce((SELECT jsonb_agg(jsonb_build_object(
        'month',m->'month','closed',m->'closed','minimum',((m->>'minimum')::numeric*100)::bigint,
        'topup',((m->>'topup')::numeric*100)::bigint) ORDER BY m->>'month' DESC)
        FROM jsonb_array_elements(terms->'months') m),'[]'::jsonb));
  END IF;
  see_orders:=is_owner OR (rights @> '{"orders.enabled":true,"orders.full":true}' AND
    rights->>'orders.scope' IN ('all','own','assigned'));
  IF member_role='manager' AND see_orders THEN
    WITH visible AS MATERIALIZED (
      SELECT created_at,paid_at,paid AND status='Выполнен' AS completed
      FROM public.rabota_orders
      WHERE created_by=subject AND (is_owner OR rights->>'orders.scope' IN ('own','all')
        OR private.rabota_order_allowed('orders.full',id))
    ), activity AS (
      SELECT to_char(created_at AT TIME ZONE 'Europe/Moscow','YYYY-MM') AS month,1 AS booked,0 AS paid FROM visible
      UNION ALL
      SELECT to_char(paid_at AT TIME ZONE 'Europe/Moscow','YYYY-MM'),0,1 FROM visible
      WHERE completed AND paid_at IS NOT NULL
    )
    SELECT result||jsonb_build_object('activity',coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.month DESC),'[]'))
    INTO result FROM (SELECT month,sum(booked) AS booked,sum(paid) AS paid FROM activity GROUP BY month) a;
  END IF;

  -- Keep the underlying payroll events, including signed changes and
  -- reversals. The single payment-actions entry only groups cash/card legs.
  WITH earnings AS (
    SELECT p.order_id,p.occurred_at AS ts,CASE WHEN p.kind LIKE 'correction-%' THEN 'correction'
      ELSE p.kind END AS kind,(100*p.amount)::bigint AS amount
    FROM private.rabota_manager_postings p WHERE p.member_id=subject
    UNION ALL SELECT NULL,((m.month+interval '1 month') AT TIME ZONE 'Europe/Moscow')-interval '1 microsecond',
      'minimum',(100*m.amount)::bigint FROM private.rabota_manager_months m WHERE m.member_id=subject AND m.amount>0
    UNION ALL
    SELECT e.order_id,v.ts,v.kind,(100*v.amount)::bigint
    FROM private.rabota_payroll_earnings_v3 e LEFT JOIN private.rabota_payroll_refunds_v3 r USING(order_id)
    CROSS JOIN LATERAL (VALUES(e.earned_at,'assistance',e.helper_amount),(r.refunded_at,'refund',-e.helper_amount)) v(ts,kind,amount)
    WHERE is_owner AND e.helper_id=subject AND v.ts IS NOT NULL
    UNION ALL
    SELECT e.order_id,v.ts,v.kind,(100*v.amount)::bigint
    FROM private.rabota_order_earnings e LEFT JOIN private.rabota_payroll_refunds_v3 r USING(order_id)
    CROSS JOIN LATERAL (VALUES(e.earned_at,'order',e.earned_amount),(r.refunded_at,'refund',-e.earned_amount)) v(ts,kind,amount)
    WHERE is_owner AND e.master_user_id=subject AND v.ts IS NOT NULL AND NOT EXISTS (
      SELECT FROM private.rabota_payroll_cutover_holds_v3 h WHERE h.order_id=e.order_id AND h.payroll_on_hold)
    UNION ALL SELECT e.order_id,e.occurred_at,'travel',(100*e.delta)::bigint
    FROM private.rabota_payroll_travel_events e WHERE is_owner AND e.master_user_id=subject
  ), physical AS (
    SELECT p.id,p.created_at,p.payment_method,(p.amount*100)::bigint AS amount
    FROM private.rabota_payroll_operations_v3(subject,master_start) p WHERE is_owner
    UNION ALL
    SELECT f.id,f.created_at,f.payment_method,(f.amount*100)::bigint FROM public.rabota_finance_operations f
    WHERE f.master_user_id=subject AND f.voided_at IS NULL
      AND (f.kind='manager_payout' OR (is_owner AND f.kind='helper_payout'))
  ), links AS (
    SELECT m.id,m.at_time,j.operation_id
    FROM private.rabota_payment_actions m
    CROSS JOIN LATERAL unnest(m.finance_ids) j(operation_id)
    WHERE m.voided_at IS NULL AND m.kind='payout' AND m.member_id=subject
  ), paid AS (
    SELECT coalesce(l.id,p.id) AS id,coalesce(l.at_time,p.created_at) AS ts,sum(p.amount)::bigint AS amount,
       coalesce(sum(p.amount) FILTER(WHERE p.payment_method='cash'),0)::bigint AS cash,
       coalesce(sum(p.amount) FILTER(WHERE p.payment_method='card'),0)::bigint AS card
    FROM physical p LEFT JOIN links l ON l.operation_id=p.id
    GROUP BY coalesce(l.id,p.id),coalesce(l.at_time,p.created_at)
    HAVING is_owner OR bool_and(private.rabota_in_ledger(rights,'salary.enabled',subject,p.payment_method))
  ), events AS (
    SELECT e.*,NULL::bigint AS cash,NULL::bigint AS card FROM earnings e
    UNION ALL
    SELECT NULL,p.ts,'payout',p.amount,p.cash,p.card FROM paid p
    UNION ALL
    SELECT (v->>'order_id')::uuid,(v->>'occurred_at')::timestamptz,k.kind,
      (100*(v->>'amount')::numeric*k.sign)::bigint,NULL,NULL
    FROM (VALUES ('held','held',1),('payroll_reallocated','reallocated',-1)) k(field,kind,sign)
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN is_owner
      THEN private.rabota_order_payroll_events(subject,k.field) ELSE '[]' END) v
  )
  SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'kind',e.kind,'amount',e.amount,'day',to_char(e.ts AT TIME ZONE 'Europe/Moscow','YYYY-MM-DD'),
    'order_id',o.id,'order_number',o.order_number,'service_type',o.service_type,
    'cash',e.cash,'card',e.card)) ORDER BY e.ts DESC,e.kind,e.order_id),'[]') INTO history
  FROM events e LEFT JOIN public.rabota_orders o ON o.id=e.order_id AND see_orders AND
    (is_owner OR (o.created_by=viewer AND (rights->>'orders.scope' IN ('own','all')
      OR private.rabota_order_allowed('orders.full',o.id))));
  RETURN result||jsonb_build_object('history',history);
END $$;

CREATE FUNCTION public.rabota_payment_staff_v1(p_member uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_payment_staff_v1(p_member);
REVOKE ALL ON FUNCTION private.rabota_payment_staff_v1(uuid),public.rabota_payment_staff_v1(uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_payment_staff_v1(uuid),public.rabota_payment_staff_v1(uuid)
  TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
