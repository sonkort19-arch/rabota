-- Only the CRM outbox. An inbox read or delivery never acknowledges any money.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';

-- Capture the existing coordinator once. Adding another manager/rule must not
-- subscribe them to this master's orders. Fail closed on ambiguous deployment.
CREATE TABLE private.rabota_raul_coordinator (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  member_id uuid NOT NULL REFERENCES public.rabota_members(user_id)
);
ALTER TABLE private.rabota_raul_coordinator ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_raul_coordinator FROM PUBLIC,anon,authenticated,service_role;
DO $bind$
DECLARE who uuid;
BEGIN
  SELECT m.user_id INTO STRICT who FROM public.rabota_members m
    WHERE m.role='manager' AND m.active AND m.archived_at IS NULL AND m.blocked_at IS NULL
      AND EXISTS (SELECT FROM private.rabota_manager_rules r WHERE r.member_id=m.user_id)
    FOR SHARE OF m;
  INSERT INTO private.rabota_raul_coordinator(member_id) VALUES(who);
END $bind$;

ALTER TABLE private.rabota_wallet_notices ADD COLUMN read_at timestamptz;
CREATE INDEX rabota_work_unread ON private.rabota_wallet_notices(recipient,created_at DESC)
  WHERE read_at IS NULL AND kind IN ('work','expense','void','transfer');
CREATE UNIQUE INDEX rabota_work_departure ON private.rabota_wallet_notices(recipient,source_id,(detail->>'slot'))
  WHERE kind='work' AND detail->>'event'='departure';

-- This predicate runs at creation, display, acknowledgement, and delivery.
-- A coordinator may see a change inside CRM for an accessible order. The
-- phone channel separately requires settings.notifications and a subscription.
CREATE FUNCTION private.rabota_raul_work_allowed(
  recipient uuid, flags jsonb, oid uuid, info jsonb
) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT flags @> '{"orders.full":true,"orders.enabled":true}' AND EXISTS(
   SELECT FROM public.rabota_orders o JOIN public.rabota_members m ON m.user_id=recipient
    WHERE o.id=oid AND o.assigned_user_id=private.rabota_wallet_master()
      AND m.active AND m.archived_at IS NULL AND m.blocked_at IS NULL
      AND CASE flags->>'orders.scope'
        WHEN 'all' THEN true WHEN 'own' THEN o.created_by=recipient
        WHEN 'assigned' THEN o.assigned_user_id=recipient ELSE false END
      AND CASE WHEN m.role='master' AND recipient=o.assigned_user_id THEN
        flags->'settings.notifications'='true'::jsonb AND CASE info->>'event'
          WHEN 'correction' THEN flags @> '{"wallet.enabled":true,"wallet.reconcile":true}'
          WHEN 'departure' THEN o.status='Записан' AND
            o.appointment_date+o.appointment_time=(info->>'slot')::timestamp AND
            (o.appointment_date+o.appointment_time) AT TIME ZONE 'Europe/Moscow' > statement_timestamp()
          ELSE info->>'event' IN ('change','move','cancel') END
      ELSE info->>'event' IN ('move','cancel') AND (m.role='owner' OR
        (m.role='manager' AND m.user_id=(SELECT member_id FROM private.rabota_raul_coordinator WHERE singleton))) END
 )
$$;

CREATE FUNCTION private.rabota_raul_order_notice()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  master_id uuid:=private.rabota_wallet_master();
  event_kind text;
  oid uuid;
  reason text;
  info jsonb;
BEGIN
  IF TG_TABLE_SCHEMA='private' THEN
    -- Corrections have their own immutable source, never infer a decision
    -- from an order UPDATE. Self-corrections already notify the owner.
    IF NOT NEW.wallet OR NEW.action<>'correct' OR NEW.actor=master_id THEN RETURN NEW; END IF;
    event_kind:='correction';
    oid:=NEW.order_id;
  ELSE
    IF NEW.assigned_user_id IS DISTINCT FROM master_id OR OLD.assigned_user_id IS DISTINCT FROM master_id
       OR OLD.paid OR OLD.status='Отменён' THEN RETURN NEW; END IF;
    oid:=NEW.id;
    IF NEW.status='Отменён' THEN
      event_kind:='cancel';
      IF auth.uid()=master_id THEN
        reason:=left(nullif(trim(current_setting('rabota.raul_cancel_reason',true)),''),500);
      END IF;
    ELSIF NEW.paid OR (NEW.status='Выполнен' AND OLD.status<>'Выполнен') THEN RETURN NEW;
    ELSIF (NEW.appointment_date,NEW.appointment_time) IS DISTINCT FROM (OLD.appointment_date,OLD.appointment_time) THEN
      event_kind:='move';
    ELSIF (NEW.name,NEW.phone,NEW.address,NEW.details,NEW.radiator_type,NEW.radiators,NEW.floor_loops,
       NEW.service_type,NEW.price,NEW.travel_amount,NEW.status) IS DISTINCT FROM
      (OLD.name,OLD.phone,OLD.address,OLD.details,OLD.radiator_type,OLD.radiators,OLD.floor_loops,
       OLD.service_type,OLD.price,OLD.travel_amount,OLD.status) THEN event_kind:='change';
    ELSE RETURN NEW; END IF;
  END IF;
  info:=jsonb_strip_nulls(jsonb_build_object('event',event_kind,'reason',reason));
  IF event_kind IN ('change','cancel','move') THEN
    info:=info||jsonb_build_object('date',NEW.appointment_date,'time',NEW.appointment_time);
  END IF;
  INSERT INTO private.rabota_wallet_notices(recipient,kind,source_id,detail)
  SELECT m.user_id,'work',oid,info FROM public.rabota_members m
    WHERE (m.user_id=master_id OR (event_kind IN ('move','cancel') AND
      (m.role='owner' OR m.user_id=(SELECT member_id FROM private.rabota_raul_coordinator WHERE singleton))))
     AND m.user_id IS DISTINCT FROM auth.uid()
     AND private.rabota_raul_work_allowed(m.user_id,private.rabota_rights_for(m.user_id),oid,info);
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_raul_order_notice AFTER UPDATE ON public.rabota_orders
  FOR EACH ROW EXECUTE FUNCTION private.rabota_raul_order_notice();
CREATE TRIGGER rabota_raul_correction_notice AFTER INSERT ON private.rabota_order_money_events
  FOR EACH ROW WHEN(NEW.wallet AND NEW.action='correct') EXECUTE FUNCTION private.rabota_raul_order_notice();

-- The existing minute job creates one reminder per visit slot. No new
-- scheduler or external call is activated by applying this file on a replica.
CREATE FUNCTION private.rabota_raul_departure_tick()
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  master_id uuid:=private.rabota_wallet_master();
  local_time timestamp:=statement_timestamp() AT TIME ZONE 'Europe/Moscow';
  flags jsonb:=private.rabota_rights_for(master_id);
BEGIN
  INSERT INTO private.rabota_wallet_notices(recipient,kind,source_id,detail)
  SELECT master_id,'work',o.id,meta.info FROM public.rabota_orders o
    CROSS JOIN LATERAL (SELECT jsonb_build_object('event','departure',
      'slot',o.appointment_date+o.appointment_time) AS info) meta
    WHERE o.assigned_user_id=master_id AND o.status='Записан'
      AND o.appointment_date BETWEEN local_time::date AND (local_time+interval '1 hour')::date
      AND o.appointment_date+o.appointment_time>local_time
      AND o.appointment_date+o.appointment_time<=local_time+interval '1 hour'
      AND private.rabota_raul_work_allowed(master_id,flags,o.id,meta.info)
    ON CONFLICT DO NOTHING;
END $$;

-- Existing financial notices stay in the wallet. Only the holder may also
-- read their status in the bell. No amounts, other participants or payroll.
CREATE FUNCTION private.rabota_raul_inbox_allowed(
  n private.rabota_wallet_notices, flags jsonb
) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT CASE WHEN n.kind='work' THEN
    private.rabota_raul_work_allowed(n.recipient,flags,n.source_id,n.detail)
  ELSE n.recipient=private.rabota_wallet_master()
    AND flags @> '{"settings.notifications":true,"wallet.enabled":true}' AND CASE
      WHEN n.kind='transfer' AND n.detail->>'status'='pending' THEN
        flags->'wallet.confirm_reverse'='true'::jsonb AND EXISTS(
          SELECT FROM private.rabota_wallet_transfers t
            WHERE t.id=n.source_id AND t.status='pending' AND t.direction='to_master' AND t.sender_id<>n.recipient)
      WHEN n.kind='transfer' THEN
        flags @> '{"wallet.transfers":true,"wallet.send":true}' AND EXISTS(
          SELECT FROM private.rabota_wallet_transfers t WHERE t.id=n.source_id AND t.sender_id=n.recipient)
      WHEN n.kind IN ('expense','void') THEN
        n.detail->>'status'<>'pending' AND flags->'wallet.expenses'='true'::jsonb
      ELSE false END END
$$;

CREATE FUNCTION private.rabota_raul_inbox_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid:=auth.uid();
  flags jsonb:=private.rabota_my_rights();
BEGIN
  IF actor IS NULL OR private.rabota_access_actor() IS NULL THEN
    RAISE EXCEPTION 'Нет доступа к уведомлениям' USING ERRCODE='42501';
  END IF;
  RETURN jsonb_build_object('user_id',actor,'notices',(SELECT coalesce(jsonb_agg(to_jsonb(row_data)
    ORDER BY row_data.created_at DESC,row_data.id),'[]') FROM (
      SELECT n.id,n.created_at,
        CASE WHEN n.kind='work' THEN n.detail->>'event' ELSE n.kind END AS event,
        CASE WHEN n.kind<>'work' THEN n.detail->>'status' END AS status,
        o.id AS order_id,o.order_number,
        CASE WHEN n.detail?'date' THEN (n.detail->>'date')::date ELSE o.appointment_date END AS visit_date,
        CASE WHEN n.detail?'time' THEN (n.detail->>'time')::time ELSE o.appointment_time END AS visit_time,
        CASE WHEN n.kind='work' AND n.detail->>'event'='cancel' THEN n.detail->>'reason' END AS reason
      FROM private.rabota_wallet_notices n LEFT JOIN public.rabota_orders o ON n.kind='work' AND o.id=n.source_id
      WHERE n.recipient=actor AND n.read_at IS NULL AND n.kind IN ('work','expense','void','transfer')
        AND private.rabota_raul_inbox_allowed(n,flags)
      ORDER BY n.created_at DESC,n.id LIMIT 100
    ) row_data));
END $$;
CREATE FUNCTION public.rabota_raul_inbox_v1()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_raul_inbox_v1();

CREATE FUNCTION private.rabota_raul_inbox_read_v1(p_read uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid:=auth.uid();
  flags jsonb:=private.rabota_my_rights();
BEGIN
  IF actor IS NULL OR private.rabota_access_actor() IS NULL THEN
    RAISE EXCEPTION 'Нет доступа к уведомлениям' USING ERRCODE='42501';
  END IF;
  UPDATE private.rabota_wallet_notices n SET read_at=statement_timestamp()
   WHERE n.recipient=actor AND n.id=p_read AND n.read_at IS NULL
     AND private.rabota_raul_inbox_allowed(n,flags);
  RETURN private.rabota_raul_inbox_v1();
END $$;
CREATE FUNCTION public.rabota_raul_inbox_read_v1(p_read uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_raul_inbox_read_v1(p_read);

REVOKE ALL ON FUNCTION private.rabota_raul_work_allowed(uuid,jsonb,uuid,jsonb),
  private.rabota_raul_order_notice(),private.rabota_raul_departure_tick(),
  private.rabota_raul_inbox_allowed(private.rabota_wallet_notices,jsonb),
  private.rabota_raul_inbox_v1(),public.rabota_raul_inbox_v1(),
  private.rabota_raul_inbox_read_v1(uuid),public.rabota_raul_inbox_read_v1(uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_raul_inbox_v1(),public.rabota_raul_inbox_v1(),
  private.rabota_raul_inbox_read_v1(uuid),public.rabota_raul_inbox_read_v1(uuid)
  TO authenticated;

-- Reuse the current subscription selection, claim lock, webhook protection
-- and result recording. Abort on source drift rather than replacing an
-- unrecognized policy or the complete wallet with a historical definition.
CREATE FUNCTION pg_temp.rabota_notice_patch(sig regprocedure,needle text,code text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE ddl text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO STRICT ddl FROM pg_proc p
    WHERE p.oid=sig AND p.proowner=current_user::regrole AND p.proname LIKE 'rabota\_%'
      AND p.pronamespace='private'::regnamespace;
  IF cardinality(string_to_array(ddl,needle))<>2 THEN
    RAISE EXCEPTION 'Unexpected CRM notification definition for %',sig;
  END IF;
  EXECUTE replace(ddl,needle,code);
END $$;
SELECT pg_temp.rabota_notice_patch('private.rabota_wallet_v1(boolean)',
  $old$WHERE n.recipient=actor AND (owner_role OR$old$,
  $new$WHERE n.recipient=actor AND n.kind<>'work' AND (owner_role OR$new$);
SELECT pg_temp.rabota_notice_patch('private.rabota_wallet_push_jobs_v1(integer,uuid)',
  $old$IF allowed THEN$old$,
  $new$IF job.kind='work' THEN
      allowed:=job.read_at IS NULL AND flags->'settings.notifications'='true'::jsonb AND
        private.rabota_raul_work_allowed(job.recipient,flags,job.source_id,job.detail);
    END IF;
    IF allowed THEN$new$);
SELECT pg_temp.rabota_notice_patch('private.rabota_wallet_push_jobs_v1(integer,uuid)',
  $old$'recipient',job.recipient,'subscriptions',subscriptions$old$,
  $new$'recipient',job.recipient,'subscriptions',subscriptions,
        'work',CASE WHEN job.kind='work' THEN job.detail->>'event' END$new$);
DO $tick$
BEGIN
  IF to_regprocedure('private.rabota_wallet_push_tick()') IS NOT NULL THEN
    PERFORM pg_temp.rabota_notice_patch('private.rabota_wallet_push_tick()',
      $old$FOR task IN SELECT id FROM private.rabota_wallet_notices$old$,
      $new$PERFORM private.rabota_raul_departure_tick();
  FOR task IN SELECT id FROM private.rabota_wallet_notices$new$);
  END IF;
END $tick$;
NOTIFY pgrst,'reload schema';
COMMIT;
