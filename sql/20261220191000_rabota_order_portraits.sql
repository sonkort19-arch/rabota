-- Private profile photos and order-card backgrounds. No change to creators,
-- staff rights, payroll assignments, order versions or payment records.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='45s';

CREATE TABLE private.rabota_portraits (
  member_id uuid PRIMARY KEY REFERENCES public.rabota_members(user_id) ON DELETE CASCADE,
  version uuid NOT NULL,
  avatar_token uuid,
  banner_token uuid,
  avatar bytea CHECK (octet_length(avatar)<=49152),
  banner bytea CHECK (octet_length(banner)<=163840),
  source bytea CHECK (octet_length(source)<=409600),
  crop jsonb,
  CHECK (num_nonnulls(avatar_token,banner_token,avatar,banner,source,crop) IN (0,6))
);
CREATE TABLE private.rabota_portrait_legacy (
  order_id uuid PRIMARY KEY REFERENCES public.rabota_orders(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES public.rabota_members(user_id) ON DELETE CASCADE
);
ALTER TABLE private.rabota_portraits ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_portrait_legacy ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_portraits,private.rabota_portrait_legacy FROM PUBLIC,anon,authenticated,service_role;

-- The owner approved this visual attribution only for the existing orders
-- without a creator before the first master booking policy. Freeze the IDs now.
-- Neither future imports nor a change of owner can expand or reassign this set.
DO $bind$
DECLARE
  selected uuid;
BEGIN
  SELECT user_id INTO STRICT selected FROM public.rabota_members
    WHERE role='owner' AND active AND blocked_at IS NULL AND archived_at IS NULL;
  INSERT INTO private.rabota_portrait_legacy(order_id,member_id)
    SELECT id,selected FROM public.rabota_orders
    WHERE created_by IS NULL AND created_at<timestamptz '2026-11-08 03:15:44+00';
END $bind$;

-- SQL base64 encoding inserts line breaks. Return only the unprefixed,
-- canonical data expected by the JPEG decoder. Never persist data URLs.
CREATE FUNCTION private.rabota_portrait_base64(data bytea) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=''
RETURN replace(encode(data,'base64'),chr(10),'');

CREATE FUNCTION private.rabota_portrait_bytes(data text,limit_bytes integer) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE
  decoded bytea;
BEGIN
  IF data IS NULL OR octet_length(data)>4*((limit_bytes+2)/3) THEN
    RAISE EXCEPTION 'Проверьте размер фотографии' USING ERRCODE='22023';
  END IF;
  BEGIN
    decoded:=decode(data,'base64');
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'Не удалось прочитать фотографию' USING ERRCODE='22023';
  END;
  IF octet_length(decoded) NOT BETWEEN 16 AND limit_bytes
    OR substring(decoded FROM 1 FOR 3)<>decode('ffd8ff','hex')
    OR substring(decoded FROM octet_length(decoded)-1)<>decode('ffd9','hex')
    OR private.rabota_portrait_base64(decoded)<>data THEN
    RAISE EXCEPTION 'Проверьте формат и размер фотографии' USING ERRCODE='22023';
  END IF;
  RETURN decoded;
END $$;

CREATE FUNCTION private.rabota_portrait_check_member(p_member uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE
  actor_role text:=private.rabota_access_actor();
BEGIN
  IF auth.uid() IS NULL OR actor_role IS NULL OR p_member IS NULL
    OR (actor_role<>'owner' AND p_member<>auth.uid())
    OR NOT EXISTS(SELECT FROM public.rabota_members WHERE user_id=p_member AND active
       AND blocked_at IS NULL AND archived_at IS NULL) THEN
    RAISE EXCEPTION 'Нет доступа к фотографии сотрудника' USING ERRCODE='42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION private.rabota_portrait_base64(bytea),private.rabota_portrait_bytes(text,integer),
  private.rabota_portrait_check_member(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- The editor is personal even when all optional modules are disabled. The
-- owner can edit a staff profile. A removed image retains its revision only.
CREATE FUNCTION private.rabota_portrait_edit_v1(p_member uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  current_photo private.rabota_portraits%rowtype;
BEGIN
  PERFORM private.rabota_portrait_check_member(p_member);
  SELECT * INTO current_photo FROM private.rabota_portraits WHERE member_id=p_member;
  RETURN jsonb_build_object('version',current_photo.version,
    'source',private.rabota_portrait_base64(current_photo.source),'crop',current_photo.crop);
END $$;

CREATE FUNCTION private.rabota_portrait_save_v1(
  p_member uuid,p_version uuid,p_request_id uuid,p_photo jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='4s' AS $$
DECLARE
  actor uuid:=auth.uid();
  prior private.rabota_staff_audit%rowtype;
  v private.rabota_portraits%rowtype;
  fingerprint bytea;
  old_version uuid;
  area jsonb;
  removing boolean:=p_photo IS NULL OR p_photo='null'::jsonb;
BEGIN
  PERFORM private.rabota_portrait_check_member(p_member);
  IF p_request_id IS NULL OR octet_length(p_photo::text)>850000 THEN
    RAISE EXCEPTION 'Проверьте размер фотографии и идентификатор запроса' USING ERRCODE='22023';
  END IF;
  -- Serialize the first insert as well as later saves. Recheck the actor
  -- and recipient after a concurrent block, revocation or account change.
  PERFORM 1 FROM public.rabota_members WHERE user_id IN (actor,p_member) ORDER BY user_id FOR UPDATE;
  PERFORM private.rabota_portrait_check_member(p_member);
  fingerprint:=sha256(convert_to(jsonb_build_array('portrait-v1',p_member,p_version,p_photo)::text,'UTF8'));
  SELECT * INTO prior FROM private.rabota_staff_audit WHERE request_id=p_request_id;
  IF FOUND THEN
    IF prior.action NOT IN ('portrait_saved','portrait_removed') OR
      (prior.actor_id,prior.member_user_id,prior.request_fingerprint)
        IS DISTINCT FROM (actor,p_member,fingerprint) THEN
      RAISE EXCEPTION 'Запрос уже использован для другого изменения' USING ERRCODE='23505';
    END IF;
    RETURN jsonb_build_object('ok',true,'version',prior.changes->'version');
  END IF;
  SELECT version INTO old_version FROM private.rabota_portraits WHERE member_id=p_member;
  IF old_version IS DISTINCT FROM p_version THEN
    RAISE EXCEPTION 'Фотография изменилась. Откройте её заново' USING ERRCODE='40001';
  END IF;

  v.member_id:=p_member;
  v.version:=gen_random_uuid();
  IF NOT removing THEN
    IF jsonb_typeof(p_photo)<>'object'
       OR jsonb_typeof(p_photo->'avatar') IS DISTINCT FROM 'string'
       OR jsonb_typeof(p_photo->'banner') IS DISTINCT FROM 'string'
       OR jsonb_typeof(p_photo->'source') IS DISTINCT FROM 'string'
       OR jsonb_typeof(p_photo->'crop') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Не хватает данных фотографии' USING ERRCODE='22023';
    END IF;
    v.crop:=p_photo->'crop';
    IF p_photo-ARRAY['avatar','banner','source','crop']<>'{}'::jsonb
        OR octet_length(v.crop::text)>1024 OR v.crop-ARRAY['avatar','banner']<>'{}'::jsonb THEN
      RAISE EXCEPTION 'Проверьте параметры фотографии' USING ERRCODE='22023';
    END IF;
    FOREACH area IN ARRAY ARRAY[v.crop->'avatar',v.crop->'banner'] LOOP
      IF jsonb_typeof(area) IS DISTINCT FROM 'object'
         OR jsonb_typeof(area->'x') IS DISTINCT FROM 'number'
         OR jsonb_typeof(area->'y') IS DISTINCT FROM 'number'
         OR jsonb_typeof(area->'zoom') IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION 'Проверьте кадрирование' USING ERRCODE='22023';
      END IF;
      IF area-ARRAY['x','y','zoom']<>'{}'::jsonb OR (area->>'x')::numeric NOT BETWEEN 0 AND 1
        OR (area->>'y')::numeric NOT BETWEEN 0 AND 1 OR (area->>'zoom')::numeric NOT BETWEEN 1 AND 5 THEN
        RAISE EXCEPTION 'Проверьте масштаб и положение фотографии' USING ERRCODE='22023';
      END IF;
    END LOOP;
    v.avatar_token:=gen_random_uuid();
    v.banner_token:=gen_random_uuid();
    v.avatar:=private.rabota_portrait_bytes(p_photo->>'avatar',49152);
    v.banner:=private.rabota_portrait_bytes(p_photo->>'banner',163840);
    v.source:=private.rabota_portrait_bytes(p_photo->>'source',409600);
  END IF;
  INSERT INTO private.rabota_portraits SELECT v.*
    ON CONFLICT(member_id) DO UPDATE SET version=excluded.version,
     avatar_token=excluded.avatar_token,banner_token=excluded.banner_token,
     avatar=excluded.avatar,banner=excluded.banner,source=excluded.source,crop=excluded.crop;
  INSERT INTO private.rabota_staff_audit(member_user_id,actor_id,action,changes,request_id,request_fingerprint)
    VALUES(p_member,actor,CASE WHEN removing THEN 'portrait_removed' ELSE 'portrait_saved' END,
      jsonb_build_object('previous_version',old_version,'version',v.version),p_request_id,fingerprint);
  RETURN jsonb_build_object('ok',true,'version',v.version);
END $$;

-- Distinct, opaque tokens for the signed-in user's avatar and each unique
-- banner. No directory, source file, creator UUID or contact data is returned.
-- Known tokens limit bytes only. They never authorize a photo lookup.
CREATE FUNCTION private.rabota_portraits_v1(p_orders uuid[],p_known text[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid:=auth.uid();
  actor_role text:=private.rabota_access_actor();
  rights jsonb:=private.rabota_my_rights();
  protected_history boolean:=private.rabota_raul_history_scope();
  result jsonb;
BEGIN
  IF actor IS NULL OR actor_role IS NULL THEN
    RAISE EXCEPTION 'Войдите в приложение' USING ERRCODE='42501';
  END IF;
  IF cardinality(p_orders)>150 OR cardinality(p_known)>1024
    OR octet_length(p_known::text)>65536 OR array_ndims(p_known)>1 OR array_ndims(p_orders)>1 THEN
    RAISE EXCEPTION 'Слишком много фотографий в запросе' USING ERRCODE='22023';
  END IF;
  WITH visible AS MATERIALIZED (
    SELECT o.id,coalesce(o.created_by,legacy.member_id) AS member_id
    FROM public.rabota_orders o LEFT JOIN private.rabota_portrait_legacy legacy ON legacy.order_id=o.id
    WHERE o.id=ANY(p_orders) AND rights @> '{"orders.enabled":true,"orders.full":true}'::jsonb
      -- Same scopes as rabota_staff_session_scope. A display override
      -- intentionally cannot give someone access to an "own" order.
      AND CASE rights->>'orders.scope'
        WHEN 'all' THEN true
        WHEN 'own' THEN o.created_by=actor
        WHEN 'assigned' THEN o.assigned_user_id=actor
          OR (actor_role='helper' AND o.id IN (SELECT private.rabota_own_helper_orders()))
        ELSE false END
      -- The master's order projection also includes authorized archival
      -- cards. An archive entry must be assigned and completed/cancelled.
      AND CASE WHEN protected_history AND private.rabota_before_wallet(
        o.id,o.paid,o.paid_at,o.status,o.completed_at,o.appointment_date,o.created_at,o.price+o.travel_amount)
          THEN actor_role='master' AND o.assigned_user_id=actor AND o.status IN ('Выполнен','Отменён')
        ELSE true END
  ), cards AS MATERIALIZED (
    SELECT i.id,p.banner_token
    FROM visible i JOIN private.rabota_portraits p ON p.member_id=i.member_id
    JOIN public.rabota_members m ON m.user_id=p.member_id
    WHERE p.banner_token IS NOT NULL AND m.active AND m.blocked_at IS NULL AND m.archived_at IS NULL
  ), images AS (
    SELECT avatar_token AS token,avatar,NULL::bytea AS banner FROM private.rabota_portraits
      WHERE member_id=actor AND avatar_token IS NOT NULL
    UNION ALL
    SELECT p.banner_token,NULL::bytea,p.banner FROM private.rabota_portraits p
      WHERE p.banner_token IN (SELECT banner_token FROM cards)
  )
  SELECT jsonb_build_object(
    'avatar',(SELECT avatar_token FROM private.rabota_portraits WHERE member_id=actor),
    'orders',coalesce((SELECT jsonb_object_agg(id,banner_token) FROM cards),'{}'::jsonb),
    'photos',coalesce((SELECT jsonb_object_agg(token,jsonb_build_object(
        'avatar',private.rabota_portrait_base64(avatar),'banner',private.rabota_portrait_base64(banner)))
      FROM images WHERE (token::text=ANY(p_known)) IS NOT TRUE),'{}'::jsonb)
  ) INTO result;
  RETURN result;
END $$;

CREATE FUNCTION public.rabota_portraits_v1(p_orders uuid[],p_known text[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_portraits_v1(p_orders,p_known);
CREATE FUNCTION public.rabota_portrait_edit_v1(p_member uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_portrait_edit_v1(p_member);
CREATE FUNCTION public.rabota_portrait_save_v1(p_member uuid,p_version uuid,p_request_id uuid,p_photo jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_portrait_save_v1(p_member,p_version,p_request_id,p_photo);
REVOKE ALL ON FUNCTION public.rabota_portraits_v1(uuid[],text[]),private.rabota_portraits_v1(uuid[],text[]),
  public.rabota_portrait_edit_v1(uuid),private.rabota_portrait_edit_v1(uuid),
  public.rabota_portrait_save_v1(uuid,uuid,uuid,jsonb),private.rabota_portrait_save_v1(uuid,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rabota_portraits_v1(uuid[],text[]),private.rabota_portraits_v1(uuid[],text[]),
  public.rabota_portrait_edit_v1(uuid),private.rabota_portrait_edit_v1(uuid),
  public.rabota_portrait_save_v1(uuid,uuid,uuid,jsonb),private.rabota_portrait_save_v1(uuid,uuid,uuid,jsonb)
  TO authenticated;

-- Capability tells compatible clients when the versioned RPCs are available.
DO $capability$
DECLARE
  body text:=pg_get_functiondef('private.rabota_access_v1(uuid)'::regprocedure);
  anchor constant text:='RETURN result;';
BEGIN
  IF position('portrait_api' IN body)>0 OR position('work_inbox' IN body)=0
     OR cardinality(string_to_array(body,anchor))<>2 THEN
    RAISE EXCEPTION 'Проверьте версию доступа CRM';
  END IF;
  EXECUTE replace(body,anchor,
    $insert$result:=result||jsonb_build_object('portrait_api',1);
  RETURN result;$insert$);
END $capability$;
NOTIFY pgrst,'reload schema';
COMMIT;
