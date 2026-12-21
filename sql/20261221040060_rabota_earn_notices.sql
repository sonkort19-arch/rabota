-- Reuse the CRM work inbox, subscription checks and departure scheduler.
-- No notification marks a payment received or initiates a cash movement.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';

DO $expected$
DECLARE f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('private.rabota_raul_departure_tick()', '3fb0e03d6291ede4289a990e9f0db520'),
    ('private.rabota_raul_inbox_v1()', 'ff6c2edc3ae735c40d53e6e74246d34c'),
    ('private.rabota_raul_work_allowed(uuid,jsonb,uuid,jsonb)', 'f217f5aa9fc88aa9d84e91042726f40f')
  ) v(sig,digest) LOOP
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f.sig::regprocedure) IS DISTINCT FROM f.digest THEN
      RAISE EXCEPTION 'Review changed inbox contract %',f.sig;
    END IF;
  END LOOP;
END $expected$;

-- The outbox carries no amount, arbitrary text, customer data or employee name.
-- Multiple partial issues on a request have distinct versions. A stale
-- "received?" prompt cannot be reused to open a subsequent payment.
DO $version$
DECLARE ddl text;
BEGIN
  ddl:=pg_get_functiondef('private.rabota_earn_notify(uuid,text,uuid)'::regprocedure);
  EXECUTE replace(ddl,$a$'business_day',(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date)$a$,
    $b$'business_day',(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date)
      ||CASE WHEN p_kind IN ('request','issued','dispute') THEN
        jsonb_build_object('version',(SELECT version FROM private.rabota_earn_requests WHERE id=p_ref))
      ELSE '{}'::jsonb END$b$);
END $version$;

CREATE FUNCTION private.rabota_earn_unpaid(o public.rabota_orders,p_day date)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=''
RETURN o.status='Выполнен' AND o.paid IS NOT TRUE
  AND (o.service_type='diagnostic' AND o.price=0 AND o.travel_amount=0) IS NOT TRUE
  AND coalesce((o.completed_at AT TIME ZONE 'Europe/Moscow')::date,o.appointment_date)=p_day;

-- This decision is checked under the recipient's current permissions both in
-- the live inbox and while claiming the existing protected Web Push queue.
CREATE FUNCTION private.rabota_earn_work_allowed(target uuid,rights jsonb,ref uuid,info jsonb)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT rights @> '{"settings.notifications":true}' AND EXISTS(
   SELECT FROM public.rabota_members m
    WHERE m.user_id=target AND m.active AND m.archived_at IS NULL AND m.blocked_at IS NULL
      AND CASE
        WHEN info->>'event' IN ('earn_unpaid','earn_backdated') THEN
          rights @> '{"orders.enabled":true,"orders.full":true}' AND EXISTS (
            SELECT FROM public.rabota_orders o WHERE o.id=ref
            AND CASE rights->>'orders.scope'
              WHEN 'all' THEN true WHEN 'own' THEN o.created_by=target
              WHEN 'assigned' THEN o.assigned_user_id=target ELSE false END
            AND CASE WHEN info->>'event'='earn_unpaid' THEN
              (m.role='owner' OR (m.role='master' AND o.assigned_user_id=target AND target=private.rabota_wallet_master()))
              AND private.rabota_earn_unpaid(o,(info->>'business_day')::date)
            ELSE m.role='owner' AND EXISTS (
              SELECT FROM private.rabota_order_money_events x WHERE x.order_id=o.id
                AND x.action='pay' AND x.facts->'backdated'='true'::jsonb)
            END)
        WHEN info->>'event'='earn_payday' THEN
          m.role='owner' AND private.rabota_earn_eligible(ref)
          AND EXISTS(SELECT FROM private.rabota_manager_totals(ref) WHERE earned>paid)
        ELSE EXISTS(
          SELECT FROM private.rabota_earn_requests r WHERE r.id=ref
            AND private.rabota_earn_eligible(r.member_id)
            AND CASE WHEN info->>'event' IN ('earn_request','earn_dispute','earn_confirmed') THEN m.role='owner'
              ELSE m.role='manager' AND r.member_id=target AND rights @> '{"salary.enabled":true}' END
            AND CASE info->>'event'
              WHEN 'earn_request' THEN r.status='requested' AND info->'version'=to_jsonb(r.version)
              WHEN 'earn_issued' THEN r.status='issued' AND info->'version'=to_jsonb(r.version)
              WHEN 'earn_dispute' THEN r.status='disputed' AND info->'version'=to_jsonb(r.version)
              WHEN 'earn_rejected' THEN r.status='rejected'
              WHEN 'earn_confirmed' THEN EXISTS (SELECT FROM private.rabota_earn_receipts a
                WHERE a.parent_id=r.id AND a.status='confirmed')
              WHEN 'earn_adjusted' THEN EXISTS (SELECT FROM private.rabota_earn_receipts a
                WHERE a.parent_id=r.id AND a.status='adjusted')
              ELSE false END)
      END)
$$;

-- Compose the authorized in-app detail from current records only. Scope
-- lookups to a single order or request and never expose the other ledger.
CREATE FUNCTION private.rabota_earn_notice_detail(item private.rabota_wallet_notices)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT CASE
   WHEN item.detail->>'event'='earn_backdated' THEN (
     SELECT jsonb_build_object('paid_at',p.at_time,'amount',(p.facts->>'total')::bigint,
       'recorded_by',coalesce(nullif(btrim(m.full_name),''),m.master_name,'Сотрудник'))
     FROM private.rabota_order_money_events p JOIN public.rabota_members m ON m.user_id=p.actor
     WHERE p.order_id=item.source_id AND p.action='pay' AND p.facts->'backdated'='true'::jsonb)
   WHEN item.detail->>'event'='earn_payday' THEN (
     SELECT jsonb_build_object('member_id',item.source_id,'amount',(100*greatest(earned-paid,0))::bigint)
     FROM private.rabota_manager_totals(item.source_id))
   WHEN item.detail->>'event' IN ('earn_request','earn_issued','earn_dispute','earn_confirmed','earn_adjusted','earn_rejected') THEN (
     SELECT jsonb_build_object('member_id',r.member_id) FROM private.rabota_earn_requests r WHERE r.id=item.source_id)
   ELSE '{}'::jsonb END
$$;

-- The scheduler is invoked every minute. A missing minute at 21:00 is
-- caught up later that same evening. The daily unique index wins races.
CREATE FUNCTION private.rabota_earn_reminders(local_time timestamp)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  day_key date:=local_time::date;
  month_key date:=date_trunc('month',local_time)::date;
BEGIN
  IF local_time::time<time '21:00' THEN RETURN; END IF;
  INSERT INTO private.rabota_wallet_notices(recipient,kind,source_id,detail)
    SELECT m.user_id,'work',o.id,meta.info FROM public.rabota_orders o
    JOIN public.rabota_members m ON m.role='owner' OR
      (m.role='master' AND m.user_id=o.assigned_user_id AND m.user_id=private.rabota_wallet_master())
    CROSS JOIN LATERAL (SELECT jsonb_build_object('event','earn_unpaid','business_day',day_key) AS info) meta
    WHERE NOT o.paid AND o.status='Выполнен' AND private.rabota_earn_unpaid(o,day_key)
      AND private.rabota_raul_work_allowed(m.user_id,private.rabota_rights_for(m.user_id),o.id,meta.info)
    ON CONFLICT DO NOTHING;
  INSERT INTO private.rabota_wallet_notices(recipient,kind,source_id,detail)
      SELECT m.user_id,'work',a.member_id,meta.info FROM private.rabota_earn_enrollment a
      CROSS JOIN public.rabota_members m
      CROSS JOIN LATERAL (SELECT jsonb_build_object('event','earn_payday','business_day',day_key) AS info) meta
      WHERE m.role='owner' AND
        (day_key+1=(month_key+interval '1 month')::date OR
          extract(day FROM day_key)=(SELECT first_day FROM private.rabota_manager_month_rule(a.member_id,month_key)))
        AND private.rabota_raul_work_allowed(
          m.user_id,private.rabota_rights_for(m.user_id),a.member_id,meta.info)
      ON CONFLICT DO NOTHING;
END $$;

REVOKE ALL ON FUNCTION private.rabota_earn_unpaid(public.rabota_orders,date),
  private.rabota_earn_work_allowed(uuid,jsonb,uuid,jsonb),
  private.rabota_earn_notice_detail(private.rabota_wallet_notices),
  private.rabota_earn_reminders(timestamp) FROM PUBLIC,anon,authenticated,service_role;

DO $apply$
DECLARE ddl text; body text;
BEGIN
  SELECT pg_get_functiondef(oid),prosrc INTO STRICT ddl,body FROM pg_proc
    WHERE oid='private.rabota_raul_work_allowed(uuid,jsonb,uuid,jsonb)'::regprocedure;
  EXECUTE replace(ddl,body,replace(body,$a$SELECT flags @>$a$,
    $b$SELECT CASE WHEN left(info->>'event',5)='earn_' THEN
    private.rabota_earn_work_allowed(recipient,flags,oid,info)
  ELSE flags @>$b$)||' END');

  ddl:=pg_get_functiondef('private.rabota_raul_inbox_v1()'::regprocedure);
  ddl:=replace(ddl,'jsonb_agg(to_jsonb(row_data)',
    $b$jsonb_agg((to_jsonb(row_data)-'financial_info')||coalesce(row_data.financial_info,'{}'::jsonb)$b$);
  ddl:=replace(ddl,'SELECT n.id,n.created_at,',
    'SELECT n.id,n.created_at,private.rabota_earn_notice_detail(n) AS financial_info,');
  EXECUTE replace(ddl,$a$ON n.kind='work' AND o.id=n.source_id$a$,
    $b$ON n.kind='work' AND o.id=n.source_id
        AND (left(n.detail->>'event',5)<>'earn_' OR n.detail->>'event' IN ('earn_unpaid','earn_backdated'))$b$);

  ddl:=pg_get_functiondef('private.rabota_raul_departure_tick()'::regprocedure);
  EXECUTE replace(ddl,'ON CONFLICT DO NOTHING;',
    'ON CONFLICT DO NOTHING;
  PERFORM private.rabota_earn_reminders(local_time);');
END $apply$;
COMMIT;
