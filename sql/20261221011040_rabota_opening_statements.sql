-- Extend only the authenticated statement and full refund contracts.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';

DO $adjust$
DECLARE ddl text;
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='private.rabota_payment_staff_v1(uuid)'::regprocedure)
      IS DISTINCT FROM 'f1ed7c4d0356b6c88e92bb82bef378c9' OR
     (SELECT md5(prosrc) FROM pg_proc WHERE oid='private.rabota_order_refund_facts(public.rabota_orders,jsonb,jsonb)'::regprocedure)
      IS DISTINCT FROM '5ebb905fa114ec7b99bc1431d748aa53' THEN
    RAISE EXCEPTION 'Review changed statement or refund contract';
  END IF;
  ddl:=pg_get_functiondef('private.rabota_payment_staff_v1(uuid)'::regprocedure);
  ddl:=replace(ddl,$a$'month',m->'month','closed',m->'closed',$a$,
    $b$'month',m->'month','closed',m->'closed',
        'fixed',((m->>'fixed')::numeric*100)::bigint,'work_from',m->'work_from',$b$);
  ddl:=replace(ddl,'FROM private.rabota_manager_postings p WHERE p.member_id=subject',
    'FROM private.rabota_manager_payable_postings p WHERE p.member_id=subject');
  ddl:=replace(ddl,$a$SELECT NULL,p.ts,'payout',$a$,
    $b$SELECT NULL,b.settled_on::timestamp AT TIME ZONE 'Europe/Moscow','opening',
      pay.amount,NULL,NULL
    FROM private.rabota_payroll_baseline b
    CROSS JOIN LATERAL (SELECT CASE WHEN b.role='manager' THEN b.settled
      ELSE private.rabota_opening_paid(subject) END AS amount) pay
    WHERE b.member_id=subject AND pay.amount>0
      AND (is_owner OR (b.role='manager' AND member_role='manager' AND subject=viewer))
    UNION ALL
    SELECT NULL,p.ts,'payout',$b$);
  ddl:=replace(ddl,$a$'kind',e.kind,'amount',e.amount,$a$,
    $b$'kind',e.kind,'amount',e.amount,
    'work_from',CASE WHEN e.kind='fixed' THEN (SELECT work_from FROM private.rabota_payroll_baseline
      WHERE member_id=subject AND role='manager') END,$b$);
  EXECUTE ddl;

  -- A covered payment to the company must not consume unrelated unpaid
  -- earnings. Only a genuinely outstanding difference can be reversed there.
  ddl:=pg_get_functiondef('private.rabota_order_refund_facts(public.rabota_orders,jsonb,jsonb)'::regprocedure);
  ddl:=replace(ddl,'IF balances.paid>=balances.earned THEN',
    $b$reallocated:=least(reversal,reallocated+coalesce(private.rabota_opening_claim(o.assigned_user_id,o.id),0));
    IF reallocated>=reversal OR balances.paid>=balances.earned THEN$b$);
  ddl:=replace(ddl,$a$IF p_data->>'manager'='cancel' AND expense>0 THEN$a$,
    $b$IF p_data->>'manager'='cancel' AND expense>0 AND NOT EXISTS (
    SELECT FROM private.rabota_manager_classified_postings p
    WHERE p.order_id=o.id AND p.member_id=o.created_by AND p.fixed_id IS NOT NULL
  ) THEN$b$);
  ddl:=replace(ddl,'IF balances.earned>balances.paid THEN',
    $b$after_fee:=after_fee+coalesce((SELECT b.settled FROM private.rabota_payroll_baseline b
      WHERE b.member_id=o.created_by AND b.role='manager'
        AND b.settled_on>=(fee_first AT TIME ZONE 'Europe/Moscow')::date),0);
    IF balances.earned>balances.paid THEN$b$);
  EXECUTE ddl;
END $adjust$;
COMMIT;
