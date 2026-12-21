-- Individual guarantees are overlays on the existing commissions and cash ledger.
-- Installation alone does not enroll anyone. The owner-approved baseline is the
-- only source of the first month's terms. The next month's rules supply its guarantee.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';

DO $expected$
DECLARE f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('private.rabota_manager_totals(uuid)', '1af541e86bb4e81a14e367f23c2f6e73'),
    ('private.rabota_manager_snapshot(uuid)', '93ccd60b786f36e03e164f0fc61d0a1b'),
    ('private.rabota_manager_close_months()', '6fd1901b46e136b16f29d2afc9cd36e6'),
    ('private.rabota_manager_costs()', 'fa48aae71c769b35fc9d63297d165178'),
    ('private.rabota_payment_later_earnings(uuid,text,timestamptz)', '733a47ca9e68bb69a30509fa614c6a61'),
    ('private.rabota_payment_staff_v1(uuid)', '02b40671d37608c9b2f1104803e065e2')
  ) v(sig,digest) LOOP
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f.sig::regprocedure) IS DISTINCT FROM f.digest THEN
      RAISE EXCEPTION 'Review changed payroll function %',f.sig;
    END IF;
  END LOOP;
END $expected$;

CREATE TABLE private.rabota_manager_floor_terms(
  member_id uuid PRIMARY KEY REFERENCES private.rabota_payroll_baseline(member_id),
  approved_by uuid NOT NULL REFERENCES public.rabota_members(user_id),
  activated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ends_on date,
  CHECK (member_id<>approved_by)
);

-- A cancellation is a separate immutable command. It can only affect the
-- current/future part of an interval, even if the request is replayed later.
CREATE TABLE private.rabota_manager_vacation_events(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL REFERENCES private.rabota_manager_floor_terms(member_id),
  actor uuid NOT NULL REFERENCES public.rabota_members(user_id),
  at_time timestamptz NOT NULL DEFAULT statement_timestamp(),
  request_id uuid NOT NULL UNIQUE,
  start_day date,
  end_day date,
  paid boolean,
  cancels uuid UNIQUE REFERENCES private.rabota_manager_vacation_events(id),
  CHECK (actor<>member_id),
  CHECK ((cancels IS NULL AND start_day IS NOT NULL AND end_day IS NOT NULL AND paid IS NOT NULL
       AND isfinite(start_day) AND isfinite(end_day) AND start_day<=end_day)
     OR (cancels IS NOT NULL AND start_day IS NULL AND end_day IS NULL AND paid IS NULL))
);
CREATE INDEX rabota_vacation_member_idx ON private.rabota_manager_vacation_events(member_id,start_day);
ALTER TABLE private.rabota_manager_floor_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_manager_vacation_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_manager_floor_terms,private.rabota_manager_vacation_events
  FROM PUBLIC,anon,authenticated,service_role;

CREATE VIEW private.rabota_manager_vacations WITH (security_invoker=true) AS
 SELECT a.id,a.member_id,a.start_day,a.paid,
   least(a.end_day,(c.at_time AT TIME ZONE 'Europe/Moscow')::date-1) AS end_day
 FROM private.rabota_manager_vacation_events a
 LEFT JOIN private.rabota_manager_vacation_events c ON c.cancels=a.id AND c.member_id=a.member_id
 WHERE a.cancels IS NULL AND a.start_day<=least(a.end_day,(c.at_time AT TIME ZONE 'Europe/Moscow')::date-1);
REVOKE ALL ON private.rabota_manager_vacations FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.rabota_manager_floor_end() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  UPDATE private.rabota_manager_floor_terms SET ends_on=(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date
   WHERE member_id=OLD.user_id AND ends_on IS NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER rabota_manager_floor_end AFTER UPDATE OF role,archived_at ON public.rabota_members
 FOR EACH ROW WHEN (OLD.role='manager' AND (NEW.role<>'manager' OR NEW.archived_at IS NOT NULL))
 EXECUTE FUNCTION private.rabota_manager_floor_end();
REVOKE ALL ON FUNCTION private.rabota_manager_floor_end() FROM PUBLIC,anon,authenticated,service_role;

-- Keep pre-existing fixed agreements unchanged. Only the enrolled employee
-- regains the actual commission entries, including later corrections.
CREATE OR REPLACE VIEW private.rabota_manager_classified_postings WITH (security_invoker=true) AS
 SELECT p.*,b.id AS fixed_id
 FROM private.rabota_manager_postings p
 LEFT JOIN private.rabota_payroll_baseline b ON b.role='manager' AND b.member_id=p.member_id
   AND NOT EXISTS(SELECT FROM private.rabota_manager_floor_terms t WHERE t.member_id=b.member_id)
   AND (date_trunc('month',p.occurred_at AT TIME ZONE 'Europe/Moscow')::date=b.month
     OR (p.kind<>'order' AND EXISTS (
       SELECT FROM private.rabota_manager_events a WHERE a.order_id=p.order_id AND a.kind='order'
         AND a.member_id=p.member_id
         AND date_trunc('month',a.occurred_at AT TIME ZONE 'Europe/Moscow')::date=b.month
     )));

CREATE OR REPLACE VIEW private.rabota_manager_payable_postings WITH (security_invoker=true) AS
 SELECT order_id,kind,member_id,revision,order_number,gross,amount,occurred_at
 FROM private.rabota_manager_classified_postings WHERE fixed_id IS NULL
 UNION ALL
 SELECT NULL::uuid,'fixed',b.member_id,NULL::integer,NULL::integer,NULL::numeric,
   b.fixed::numeric/100,b.settled_on::timestamp AT TIME ZONE 'Europe/Moscow'
 FROM private.rabota_payroll_baseline b WHERE b.role='manager'
   AND NOT EXISTS(SELECT FROM private.rabota_manager_floor_terms t WHERE t.member_id=b.member_id);

-- The floor is rounded once per cumulative number of eligible calendar days.
-- A commission displaces only the uncovered part of the guarantee at precisely
-- the commission timestamp. A later payout check must see the same chronology.
-- Amounts in these internal projections use the existing payroll unit (rubles).
CREATE FUNCTION private.rabota_manager_floor_events(p_member uuid,p_until date)
RETURNS TABLE(month date,occurred_at timestamptz,monthly numeric,guarantee numeric,
  commissions numeric,unpaid_days integer,topup numeric,delta numeric)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  WITH terms AS MATERIALIZED (
    SELECT b.month AS first_month,b.fixed::numeric/100 AS first_amount,b.settled_on,
      least(p_until,t.ends_on) AS last_day
    FROM private.rabota_manager_floor_terms t JOIN private.rabota_payroll_baseline b USING(member_id)
    WHERE t.member_id=p_member AND b.role='manager' AND isfinite(p_until)
  ), periods AS MATERIALIZED (
    SELECT t.*,m.d::date AS period,(m.d+interval '1 month')::date AS next_period,
      CASE WHEN t.first_month=m.d::date THEN t.first_amount ELSE r.minimum END AS monthly
    FROM terms t
    CROSS JOIN LATERAL generate_series(t.first_month::timestamp,t.last_day::timestamp,interval '1 month') m(d)
    CROSS JOIN LATERAL private.rabota_manager_month_rule(p_member,m.d::date) r
  ), charges AS MATERIALIZED (
    SELECT p.occurred_at,sum(p.amount) AS amount
    FROM private.rabota_manager_payable_postings p CROSS JOIN terms t
    WHERE p.member_id=p_member AND p.occurred_at>=t.first_month::timestamp AT TIME ZONE 'Europe/Moscow'
      AND p.occurred_at<(t.last_day+1)::timestamp AT TIME ZONE 'Europe/Moscow'
    GROUP BY p.occurred_at
  ), days AS (
    SELECT d.dt::date AS day,p.period,p.monthly,
      CASE WHEN p.period=p.first_month THEN
        CASE WHEN d.dt::date>=p.settled_on THEN p.monthly ELSE 0 END
      ELSE round(p.monthly * count(*) FILTER(WHERE v.id IS NULL) OVER w / (p.next_period-p.period),2)
      END AS guarantee,
      (count(v.id) OVER w)::integer AS unpaid_days
    FROM periods p
    CROSS JOIN LATERAL generate_series(p.period::timestamp,least(p.next_period-1,p.last_day)::timestamp,interval '1 day') d(dt)
    LEFT JOIN private.rabota_manager_vacations v ON v.member_id=p_member AND NOT v.paid
      AND d.dt::date BETWEEN v.start_day AND v.end_day
    WINDOW w AS (PARTITION BY p.period ORDER BY d.dt)
  ), timeline AS (
    SELECT d.*,d.day::timestamp AT TIME ZONE 'Europe/Moscow' AS ts,0::numeric AS amount FROM days d
    UNION ALL SELECT d.*,c.occurred_at,c.amount FROM charges c JOIN days d
      ON d.day=(c.occurred_at AT TIME ZONE 'Europe/Moscow')::date
  ), running AS (
    SELECT t.*,sum(t.amount) OVER(PARTITION BY t.period ORDER BY t.ts) AS fees FROM timeline t
  ), payable AS (
    SELECT DISTINCT ON (r.ts) r.period,r.ts,r.monthly,r.guarantee,r.fees,r.unpaid_days,
      greatest(0,r.guarantee-r.fees) AS cover
    FROM running r ORDER BY r.ts,r.amount DESC
  )
  SELECT p.period,p.ts,p.monthly,p.guarantee,p.fees,p.unpaid_days,p.cover,
    p.cover-lag(p.cover,1,0) OVER(PARTITION BY p.period ORDER BY p.ts)
  FROM payable p
$$;
REVOKE ALL ON FUNCTION private.rabota_manager_floor_events(uuid,date) FROM PUBLIC,anon,authenticated,service_role;

CREATE VIEW private.rabota_manager_floor_timeline WITH (security_invoker=true) AS
  SELECT t.member_id,f.* FROM private.rabota_manager_floor_terms t
  CROSS JOIN LATERAL private.rabota_manager_floor_events(t.member_id,(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date) f;
CREATE VIEW private.rabota_manager_floor_months WITH (security_invoker=true) AS
  SELECT DISTINCT ON (member_id,month) * FROM private.rabota_manager_floor_timeline
  ORDER BY member_id,month,occurred_at DESC;

CREATE VIEW private.rabota_manager_accruals WITH (security_invoker=true) AS
 SELECT * FROM private.rabota_manager_payable_postings
 UNION ALL
 SELECT NULL::uuid,'minimum',member_id,NULL::integer,NULL::integer,NULL::numeric,delta,occurred_at
 FROM private.rabota_manager_floor_timeline WHERE delta<>0;
REVOKE ALL ON private.rabota_manager_floor_timeline,private.rabota_manager_floor_months,private.rabota_manager_accruals
  FROM PUBLIC,anon,authenticated,service_role;
-- One earned total is reused by the staff list, the reserve and the payout
-- guards. Do not mix the daily formula with the legacy month-close posting.
DO $adjust$
DECLARE ddl text;
BEGIN
  ddl:=pg_get_functiondef('private.rabota_manager_close_months()'::regprocedure);
  EXECUTE replace(ddl,$a$WHERE m.role='manager' AND m.active$a$,
    $b$WHERE m.role='manager' AND m.active
    AND NOT EXISTS(SELECT FROM private.rabota_manager_floor_terms t
      JOIN private.rabota_payroll_baseline b USING(member_id)
      WHERE t.member_id=m.user_id AND s.month::date>=b.month)$b$);

  ddl:=pg_get_functiondef('private.rabota_manager_totals(uuid)'::regprocedure);
  EXECUTE replace(ddl,'private.rabota_manager_payable_postings','private.rabota_manager_accruals');

  ddl:=pg_get_functiondef('private.rabota_payment_later_earnings(uuid,text,timestamptz)'::regprocedure);
  EXECUTE replace(ddl,'private.rabota_manager_payable_postings','private.rabota_manager_accruals');

  -- Source reports retain the exact commission on the original order.
  -- The only common cost is the signed change in the uncovered minimum.
  ddl:=pg_get_functiondef('private.rabota_manager_costs()'::regprocedure);
  EXECUTE replace(ddl,$a$WHERE b.role='manager' AND b.fixed>0$a$,
    $b$WHERE b.role='manager' AND b.fixed>0
        AND NOT EXISTS(SELECT FROM private.rabota_manager_floor_terms t WHERE t.member_id=b.member_id)
    UNION ALL
    SELECT NULL,NULL,'floor:'||p.member_id||':'||extract(epoch FROM p.occurred_at),p.delta,p.occurred_at
      FROM private.rabota_manager_floor_timeline p WHERE p.delta<>0$b$);

  -- Legacy client expects one nonnegative minimum line per month plus all
  -- commissions. Its sum must equal the detailed signed timeline exactly.
  ddl:=pg_get_functiondef('private.rabota_manager_snapshot(uuid)'::regprocedure);
  -- Salary access alone never reveals the identifier, invoice, service or
  -- order number. Use a statement-local key for hidden commission entries.
  ddl:=replace(ddl,$a$WHEN x.id LIKE 'fixed:%'$a$,
    $b$WHEN x.id LIKE 'hidden:%' THEN '{"hidden":true}'::jsonb WHEN x.id LIKE 'fixed:%'$b$);
  ddl:=replace(ddl,$a$SELECT coalesce(order_id::text||':'||kind,'fixed:'||opening.id) AS id,order_id,order_number,CASE WHEN kind='fixed' THEN 'minimum' WHEN amount<0 THEN 'refund' ELSE 'order' END AS kind,gross,amount,occurred_at,
        (SELECT o.service_type FROM public.rabota_orders o WHERE o.id=event.order_id) AS service_type$a$,
    $b$SELECT CASE WHEN kind='fixed' THEN 'fixed:'||opening.id
        WHEN visible THEN order_id::text||':'||kind
        ELSE 'hidden:'||row_number() OVER (ORDER BY occurred_at,order_id,kind) END AS id,
        CASE WHEN visible THEN order_id END AS order_id,CASE WHEN visible THEN order_number END AS order_number,
        CASE WHEN kind='fixed' THEN 'minimum' WHEN amount<0 THEN 'refund' ELSE 'order' END AS kind,
        CASE WHEN visible THEN gross END AS gross,amount,occurred_at,
        CASE WHEN visible THEN (SELECT o.service_type FROM public.rabota_orders o WHERE o.id=event.order_id) END AS service_type$b$);
  ddl:=replace(ddl,'FROM private.rabota_manager_payable_postings event WHERE member_id=v_member',
    $b$FROM private.rabota_manager_payable_postings event
      CROSS JOIN LATERAL (SELECT v_role='owner' OR private.rabota_order_allowed('orders.full',event.order_id) AS visible OFFSET 0) acl
      WHERE member_id=v_member
      UNION ALL SELECT 'guarantee:'||f.month,NULL::uuid,NULL::integer,'minimum',NULL::numeric,
        f.topup,f.occurred_at,NULL::text FROM private.rabota_manager_floor_months f
        WHERE f.member_id=v_member AND f.topup>0$b$);
  ddl:=replace(ddl,$a$'minimum',coalesce(b.fixed::numeric/100,c.minimum,mr.minimum),$a$,
    $b$'minimum',coalesce(f.guarantee,b.fixed::numeric/100,c.minimum,mr.minimum),
      'guarantee',f.guarantee,'full_minimum',f.monthly,'commissions',f.commissions,'unpaid_days',f.unpaid_days,
      'starts_on',CASE WHEN f.month=opening.month THEN opening.work_from END,
      'daily',f.month>opening.month,$b$);
  ddl:=replace(ddl,$a$'topup',CASE WHEN b.id IS NOT NULL THEN 0$a$,
    $b$'topup',CASE WHEN f.month IS NOT NULL THEN f.topup WHEN b.id IS NOT NULL THEN 0$b$);
  ddl:=replace(ddl,$a$'closed',c.month IS NOT NULL OR (b.id IS NOT NULL AND$a$,
    $b$'closed',c.month IS NOT NULL OR ((b.id IS NOT NULL OR f.month IS NOT NULL) AND$b$);
  ddl:=replace(ddl,'LEFT JOIN private.rabota_payroll_baseline b ON b.id=opening.id',
    $b$LEFT JOIN private.rabota_manager_floor_months f ON f.member_id=v_member AND f.month=s.month::date
      LEFT JOIN private.rabota_payroll_baseline b ON f.month IS NULL AND b.id=opening.id$b$);
  EXECUTE ddl;

  ddl:=pg_get_functiondef('private.rabota_payment_staff_v1(uuid)'::regprocedure);
  ddl:=replace(ddl,'private.rabota_manager_payable_postings','private.rabota_manager_accruals');
  ddl:=replace(ddl,$a$'month',m->'month','closed',m->'closed',$a$,
    $b$'month',m->'month','closed',m->'closed',
        'guarantee',((m->>'guarantee')::numeric*100)::bigint,'daily',m->'daily',
        'full_minimum',((m->>'full_minimum')::numeric*100)::bigint,'unpaid_days',m->'unpaid_days',
        'commissions',((m->>'commissions')::numeric*100)::bigint,'starts_on',m->'starts_on',$b$);
  EXECUTE ddl;
END $adjust$;

CREATE FUNCTION private.rabota_vacation_v1(p_member uuid,p_action text,p_request_id uuid,
  p_from date,p_to date,p_paid boolean,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  owner_id uuid:=auth.uid();
  today date:=(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date;
  prior private.rabota_manager_vacation_events%ROWTYPE;
  earliest date;
  before_due numeric;
BEGIN
  IF owner_id IS NULL OR private.rabota_access_actor() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Отпуск настраивает владелец' USING ERRCODE='42501';
  END IF;
  IF p_member IS NULL OR p_action IS NULL OR p_action NOT IN ('list','add','cancel')
    OR (p_action='list') IS DISTINCT FROM (p_request_id IS NULL)
    OR (p_action='cancel') IS DISTINCT FROM (p_id IS NOT NULL)
    OR (p_action='add' AND (p_from IS NULL OR p_to IS NULL OR p_paid IS NULL))
    OR (p_action<>'add' AND (p_from IS NOT NULL OR p_to IS NOT NULL OR p_paid IS NOT NULL)) THEN
    RAISE EXCEPTION 'Проверьте данные отпуска' USING ERRCODE='22023';
  END IF;
  IF p_action<>'list' THEN
    PERFORM private.rabota_payments_lock();
    PERFORM pg_advisory_xact_lock(74005205,1);
    PERFORM 1 FROM public.rabota_members WHERE user_id=p_member FOR UPDATE;
    IF private.rabota_access_actor() IS DISTINCT FROM 'owner' THEN
      RAISE EXCEPTION 'Доступ изменился' USING ERRCODE='42501';
    END IF;
  END IF;
  SELECT greatest(today,(b.month+interval '1 month')::date) INTO earliest
  FROM private.rabota_manager_floor_terms t
  JOIN private.rabota_payroll_baseline b USING(member_id)
  JOIN public.rabota_members m ON m.user_id=b.member_id
  WHERE b.role='manager' AND m.role='manager' AND m.archived_at IS NULL
    AND t.member_id=p_member AND t.ends_on IS NULL;
  IF NOT FOUND THEN
    IF p_action='list' THEN
      RETURN jsonb_build_object('enabled',false,'today',today,'earliest',NULL,'items','[]'::jsonb);
    END IF;
    RAISE EXCEPTION 'Сотруднику не настроен ежедневный минимум' USING ERRCODE='42501';
  END IF;
  IF p_action<>'list' THEN
    SELECT * INTO prior FROM private.rabota_manager_vacation_events WHERE request_id=p_request_id;
    IF FOUND THEN
      IF (prior.member_id,prior.actor,prior.start_day,prior.end_day,prior.paid,prior.cancels)
         IS DISTINCT FROM (p_member,owner_id,p_from,p_to,p_paid,p_id) THEN
        RAISE EXCEPTION 'Этот запрос уже выполнен с другими данными' USING ERRCODE='23505';
      END IF;
    ELSIF p_action='add' THEN
      IF NOT isfinite(p_from) OR NOT isfinite(p_to) OR p_from<earliest OR p_to<p_from THEN
        RAISE EXCEPTION 'Проверьте даты. Прошлые дни нельзя менять' USING ERRCODE='22023';
      END IF;
      IF EXISTS(SELECT FROM private.rabota_manager_vacations
                WHERE member_id=p_member AND start_day<=p_to AND end_day>=p_from) THEN
        RAISE EXCEPTION 'В эти даты уже есть отпуск' USING ERRCODE='23514';
      END IF;
      SELECT earned-paid INTO STRICT before_due FROM private.rabota_manager_totals(p_member);
      INSERT INTO private.rabota_manager_vacation_events(member_id,actor,request_id,start_day,end_day,paid)
        VALUES(p_member,owner_id,p_request_id,p_from,p_to,p_paid);
      IF NOT p_paid AND p_from=today AND (SELECT earned-paid FROM private.rabota_manager_totals(p_member))<least(before_due,0) THEN
        RAISE EXCEPTION 'За сегодня уже выданы деньги. Укажите отпуск с завтрашнего дня' USING ERRCODE='23514';
      END IF;
    ELSE
      IF NOT EXISTS(SELECT FROM private.rabota_manager_vacations
                    WHERE id=p_id AND member_id=p_member AND end_day>=today) THEN
        RAISE EXCEPTION 'Период уже закончился или изменился' USING ERRCODE='PT409';
      END IF;
      INSERT INTO private.rabota_manager_vacation_events(member_id,actor,request_id,cancels)
        VALUES(p_member,owner_id,p_request_id,p_id);
    END IF;
  END IF;
  RETURN jsonb_build_object('enabled',true,'today',today,'earliest',earliest,
    'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'from',start_day,'to',end_day,
      'paid',paid,'can_cancel',end_day>=today) ORDER BY start_day DESC)
      FROM private.rabota_manager_vacations WHERE member_id=p_member),'[]'::jsonb));
END $$;

CREATE FUNCTION public.rabota_vacation_v1(p_member uuid,p_action text DEFAULT 'list',
 p_request_id uuid DEFAULT NULL,p_from date DEFAULT NULL,p_to date DEFAULT NULL,
 p_paid boolean DEFAULT NULL,p_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_vacation_v1(p_member,p_action,p_request_id,p_from,p_to,p_paid,p_id);

REVOKE ALL ON FUNCTION private.rabota_vacation_v1(uuid,text,uuid,date,date,boolean,uuid),
 public.rabota_vacation_v1(uuid,text,uuid,date,date,boolean,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_vacation_v1(uuid,text,uuid,date,date,boolean,uuid),
 public.rabota_vacation_v1(uuid,text,uuid,date,date,boolean,uuid) TO authenticated;
COMMIT;
