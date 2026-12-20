-- A single consistent read for the owner's earnings and acquisition reports.
-- Reuse the same order margins and movements as order details and the actual
-- cash drawer. No phone numbers, payroll rules or expense attachments leave SQL.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

CREATE FUNCTION private.rabota_payment_income_v1() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor uuid:=auth.uid();
BEGIN
  IF actor IS NULL OR private.rabota_access_actor() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Отчёт доступен только владельцу' USING ERRCODE='42501';
  END IF;

  RETURN (
    WITH inquiries AS MATERIALIZED (
      SELECT i.id,i.source,i.created_at,p.phone
      FROM private.rabota_prospect_inquiries i
      JOIN private.rabota_prospects p ON p.id=i.prospect_id AND p.archived_at IS NULL
    ), orders AS MATERIALIZED (
      SELECT o.id,o.order_number,o.created_at,o.client_source,o.status,o.paid,o.paid_at,
        coalesce(i.phone,private.rabota_prospect_phone(o.phone)) AS phone,
        coalesce(c.cancelled_at,l.cancelled_at) AS cancelled_at
      FROM public.rabota_orders o
      LEFT JOIN private.rabota_order_cancellations c ON c.order_id=o.id
      LEFT JOIN private.rabota_prospect_orders l ON l.order_id=o.id
      LEFT JOIN inquiries i ON i.id=l.inquiry_id
    ), contacts AS MATERIALIZED (
      -- A direct booking and a prospect converted to a booking must not be
      -- counted twice. An order without a usable phone stays unlinked.
      SELECT DISTINCT ON (phone) phone,id,source,created_at
      FROM (
        SELECT phone,id,source,created_at,0 AS priority FROM inquiries
        UNION ALL
        SELECT phone,id,client_source,created_at,1 FROM orders WHERE phone IS NOT NULL
      ) first_touch
      ORDER BY phone,created_at,priority,id
    ), trips AS (
      SELECT order_id,(sum(delta)*100)::bigint AS amount,max(occurred_at) AS last_at
      FROM private.rabota_payroll_travel_events GROUP BY order_id
    ), projected AS (
      SELECT o.id,o.order_number,o.created_at,o.status,o.paid,c.id AS client,
        CASE WHEN c.id IS NULL THEN o.client_source END AS source,
        CASE WHEN o.status='Отменён' THEN coalesce(m.refunded_at,o.cancelled_at) END AS cancelled_at,
        -- Never substitute completion or accrual time for an unknown payment date.
        o.paid_at,m.refunded_at,m.revenue,m.verified,m.master,m.helper,m.manager,m.profit,
        CASE WHEN m.verified IS FALSE AND h.payroll_on_hold THEN h.reason END AS review_reason,
        m.original_master,m.original_helper,m.original_manager,m.original_profit,
        CASE WHEN m.order_id IS NULL AND o.status='Отменён' AND t.amount>0 THEN t.amount END AS lost_trip,
        t.last_at AS trip_at
      FROM orders o
      LEFT JOIN contacts c ON c.phone=o.phone
      LEFT JOIN private.rabota_payment_order_margins m ON m.order_id=o.id
      LEFT JOIN private.rabota_payroll_cutover_holds_v3 h ON h.order_id=o.id
      LEFT JOIN trips t ON t.order_id=o.id
    ), costs AS (
      -- The actual postings include the guaranteed minimum and corrections.
      SELECT (j->>'order_id')::uuid AS order_id,(j->>'occurred_at')::timestamptz AS at_time,
        ((j->>'amount')::numeric*100)::bigint AS amount
      FROM jsonb_array_elements(private.rabota_manager_costs()) j
    ), expenses AS (
      SELECT f.kind,f.at_time,
        CASE WHEN f.kind='withdraw' THEN abs(f.cash+f.card)
          ELSE (f.data->>'profit_expense')::bigint END AS amount,
        f.data->>'order_id' AS order_id,f.data->>'source' AS source,
        (f.data->>'months')::integer AS months,
        coalesce(CASE WHEN f.data->>'category_id' IS NULL
          THEN nullif(substring(f.data->>'note' from '^\[([^]]+)\]'),'') END,
          nullif(f.data->>'title',''),'Прочие расходы') AS category
      FROM private.rabota_payment_flows f
      WHERE f.status='active' AND f.kind IN ('expense','withdraw')
    )
    SELECT jsonb_build_object(
      'role','owner','user_id',actor,'as_of',statement_timestamp(),
      'clients',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'source',source,
        'created_at',created_at) ORDER BY created_at,id) FROM contacts),'[]'::jsonb),
      'orders',coalesce((SELECT jsonb_agg(jsonb_strip_nulls(to_jsonb(o)) ORDER BY o.created_at,o.id) FROM projected o),'[]'::jsonb),
      'manager',coalesce((SELECT jsonb_agg(c ORDER BY c.at_time,c.order_id) FROM costs c),'[]'::jsonb),
      'expenses',coalesce((SELECT jsonb_agg(e ORDER BY e.at_time,e.order_id) FROM expenses e),'[]'::jsonb)
    )
  );
END $$;

CREATE FUNCTION public.rabota_payment_income_v1() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_payment_income_v1();
REVOKE ALL ON FUNCTION private.rabota_payment_income_v1(),public.rabota_payment_income_v1()
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_payment_income_v1(),public.rabota_payment_income_v1()
  TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
