-- Shared prospects. Private tables have no client policies or direct grants.
-- Caller identity is always derived from the current CRM session. Only the
-- existing order form writes public.rabota_orders, under the caller's RLS.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = '';

DO $$
BEGIN
  PERFORM o.id,o.phone,o.status,o.order_number,o.created_by,o.service_revision,
    o.assigned_user_id,o.client_source FROM public.rabota_orders o LIMIT 0;
  PERFORM user_id,hidden_modules FROM public.rabota_module_visibility LIMIT 0;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.rabota_orders'::regclass)
    OR to_regprocedure('private.rabota_prospect_access(uuid)') IS NULL
    OR to_regprocedure('private.rabota_my_role()') IS NULL THEN
    RAISE EXCEPTION 'Проверьте правила доступа к заказам и потенциальным клиентам';
  END IF;
END;
$$;

-- Match app-services.normalizePhone, including numbers outside Russia.
CREATE FUNCTION private.rabota_prospect_phone(p_phone text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path=''
AS $$
  SELECT CASE
    WHEN length(n)=10 THEN '7'||n
    WHEN length(n)=11 AND left(n,1)='8' THEN '7'||substr(n,2)
    WHEN length(n) BETWEEN 11 AND 15 THEN n
  END FROM (SELECT regexp_replace(p_phone,'[^0-9]','','g') AS n) digits;
$$;

-- The due tab groups our calls by day. Incoming calls without a time
-- stay in upcoming until midnight at the end of the promised day.
CREATE FUNCTION private.rabota_prospect_due(p_mode text,p_date date,p_time time)
RETURNS timestamptz LANGUAGE sql IMMUTABLE SET search_path=''
RETURN (CASE WHEN p_mode='call' THEN p_date::timestamp
             WHEN p_mode='client' AND p_time IS NULL THEN (p_date+1)::timestamp
             ELSE p_date+coalesce(p_time,time '00:00') END) AT TIME ZONE 'Europe/Moscow';

CREATE FUNCTION private.rabota_prospect_overdue(p_date date,p_time time)
RETURNS timestamptz LANGUAGE sql IMMUTABLE SET search_path=''
RETURN coalesce(p_date+p_time,(p_date+1)::timestamp) AT TIME ZONE 'Europe/Moscow';

CREATE TABLE private.rabota_prospects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL DEFAULT '' CHECK (length(name)<=160),
  phone text NOT NULL CHECK (phone ~ '^[0-9]{11,15}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_contact timestamptz,
  archived_at timestamptz,
  version int NOT NULL DEFAULT 1 CHECK (version>0),
  locked_by uuid,
  locked_until timestamptz,
  lock_id uuid,
  channel text CHECK (channel IN ('call','whatsapp')),
  CHECK (num_nonnulls(locked_by,locked_until,lock_id,channel) IN (0,4))
);
CREATE UNIQUE INDEX rabota_prospects_phone ON private.rabota_prospects(phone) WHERE archived_at IS NULL;
CREATE INDEX rabota_prospects_updated ON private.rabota_prospects(updated_at DESC,id) WHERE archived_at IS NULL;

CREATE TABLE private.rabota_prospect_inquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prospect_id uuid NOT NULL REFERENCES private.rabota_prospects(id),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  is_current boolean NOT NULL DEFAULT true,
  is_repeat boolean NOT NULL DEFAULT false,
  source text NOT NULL CHECK (source IN (
    'avito','instagram','2gis','yandex','google','vk','telegram','website',
    'recommendation','walk_in','regular','other','unknown')),
  comment text NOT NULL DEFAULT '' CHECK (length(comment)<=2000),
  mode text NOT NULL CHECK (mode IN ('call','client','whatsapp')),
  next_date date NOT NULL CHECK (isfinite(next_date)),
  next_time time CHECK (next_time<time '24:00'),
  attempts int NOT NULL DEFAULT 0 CHECK (attempts>=0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','booked','declined','unreachable','cancelled')),
  reason text CHECK (reason IN ('expensive','competitor','solved','unneeded','timing','unspecified','other')),
  closed_at timestamptz,
  schedule_version int NOT NULL DEFAULT 1 CHECK (schedule_version>0),
  CHECK ((status='declined')=(reason IS NOT NULL)),
  CHECK ((status IN ('declined','unreachable','booked'))=(closed_at IS NOT NULL)),
  CHECK (status<>'unreachable' OR attempts>=3),
  UNIQUE (id,prospect_id)
);
CREATE UNIQUE INDEX rabota_prospect_current ON private.rabota_prospect_inquiries(prospect_id) WHERE is_current;
CREATE INDEX rabota_prospect_due_idx ON private.rabota_prospect_inquiries
  (private.rabota_prospect_due(mode,next_date,next_time)) WHERE is_current AND status='active';
CREATE INDEX rabota_prospect_responsible ON private.rabota_prospect_inquiries(created_by,created_at);
CREATE INDEX rabota_prospect_cancelled ON private.rabota_prospect_inquiries(updated_at) WHERE is_current AND status='cancelled';

CREATE TABLE private.rabota_prospect_orders (
  order_id uuid PRIMARY KEY REFERENCES public.rabota_orders(id),
  inquiry_id uuid NOT NULL REFERENCES private.rabota_prospect_inquiries(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by uuid NOT NULL,
  cancelled_at timestamptz,
  cancelled_by uuid,
  payload_hash bytea NOT NULL
);
CREATE INDEX rabota_prospect_order_inquiry ON private.rabota_prospect_orders(inquiry_id);

CREATE TABLE private.rabota_prospect_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  prospect_id uuid NOT NULL,
  inquiry_id uuid NOT NULL,
  FOREIGN KEY (inquiry_id,prospect_id) REFERENCES private.rabota_prospect_inquiries(id,prospect_id),
  actor_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  action text NOT NULL CHECK (action IN ('create','edit','repeat','reschedule','incoming','whatsapp',
    'missed','unreachable','decline','archive','booked','cancelled','resume','reinstated')),
  order_id uuid REFERENCES private.rabota_prospect_orders(order_id),
  source text NOT NULL,
  reason text,
  comment text CHECK (length(comment)<=2000),
  previous_date date,
  previous_time time,
  next_date date,
  next_time time,
  previous_source text,
  previous_name text,
  previous_phone text,
  call_attempt boolean NOT NULL DEFAULT false
);
CREATE INDEX rabota_prospect_history ON private.rabota_prospect_events(prospect_id,id DESC);
CREATE INDEX rabota_prospect_history_inquiry ON private.rabota_prospect_events(inquiry_id);
CREATE INDEX rabota_prospect_history_order ON private.rabota_prospect_events(order_id) WHERE order_id IS NOT NULL;

-- Only the digest is needed to distinguish a retry from a reused request ID.
CREATE TABLE private.rabota_prospect_requests (
  request_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  payload_hash bytea NOT NULL,
  prospect_id uuid NOT NULL REFERENCES private.rabota_prospects(id)
);
CREATE INDEX rabota_prospect_requests_prospect ON private.rabota_prospect_requests(prospect_id);
ALTER TABLE private.rabota_prospects ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_prospect_inquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_prospect_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_prospect_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_prospect_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_prospects,private.rabota_prospect_inquiries,private.rabota_prospect_events,
  private.rabota_prospect_orders,private.rabota_prospect_requests FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.rabota_prospect_events_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.rabota_require_prospects()
RETURNS text LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=''
AS $$
DECLARE
  actor_role text := private.rabota_my_role();
BEGIN
  IF auth.uid() IS NULL OR coalesce(actor_role,'') NOT IN ('owner','manager','master')
     OR private.rabota_prospect_access(auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'Нет доступа к потенциальным клиентам' USING ERRCODE='42501';
  END IF;
  RETURN actor_role;
END;
$$;

CREATE FUNCTION private.rabota_prospect_staff_name(p_full text,p_master text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=''
RETURN coalesce(nullif(btrim(p_full),''),nullif(btrim(p_master),''),'Сотрудник');

CREATE VIEW private.rabota_prospect_cards WITH (security_invoker=true) AS
SELECT p.id,p.name,p.phone,p.version,p.updated_at,p.last_contact,
  i.id AS inquiry_id,i.created_at,i.created_by,i.source,i.comment,i.mode,i.next_date,
  left(i.next_time::text,5) AS next_time,i.attempts,i.status,i.reason,
  private.rabota_prospect_staff_name(m.full_name,m.master_name) AS employee_name,
  CASE WHEN p.locked_until>statement_timestamp() THEN p.locked_by END AS locked_by,
  CASE WHEN p.locked_until>statement_timestamp() THEN p.locked_until END AS locked_until,
  CASE WHEN p.locked_until>statement_timestamp()
       THEN private.rabota_prospect_staff_name(l.full_name,l.master_name) END AS locked_name,
  i.status='active' AND private.rabota_prospect_due(i.mode,i.next_date,i.next_time)<=statement_timestamp() AS due,
  i.status='active' AND private.rabota_prospect_overdue(i.next_date,i.next_time)<statement_timestamp() AS overdue
FROM private.rabota_prospects p
JOIN private.rabota_prospect_inquiries i ON i.prospect_id=p.id AND i.is_current
LEFT JOIN public.rabota_members m ON m.user_id=i.created_by
LEFT JOIN public.rabota_members l ON l.user_id=p.locked_by
WHERE p.archived_at IS NULL;
REVOKE ALL ON private.rabota_prospect_cards FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.rabota_prospect_read(p_query jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor_role text := private.rabota_require_prospects();
  op text := p_query->>'action';
  tab text := coalesce(p_query->>'tab','due');
  search_text text := btrim(coalesce(p_query->>'search',''));
  digits text := regexp_replace(search_text,'[^0-9]','','g');
  employee uuid;
  page_limit int;
  page_start int;
  total bigint;
  item jsonb;
  items jsonb;
  can_orders boolean;
BEGIN
  IF op IN ('count','list') THEN
    -- This query is indexable and never joins contacts or loads history.
    SELECT count(*) INTO total FROM private.rabota_prospect_inquiries i
    WHERE i.is_current AND i.status='active'
      AND private.rabota_prospect_due(i.mode,i.next_date,i.next_time)<=statement_timestamp();
    IF op='count' THEN RETURN jsonb_build_object('count',total); END IF;

    IF tab NOT IN ('due','upcoming','all') THEN
      RAISE EXCEPTION 'Неизвестный список' USING ERRCODE='22023';
    END IF;
    employee := nullif(p_query->>'employee','')::uuid;
    page_limit := greatest(1,least(500,coalesce((p_query->>'limit')::int,100)));
    page_start := greatest(0,coalesce((p_query->>'offset')::int,0));
    SELECT coalesce(jsonb_agg(to_jsonb(c)),'[]') INTO items
    FROM (
      SELECT * FROM private.rabota_prospect_cards v
      WHERE (tab='all' OR (tab='due' AND v.due) OR (tab='upcoming' AND v.status='active' AND NOT v.due))
        AND (employee IS NULL OR v.created_by=employee)
        AND (search_text='' OR strpos(lower(v.name),lower(search_text))>0
          OR (digits<>'' AND (strpos(v.phone,digits)>0 OR v.phone=private.rabota_prospect_phone(digits))))
      ORDER BY CASE WHEN tab='all' THEN v.updated_at END DESC,
        v.overdue DESC,v.next_date,v.next_time NULLS LAST,v.id
      LIMIT page_limit+1 OFFSET page_start
    ) c;
    RETURN jsonb_build_object('count',total,'items',items-page_limit,
      'more',jsonb_array_length(items)>page_limit,
      'pending',(SELECT to_jsonb(c) FROM private.rabota_prospect_cards c
                 WHERE c.status='cancelled' ORDER BY c.updated_at,c.id LIMIT 1),
      'staff',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.user_id,
        'name',private.rabota_prospect_staff_name(m.full_name,m.master_name))
        ORDER BY m.full_name,m.user_id),'[]') FROM public.rabota_members m
        WHERE private.rabota_prospect_access(m.user_id)));
  END IF;

  can_orders := actor_role='owner' OR NOT EXISTS (
    SELECT FROM public.rabota_module_visibility v
    WHERE v.user_id=auth.uid() AND 'orders'=ANY(v.hidden_modules));
  IF op='lookup' THEN
    IF p_query->>'order_id' IS NOT NULL THEN
      SELECT to_jsonb(c) INTO item FROM private.rabota_prospect_cards c
      JOIN private.rabota_prospect_orders l ON l.inquiry_id=c.inquiry_id
      JOIN public.rabota_orders o ON o.id=l.order_id
      WHERE can_orders AND o.id=(p_query->>'order_id')::uuid
        AND (actor_role IN ('owner','manager') OR o.assigned_user_id=auth.uid());
    ELSE
      SELECT to_jsonb(c) INTO item FROM private.rabota_prospect_cards c
      WHERE c.phone=private.rabota_prospect_phone(p_query->>'phone');
    END IF;
    RETURN jsonb_build_object('item',item);
  ELSIF op='detail' THEN
    SELECT to_jsonb(c) INTO item FROM private.rabota_prospect_cards c WHERE c.id=(p_query->>'id')::uuid;
    SELECT coalesce(jsonb_agg(to_jsonb(e)||jsonb_build_object(
      'actor_name',CASE WHEN e.actor_id IS NULL THEN 'Система'
                        ELSE private.rabota_prospect_staff_name(m.full_name,m.master_name) END,
      'previous_time',left(e.previous_time::text,5),'next_time',left(e.next_time::text,5),
      'order_id',o.id,'order_number',o.order_number) ORDER BY e.id DESC),'[]')
    INTO items FROM private.rabota_prospect_events e
    LEFT JOIN public.rabota_members m ON m.user_id=e.actor_id
    LEFT JOIN public.rabota_orders o ON o.id=e.order_id AND can_orders
      AND (actor_role IN ('owner','manager') OR o.assigned_user_id=auth.uid())
    WHERE e.prospect_id=(item->>'id')::uuid;
    RETURN jsonb_build_object('item',item,'history',items);
  END IF;
  RAISE EXCEPTION 'Неизвестная операция чтения' USING ERRCODE='22023';
END;
$$;

CREATE FUNCTION public.rabota_prospect_read(p_query jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_prospect_read(p_query);

CREATE FUNCTION private.rabota_prospect_write(p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='3s'
AS $$
DECLARE
  actor_role text := private.rabota_require_prospects();
  actor uuid := auth.uid();
  op text := coalesce(p_data->>'action','');
  rid uuid := (p_data->>'request_id')::uuid;
  supplied_lock uuid := nullif(p_data->>'lock_id','')::uuid;
  digest bytea := sha256(convert_to(p_data::text,'UTF8'));
  previous private.rabota_prospect_requests;
  card private.rabota_prospects;
  inquiry private.rabota_prospect_inquiries;
  before_change private.rabota_prospect_inquiries;
  prior_name text;
  prior_phone text;
  new_name text := btrim(coalesce(p_data->>'name',''));
  new_phone text := private.rabota_prospect_phone(p_data->>'phone');
  new_source text := nullif(p_data->>'source','');
  note text := btrim(coalesce(p_data->>'comment',''));
  refusal text := nullif(p_data->>'reason','');
  new_mode text := coalesce(p_data->>'mode','call');
  new_day date;
  new_time time;
  now_db timestamptz;
  scheduled boolean := op IN ('create','edit','repeat','incoming','missed','reschedule','whatsapp','resume');
  is_call boolean;
  item jsonb;
BEGIN
  IF rid IS NULL OR op NOT IN ('create','edit','repeat','incoming','missed','reschedule','whatsapp',
                              'resume','unreachable','decline','lock','release','archive') THEN
    RAISE EXCEPTION 'Проверьте операцию и её идентификатор' USING ERRCODE='22023';
  END IF;
  IF op='archive' AND actor_role<>'owner' THEN
    RAISE EXCEPTION 'Архивирование доступно владельцу' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(rid::text,0));
  SELECT * INTO previous FROM private.rabota_prospect_requests WHERE request_id=rid;
  IF FOUND THEN
    IF previous.actor_id<>actor OR previous.payload_hash<>digest THEN
      RAISE EXCEPTION 'Запрос уже использован для другой операции' USING ERRCODE='22023';
    END IF;
    IF op='lock' AND NOT EXISTS (SELECT FROM private.rabota_prospects
       WHERE id=previous.prospect_id AND lock_id=rid AND locked_until>clock_timestamp()) THEN
      RAISE EXCEPTION 'Время связи истекло. Обновите карточку' USING ERRCODE='40001';
    END IF;
    SELECT to_jsonb(c) INTO item FROM private.rabota_prospect_cards c WHERE c.id=previous.prospect_id;
    RETURN jsonb_build_object('item',item);
  END IF;

  IF op<>'create' THEN
    -- Every workflow, including booking, serializes on the prospect first.
    SELECT * INTO card FROM private.rabota_prospects
    WHERE id=(p_data->>'id')::uuid AND archived_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Клиент недоступен' USING ERRCODE='P0002'; END IF;
    SELECT * INTO STRICT inquiry FROM private.rabota_prospect_inquiries WHERE prospect_id=card.id AND is_current;
    before_change := inquiry;
    IF op<>'release' THEN
      IF card.version IS DISTINCT FROM (p_data->>'version')::int THEN
        RAISE EXCEPTION 'Карточку изменили. Обновите данные' USING ERRCODE='40001';
      END IF;
      IF card.locked_until>clock_timestamp() AND
        (card.locked_by<>actor OR op='lock' OR (supplied_lock IS NOT NULL AND supplied_lock<>card.lock_id)) THEN
        RAISE EXCEPTION 'С клиентом уже связываются' USING ERRCODE='55P03';
      END IF;
      IF op<>'archive' AND NOT (
          (op='repeat' AND inquiry.status IN ('declined','unreachable'))
          OR (op IN ('decline','resume') AND inquiry.status='cancelled')
          OR (op NOT IN ('repeat','resume') AND inquiry.status='active')) THEN
        RAISE EXCEPTION 'Действие недоступно для этого обращения' USING ERRCODE='22023';
      END IF;
    END IF;
  END IF;

  now_db := clock_timestamp();
  IF op='lock' THEN
    IF coalesce(p_data->>'channel','') NOT IN ('call','whatsapp') THEN
      RAISE EXCEPTION 'Выберите способ связи' USING ERRCODE='22023';
    END IF;
    UPDATE private.rabota_prospects SET locked_by=actor,locked_until=now_db+interval '10 minutes',
      lock_id=rid,channel=p_data->>'channel' WHERE id=card.id;
  ELSIF op='release' THEN
    IF supplied_lock IS NULL THEN RAISE EXCEPTION 'Не указан идентификатор связи' USING ERRCODE='22023'; END IF;
    UPDATE private.rabota_prospects SET locked_by=NULL,locked_until=NULL,lock_id=NULL,channel=NULL
    WHERE id=card.id AND locked_by=actor AND lock_id=supplied_lock;
  ELSE
    IF length(note)>2000 OR length(new_name)>160 THEN
      RAISE EXCEPTION 'Сократите имя или комментарий' USING ERRCODE='22023';
    END IF;
    IF op IN ('create','edit') AND new_phone IS NULL THEN
      RAISE EXCEPTION 'Укажите номер телефона' USING ERRCODE='22023';
    END IF;
    IF op IN ('create','edit','repeat') AND new_source IS NULL THEN
      RAISE EXCEPTION 'Укажите, откуда клиент узнал о компании' USING ERRCODE='22023';
    END IF;
    IF scheduled THEN
      IF coalesce(p_data->>'next_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        OR coalesce(p_data->>'next_time','') !~ '^(([01][0-9]|2[0-3]):[0-5][0-9])?$' THEN
        RAISE EXCEPTION 'Проверьте дату и время контакта' USING ERRCODE='22023';
      END IF;
      new_day := (p_data->>'next_date')::date;
      new_time := nullif(p_data->>'next_time','')::time;
      IF new_day<(now_db AT TIME ZONE 'Europe/Moscow')::date AND
        NOT (op='edit' AND new_day=inquiry.next_date AND new_time IS NOT DISTINCT FROM inquiry.next_time) THEN
        RAISE EXCEPTION 'Выберите сегодня или более поздний день' USING ERRCODE='22023';
      END IF;
      IF op='whatsapp' THEN new_mode := 'whatsapp';
      ELSIF op IN ('incoming','missed','resume') THEN new_mode := 'call';
      ELSIF new_mode NOT IN ('call','client') AND
        NOT (op='edit' AND inquiry.mode='whatsapp' AND new_mode='whatsapp') THEN
        RAISE EXCEPTION 'Выберите, кто позвонит' USING ERRCODE='22023';
      END IF;
    END IF;

    IF op='create' THEN
      INSERT INTO private.rabota_prospects(name,phone,created_by)
        VALUES(new_name,new_phone,actor) RETURNING * INTO card;
    ELSE
      IF op='edit' THEN
        prior_name := card.name;
        prior_phone := card.phone;
        card.name := new_name;
        card.phone := new_phone;
      END IF;
      UPDATE private.rabota_prospects p SET name=card.name,phone=card.phone,version=p.version+1,updated_at=now_db,
        last_contact=CASE WHEN op IN ('incoming','reschedule','whatsapp','decline','missed','unreachable','repeat')
                          THEN now_db ELSE p.last_contact END,
        archived_at=CASE WHEN op='archive' THEN now_db END,
        locked_by=NULL,locked_until=NULL,lock_id=NULL,channel=NULL
      WHERE p.id=card.id;
    END IF;

    IF op IN ('create','repeat') THEN
      IF op='repeat' THEN
        UPDATE private.rabota_prospect_inquiries SET is_current=false WHERE id=inquiry.id;
      END IF;
      INSERT INTO private.rabota_prospect_inquiries(prospect_id,created_by,source,comment,mode,next_date,next_time,is_repeat)
        VALUES(card.id,actor,new_source,note,new_mode,new_day,new_time,op='repeat') RETURNING * INTO inquiry;
    ELSIF op='archive' THEN
      UPDATE private.rabota_prospect_inquiries SET is_current=false WHERE id=inquiry.id;
    ELSE
      IF op='decline' AND (refusal IS NULL OR (refusal='other' AND note='')) THEN
        RAISE EXCEPTION 'Укажите причину отказа и поясните «Другое»' USING ERRCODE='22023';
      END IF;
      IF op='unreachable' AND inquiry.attempts<2 THEN
        RAISE EXCEPTION 'Завершить без ответа можно после трёх попыток' USING ERRCODE='22023';
      END IF;
      UPDATE private.rabota_prospect_inquiries i SET updated_at=now_db,
        source=CASE WHEN op='edit' THEN new_source ELSE i.source END,
        comment=CASE WHEN op='edit' OR note<>'' THEN note ELSE i.comment END,
        attempts=i.attempts+CASE WHEN op IN ('missed','unreachable') THEN 1 ELSE 0 END,
        status=CASE op WHEN 'decline' THEN 'declined' WHEN 'unreachable' THEN 'unreachable' ELSE 'active' END,
        reason=CASE WHEN op='decline' THEN refusal END,
        closed_at=CASE WHEN NOT scheduled THEN now_db END,
        mode=CASE WHEN scheduled THEN new_mode ELSE i.mode END,
        next_date=CASE WHEN scheduled THEN new_day ELSE i.next_date END,
        next_time=CASE WHEN scheduled THEN new_time ELSE i.next_time END,
        schedule_version=i.schedule_version+CASE WHEN scheduled AND (op<>'edit' OR
          (i.mode,i.next_date,i.next_time) IS DISTINCT FROM (new_mode,new_day,new_time)) THEN 1 ELSE 0 END
      WHERE i.id=inquiry.id RETURNING * INTO inquiry;
    END IF;

    is_call := op IN ('missed','unreachable') OR
      (op IN ('decline','reschedule') AND card.channel='call' AND card.locked_by=actor
        AND (card.locked_until>now_db OR supplied_lock=card.lock_id));
    INSERT INTO private.rabota_prospect_events(prospect_id,inquiry_id,actor_id,action,source,reason,comment,
      previous_date,previous_time,next_date,next_time,previous_source,previous_name,previous_phone,call_attempt)
    VALUES(card.id,inquiry.id,actor,op,inquiry.source,inquiry.reason,note,
      before_change.next_date,before_change.next_time,new_day,new_time,before_change.source,
      prior_name,prior_phone,coalesce(is_call,false));
  END IF;

  INSERT INTO private.rabota_prospect_requests VALUES(rid,actor,digest,card.id);
  SELECT to_jsonb(c) INTO item FROM private.rabota_prospect_cards c WHERE c.id=card.id;
  RETURN jsonb_build_object('item',item);
END;
$$;

CREATE FUNCTION public.rabota_prospect_write(p_data jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_prospect_write(p_data);

-- The outer function never bypasses order policies. This internal helper
-- serializes a retry by order UUID and requires the signed-in creator's new
-- order in the same transaction before changing any prospect state.
CREATE FUNCTION private.rabota_prospect_record_order(
  p_order jsonb,p_inquiry_id uuid,p_version int,p_commit boolean
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor_role text := private.rabota_require_prospects();
  actor uuid := auth.uid();
  order_key uuid := (p_order->>'id')::uuid;
  digest bytea := sha256(convert_to(jsonb_build_array(p_inquiry_id,p_version,p_order)::text,'UTF8'));
  previous private.rabota_prospect_orders;
  card private.rabota_prospects;
  inquiry private.rabota_prospect_inquiries;
  now_db timestamptz;
BEGIN
  IF order_key IS NULL OR p_inquiry_id IS NULL OR p_version IS NULL THEN
    RAISE EXCEPTION 'Проверьте номер заказа и обращение' USING ERRCODE='22023';
  END IF;
  IF actor_role<>'owner' AND EXISTS (SELECT FROM public.rabota_module_visibility v
      WHERE v.user_id=actor AND 'orders'=ANY(v.hidden_modules)) THEN
    RAISE EXCEPTION 'Нет доступа к заказам' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(order_key::text,1));
  SELECT * INTO previous FROM private.rabota_prospect_orders WHERE order_id=order_key;
  IF FOUND THEN
    IF previous.created_by<>actor OR previous.payload_hash<>digest THEN
      RAISE EXCEPTION 'Проверьте предыдущий заказ' USING ERRCODE='40001';
    END IF;
    RETURN true;
  END IF;

  SELECT p.* INTO card FROM private.rabota_prospects p
  JOIN private.rabota_prospect_inquiries i ON i.prospect_id=p.id
  WHERE i.id=p_inquiry_id AND p.archived_at IS NULL FOR UPDATE OF p;
  IF NOT FOUND OR card.version<>p_version OR
    card.phone IS DISTINCT FROM private.rabota_prospect_phone(p_order->>'phone') THEN
    RAISE EXCEPTION 'Изменились номер телефона или обращение. Проверьте карточку' USING ERRCODE='40001';
  END IF;
  SELECT * INTO inquiry FROM private.rabota_prospect_inquiries WHERE id=p_inquiry_id;
  IF NOT inquiry.is_current OR inquiry.status<>'active' THEN
    RAISE EXCEPTION 'Обращение уже обработано. Обновите список' USING ERRCODE='40001';
  END IF;
  now_db := clock_timestamp();
  IF card.locked_until>now_db AND card.locked_by<>actor THEN
    RAISE EXCEPTION 'С клиентом уже связываются' USING ERRCODE='55P03';
  END IF;
  IF p_commit IS NOT TRUE THEN RETURN false; END IF;
  IF NOT EXISTS (
    SELECT FROM public.rabota_orders o WHERE o.id=order_key AND o.created_by=actor
      AND o.created_at=transaction_timestamp() AND o.xmin=pg_current_xact_id()::xid
      AND o.status<>'Отменён' AND private.rabota_prospect_phone(o.phone)=card.phone
      AND (actor_role IN ('manager','owner') OR o.assigned_user_id=actor)
  ) THEN
    RAISE EXCEPTION 'Сервер не подтвердил создание заказа' USING ERRCODE='40001';
  END IF;

  INSERT INTO private.rabota_prospect_orders(order_id,inquiry_id,created_by,payload_hash)
  VALUES(order_key,inquiry.id,actor,digest);
  UPDATE private.rabota_prospect_inquiries SET status='booked',updated_at=now_db,closed_at=now_db
    WHERE id=inquiry.id;
  UPDATE private.rabota_prospects SET version=version+1,updated_at=now_db,last_contact=now_db,
    locked_by=NULL,locked_until=NULL,lock_id=NULL,channel=NULL WHERE id=card.id;
  INSERT INTO private.rabota_prospect_events(prospect_id,inquiry_id,actor_id,action,source,order_id,
    previous_date,previous_time,call_attempt) VALUES(card.id,inquiry.id,actor,'booked',inquiry.source,
    order_key,inquiry.next_date,inquiry.next_time,coalesce(card.channel='call' AND card.locked_by=actor
    AND card.locked_until>now_db,false));
  RETURN true;
END;
$$;

CREATE FUNCTION public.rabota_prospect_order(p_order jsonb,p_inquiry_id uuid,p_version int)
RETURNS SETOF public.rabota_orders LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s'
AS $$
DECLARE
  input public.rabota_orders;
BEGIN
  IF jsonb_typeof(p_order) IS DISTINCT FROM 'object' OR p_order-ARRAY[
    'id','name','phone','client_source','address','appointment_date','appointment_time','master','status',
    'radiator_type','radiators','floor_loops','service_type','service_revision','price','travel_amount',
    'travel_taken','paid','details','completed_at']<>'{}'::jsonb THEN
    RAISE EXCEPTION 'Проверьте поля заказа' USING ERRCODE='22023';
  END IF;
  input := jsonb_populate_record(NULL::public.rabota_orders,p_order);
  IF input.paid IS NOT FALSE OR input.travel_taken IS NOT NULL OR
     coalesce(input.status,'') NOT IN ('Записан','В работе','Выполнен') THEN
    RAISE EXCEPTION 'Проверьте статус заказа. Оплата проводится отдельно' USING ERRCODE='22023';
  END IF;
  IF NOT private.rabota_prospect_record_order(p_order,p_inquiry_id,p_version,false) THEN
    INSERT INTO public.rabota_orders(id,name,phone,client_source,address,appointment_date,appointment_time,
       master,status,radiator_type,radiators,floor_loops,service_type,service_revision,price,travel_amount,
       travel_taken,paid,details,completed_at)
      VALUES(input.id,input.name,input.phone,input.client_source,input.address,input.appointment_date,input.appointment_time,
       input.master,input.status,input.radiator_type,input.radiators,input.floor_loops,input.service_type,input.service_revision,
       input.price,input.travel_amount,input.travel_taken,false,input.details,input.completed_at);
    PERFORM private.rabota_prospect_record_order(p_order,p_inquiry_id,p_version,true);
  END IF;
  RETURN QUERY SELECT o.* FROM public.rabota_orders o WHERE o.id=input.id AND o.created_by=auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'Нет доступа к заказу' USING ERRCODE='42501'; END IF;
END;
$$;

-- Cancellation can be raised by any existing order or refund path. Preserve
-- the original order and inquiry. Only a current booking can become pending.
CREATE FUNCTION private.rabota_prospect_order_status()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor uuid := auth.uid();
  cancelled boolean := NEW.status='Отменён';
  card private.rabota_prospects;
  inquiry private.rabota_prospect_inquiries;
  now_db timestamptz;
BEGIN
  SELECT p.* INTO card FROM private.rabota_prospect_orders l
  JOIN private.rabota_prospect_inquiries i ON i.id=l.inquiry_id
  JOIN private.rabota_prospects p ON p.id=i.prospect_id
  WHERE l.order_id=NEW.id FOR UPDATE OF p;
  IF NOT FOUND THEN RETURN NULL; END IF;
  now_db := clock_timestamp();
  UPDATE private.rabota_prospect_orders SET
    cancelled_at=CASE WHEN cancelled THEN now_db END,cancelled_by=CASE WHEN cancelled THEN actor END
    WHERE order_id=NEW.id;
  SELECT i.* INTO STRICT inquiry FROM private.rabota_prospect_inquiries i
  JOIN private.rabota_prospect_orders l ON l.inquiry_id=i.id WHERE l.order_id=NEW.id;
  INSERT INTO private.rabota_prospect_events(prospect_id,inquiry_id,actor_id,action,source,order_id)
    VALUES(card.id,inquiry.id,actor,CASE WHEN cancelled THEN 'cancelled' ELSE 'reinstated' END,inquiry.source,NEW.id);
  IF inquiry.is_current AND card.archived_at IS NULL AND (
    (cancelled AND inquiry.status='booked' AND NOT EXISTS (
      SELECT FROM private.rabota_prospect_orders l WHERE l.inquiry_id=inquiry.id AND l.cancelled_at IS NULL))
    OR (NOT cancelled AND inquiry.status IN ('active','cancelled'))) THEN
    UPDATE private.rabota_prospect_inquiries SET updated_at=now_db,
      status=CASE WHEN cancelled THEN 'cancelled' ELSE 'booked' END,
      closed_at=CASE WHEN NOT cancelled THEN now_db END WHERE id=inquiry.id;
    UPDATE private.rabota_prospects SET version=version+1,updated_at=now_db,
      locked_by=NULL,locked_until=NULL,lock_id=NULL,channel=NULL WHERE id=card.id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER rabota_prospect_order_status
  AFTER UPDATE OF status ON public.rabota_orders FOR EACH ROW
  WHEN ((NEW.status='Отменён') IS DISTINCT FROM (OLD.status='Отменён'))
  EXECUTE FUNCTION private.rabota_prospect_order_status();

REVOKE ALL ON FUNCTION private.rabota_prospect_order_status(),
  private.rabota_prospect_record_order(jsonb,uuid,int,boolean),public.rabota_prospect_order(jsonb,uuid,int)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_prospect_record_order(jsonb,uuid,int,boolean),
  public.rabota_prospect_order(jsonb,uuid,int) TO authenticated;
REVOKE ALL ON FUNCTION private.rabota_prospect_phone(text),private.rabota_prospect_due(text,date,time),
  private.rabota_prospect_overdue(date,time),private.rabota_require_prospects(),
  private.rabota_prospect_staff_name(text,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.rabota_prospect_read(jsonb),public.rabota_prospect_read(jsonb),
  private.rabota_prospect_write(jsonb),public.rabota_prospect_write(jsonb)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_prospect_read(jsonb),public.rabota_prospect_read(jsonb),
  private.rabota_prospect_write(jsonb),public.rabota_prospect_write(jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
