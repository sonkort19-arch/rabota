-- Extend the existing membership and module preferences. Orders and finances
-- keep their existing employee identifiers and are never reassigned here.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.rabota_members
  ADD COLUMN full_name text CHECK (length(full_name) BETWEEN 1 AND 100),
  ADD COLUMN phone text CHECK (length(phone) <= 32),
  ADD COLUMN activated_at timestamptz,
  ADD COLUMN blocked_at timestamptz,
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN staff_revision integer NOT NULL DEFAULT 1;

-- Before this migration, a self-request was an inactive master with an
-- empty booking alias. Existing workers retain their prior membership dates.
UPDATE public.rabota_members m
SET activated_at = created_at,
    blocked_at = CASE WHEN NOT active THEN clock_timestamp() END
WHERE active OR (role <> 'owner' AND (
  role <> 'master' OR btrim(master_name) <> ''
  OR EXISTS (SELECT FROM public.rabota_orders o WHERE o.assigned_user_id=m.user_id)
  OR EXISTS (SELECT FROM public.rabota_finance_operations f WHERE f.master_user_id=m.user_id)
));

CREATE TABLE private.rabota_staff_invitations (
  id uuid PRIMARY KEY,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  email text NOT NULL,
  full_name text NOT NULL,
  phone text NOT NULL,
  role text NOT NULL CHECK (role IN ('manager','master')),
  hidden_modules text[] NOT NULL,
  shown_modules text[] NOT NULL,
  previous_id uuid REFERENCES private.rabota_staff_invitations(id),
  intended_user_id uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '72 hours'),
  accepted_at timestamptz,
  accepted_by uuid,
  revoked_at timestamptz,
  CHECK ((accepted_at IS NULL) = (accepted_by IS NULL)),
  CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);
CREATE UNIQUE INDEX rabota_staff_one_open_invite_per_email
  ON private.rabota_staff_invitations(email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
CREATE INDEX rabota_staff_invitation_previous ON private.rabota_staff_invitations(previous_id);
CREATE INDEX rabota_staff_invitation_accepted ON private.rabota_staff_invitations(accepted_by);
ALTER TABLE private.rabota_staff_invitations ENABLE ROW LEVEL SECURITY;

CREATE TABLE private.rabota_staff_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  member_user_id uuid,
  invitation_id uuid REFERENCES private.rabota_staff_invitations(id),
  actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  action text NOT NULL,
  changes jsonb NOT NULL DEFAULT '{}'::jsonb,
  request_id uuid UNIQUE,
  request_fingerprint bytea,
  CHECK (member_user_id IS NOT NULL OR invitation_id IS NOT NULL),
  CHECK ((request_id IS NULL) = (request_fingerprint IS NULL))
);
CREATE INDEX rabota_staff_audit_member_time ON private.rabota_staff_audit(member_user_id, id DESC);
CREATE INDEX rabota_staff_audit_invitation ON private.rabota_staff_audit(invitation_id);
ALTER TABLE private.rabota_staff_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_staff_invitations, private.rabota_staff_audit FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.rabota_staff_require_owner()
RETURNS void
LANGUAGE plpgsql STABLE
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR private.rabota_my_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Управлять сотрудниками может только владелец' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE FUNCTION private.rabota_staff_status(m public.rabota_members)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = ''
RETURN CASE
  WHEN m.archived_at IS NOT NULL THEN 'archived'
  WHEN m.active THEN 'active'
  WHEN m.blocked_at IS NOT NULL THEN 'blocked'
  ELSE 'pending'
END;

CREATE FUNCTION private.rabota_staff_allowed_modules(p_role text, p_shown boolean)
RETURNS text[]
LANGUAGE sql IMMUTABLE
SET search_path = ''
RETURN CASE p_role
  WHEN 'manager' THEN CASE WHEN p_shown THEN ARRAY['expenses','payments','reports','growth','ai']
    ELSE ARRAY['home','leads','orders','clients','settings'] END
  WHEN 'master' THEN CASE WHEN p_shown THEN ARRAY['home','leads','clients','expenses','growth','ai']
    ELSE ARRAY['orders','payments','reports','settings'] END
  ELSE ARRAY[]::text[]
END;

CREATE FUNCTION private.rabota_staff_validate_modules(p_role text, p_hidden text[], p_shown text[])
RETURNS void
LANGUAGE plpgsql IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  IF p_hidden IS NULL OR p_shown IS NULL
    OR coalesce(array_ndims(p_hidden),1) <> 1 OR coalesce(array_ndims(p_shown),1) <> 1
    OR NOT (p_hidden <@ private.rabota_staff_allowed_modules(p_role, false))
    OR NOT (p_shown <@ private.rabota_staff_allowed_modules(p_role, true))
    OR cardinality(p_hidden) <> (SELECT count(DISTINCT value) FROM unnest(p_hidden) AS t(value))
    OR cardinality(p_shown) <> (SELECT count(DISTINCT value) FROM unnest(p_shown) AS t(value))
  THEN
    RAISE EXCEPTION 'Недопустимый список модулей для выбранной должности' USING ERRCODE = '22023';
  END IF;
END;
$$;

CREATE FUNCTION private.rabota_staff_validate_role(p_role text)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
BEGIN
  IF p_role IS NULL OR p_role NOT IN ('manager','master') THEN
    RAISE EXCEPTION 'Выберите должность менеджера или мастера' USING ERRCODE = '22023';
  END IF;
END;
$$;

CREATE FUNCTION private.rabota_staff_validate_profile(p_full_name text, p_phone text, p_require_phone boolean)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
BEGIN
  IF p_full_name IS NULL OR length(p_full_name) NOT BETWEEN 1 AND 100 OR p_full_name ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'Укажите имя и фамилию сотрудника' USING ERRCODE = '22023';
  END IF;
  IF p_phone IS NULL OR length(p_phone) > 32 OR
    ((p_require_phone OR p_phone <> '') AND (p_phone !~ '^\+?[0-9 ()-]+$'
      OR length(regexp_replace(p_phone, '[^0-9]', '', 'g')) NOT BETWEEN 4 AND 20)) THEN
    RAISE EXCEPTION 'Укажите корректный номер телефона' USING ERRCODE = '22023';
  END IF;
END;
$$;

CREATE FUNCTION private.rabota_staff_lock_email(p_email text)
RETURNS void LANGUAGE sql VOLATILE SET search_path = ''
RETURN pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rabota.staff.email:' || p_email,0));

CREATE FUNCTION private.rabota_staff_master_alias(p_user_id uuid, p_name text, p_invitation_id uuid DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_is_existing_alias boolean;
BEGIN
  IF coalesce(btrim(p_name),'') = '' THEN
    RAISE EXCEPTION 'Для мастера требуется имя в расписании' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rabota.staff.alias:' || lower(btrim(p_name)),0));
  SELECT EXISTS (
    SELECT FROM public.rabota_members m
    WHERE m.user_id=p_user_id AND lower(btrim(m.master_name))=lower(btrim(p_name))
  ) INTO v_is_existing_alias;
  IF NOT v_is_existing_alias THEN
    PERFORM private.rabota_staff_validate_profile(p_name,'',false);
  END IF;
  -- Never replace a historical master simply because a name matches.
  IF EXISTS (
    SELECT FROM public.rabota_members m
    WHERE m.user_id <> p_user_id AND lower(btrim(m.master_name)) = lower(btrim(p_name))
      AND m.role <> 'owner'
      AND (NOT v_is_existing_alias OR (m.role='master' AND m.active))
  ) OR (NOT v_is_existing_alias AND EXISTS (
    SELECT FROM public.rabota_orders o
    WHERE lower(btrim(o.master)) = lower(btrim(p_name))
      AND o.assigned_user_id IS NOT NULL AND o.assigned_user_id <> p_user_id
  )) OR (NOT v_is_existing_alias AND EXISTS (
    SELECT FROM private.rabota_staff_invitations i
    WHERE i.role='master' AND lower(btrim(i.full_name))=lower(btrim(p_name))
      AND i.id IS DISTINCT FROM p_invitation_id AND i.accepted_at IS NULL AND i.revoked_at IS NULL
      AND i.expires_at>clock_timestamp()
  )) THEN
    RAISE EXCEPTION 'Это имя мастера уже используется в расписании. Укажите отличающееся имя'
      USING ERRCODE = '23505';
  END IF;
  RETURN p_name;
END;
$$;

CREATE FUNCTION private.rabota_staff_member_json(m public.rabota_members, v public.rabota_module_visibility, p_email text)
RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path = ''
RETURN jsonb_build_object(
  'kind','member', 'id',m.user_id, 'user_id',m.user_id, 'role',m.role, 'active',m.active,
  'status',private.rabota_staff_status(m), 'created_at',m.created_at, 'activated_at',m.activated_at,
  'revision',m.staff_revision, 'master_name',m.master_name, 'full_name',coalesce(m.full_name,nullif(btrim(m.master_name),''),''),
  'email',coalesce(p_email,m.email), 'phone',coalesce(m.phone,''),
  'hidden_modules',coalesce(v.hidden_modules,ARRAY[]::text[]), 'shown_modules',coalesce(v.shown_modules,ARRAY[]::text[])
);

CREATE FUNCTION private.rabota_staff_invitation_json(i private.rabota_staff_invitations)
RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = ''
RETURN jsonb_build_object(
  'kind','invitation', 'id',i.id, 'user_id',NULL, 'role',i.role, 'active',false,
  'status',CASE WHEN i.accepted_at IS NOT NULL THEN 'accepted'
    WHEN i.revoked_at IS NOT NULL THEN 'revoked' WHEN i.expires_at <= now() THEN 'expired' ELSE 'invited' END,
  'created_at',i.created_at, 'expires_at',i.expires_at, 'full_name',i.full_name,
  'email',i.email, 'phone',i.phone, 'hidden_modules',i.hidden_modules, 'shown_modules',i.shown_modules
);

CREATE FUNCTION private.rabota_staff_list(p_offset integer, p_limit integer)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.rabota_staff_require_owner();
  IF p_offset IS NULL OR p_offset < 0 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Некорректная страница списка сотрудников' USING ERRCODE = '22023';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(page.payload ORDER BY page.created_at DESC,page.id), '[]'::jsonb)
    FROM (
      SELECT * FROM (
        SELECT m.user_id id,m.created_at,private.rabota_staff_member_json(m,v,u.email) payload
        FROM public.rabota_members m
        LEFT JOIN public.rabota_module_visibility v ON v.user_id=m.user_id
        LEFT JOIN auth.users u ON u.id=m.user_id
        WHERE m.role <> 'owner'
        UNION ALL
        SELECT i.id,i.created_at,private.rabota_staff_invitation_json(i)
        FROM private.rabota_staff_invitations i
        WHERE i.accepted_at IS NULL
          AND NOT EXISTS (
            SELECT FROM private.rabota_staff_invitations newer WHERE newer.previous_id=i.id
          )
      ) roster
      ORDER BY roster.created_at DESC,roster.id
      LIMIT p_limit OFFSET p_offset
    ) page
  );
END;
$$;

CREATE FUNCTION private.rabota_staff_detail(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_member jsonb;
  v_stats jsonb;
  v_orders jsonb;
  v_audit jsonb;
BEGIN
  PERFORM private.rabota_staff_require_owner();
  SELECT private.rabota_staff_member_json(m,v,u.email) INTO v_member
  FROM public.rabota_members m
  LEFT JOIN public.rabota_module_visibility v ON v.user_id=m.user_id
  LEFT JOIN auth.users u ON u.id=m.user_id
  WHERE m.user_id=p_user_id AND m.role <> 'owner';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Сотрудник не найден' USING ERRCODE = 'P0002';
  END IF;
  SELECT jsonb_build_object('assigned',count(*),
    'completed',count(*) FILTER (WHERE o.status='Выполнен'),
    'open',count(*) FILTER (WHERE o.status NOT IN ('Выполнен','Отменён'))) INTO v_stats
  FROM public.rabota_orders o WHERE o.assigned_user_id=p_user_id;
  SELECT coalesce(jsonb_agg(to_jsonb(o) ORDER BY o.appointment_date NULLS LAST,o.appointment_time NULLS LAST,o.id),'[]'::jsonb)
    INTO v_orders
  FROM (
    SELECT b.id,b.status,b.appointment_date,b.appointment_time
    FROM public.rabota_orders b
    WHERE b.assigned_user_id=p_user_id AND b.status NOT IN ('Выполнен','Отменён')
    ORDER BY b.appointment_date NULLS LAST,b.appointment_time NULLS LAST,b.id
    LIMIT 50
  ) o;
  WITH RECURSIVE linked_invites AS (
    SELECT i.id,i.previous_id FROM private.rabota_staff_invitations i WHERE i.accepted_by=p_user_id
    UNION ALL
    SELECT i.id,i.previous_id FROM private.rabota_staff_invitations i
    JOIN linked_invites linked ON linked.previous_id=i.id
  )
  SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.created_at DESC,a.id DESC),'[]'::jsonb)
    INTO v_audit
  FROM (
    SELECT e.id,e.action,e.created_at,e.actor_id,e.changes,
      coalesce(actor.full_name,nullif(actor.master_name,''),nullif(actor.email,''),e.actor_id::text) actor_name
    FROM private.rabota_staff_audit e
    LEFT JOIN public.rabota_members actor ON actor.user_id=e.actor_id
    WHERE e.member_user_id=p_user_id OR e.invitation_id IN (SELECT id FROM linked_invites)
    ORDER BY e.id DESC LIMIT 100
  ) a;
  RETURN jsonb_build_object('member',v_member,'stats',v_stats,'open_orders',v_orders,'audit',v_audit);
END;
$$;

CREATE FUNCTION private.rabota_staff_invite(p_request_id uuid, p_token_hash text, p_full_name text,
  p_phone text, p_email text, p_role text, p_hidden_modules text[], p_shown_modules text[], p_previous_invite_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_email text := lower(btrim(p_email));
  v_name text := btrim(p_full_name);
  v_phone text := btrim(p_phone);
  v_hash bytea;
  v_invitation private.rabota_staff_invitations%rowtype;
  v_previous private.rabota_staff_invitations%rowtype;
  v_intended_user_id uuid;
BEGIN
  PERFORM private.rabota_staff_require_owner();
  PERFORM private.rabota_staff_validate_role(p_role);
  PERFORM private.rabota_staff_validate_profile(v_name,v_phone,true);
  PERFORM private.rabota_staff_validate_modules(p_role,p_hidden_modules,p_shown_modules);
  IF p_request_id IS NULL OR p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
    OR v_email IS NULL OR length(v_email) > 254 OR v_email !~ '^[^@[:space:][:cntrl:]]+@[^@[:space:][:cntrl:]]+\.[^@[:space:][:cntrl:]]+$'
    OR v_email LIKE '%@staff.rabota.invalid' THEN
    RAISE EXCEPTION 'Укажите действующий адрес электронной почты' USING ERRCODE = '22023';
  END IF;
  v_hash := decode(p_token_hash,'hex');
  PERFORM private.rabota_staff_lock_email(v_email);
  SELECT * INTO v_invitation FROM private.rabota_staff_invitations WHERE id=p_request_id;
  IF FOUND THEN
    IF ROW(v_invitation.created_by,v_invitation.email,v_invitation.full_name,v_invitation.phone,v_invitation.role,
      v_invitation.hidden_modules,v_invitation.shown_modules,v_invitation.previous_id,v_invitation.token_hash)
      IS DISTINCT FROM ROW(v_actor,v_email,v_name,v_phone,p_role,p_hidden_modules,p_shown_modules,p_previous_invite_id,v_hash)
    THEN
      RAISE EXCEPTION 'Идентификатор уже использован для другого приглашения' USING ERRCODE = '23505';
    END IF;
    RETURN private.rabota_staff_invitation_json(v_invitation);
  END IF;
  IF EXISTS (
    SELECT FROM public.rabota_members m JOIN auth.users u ON u.id=m.user_id
    WHERE lower(btrim(u.email))=v_email AND private.rabota_staff_status(m)<>'pending'
  ) THEN
    RAISE EXCEPTION 'Этот адрес уже связан с сотрудником. Откройте его карточку' USING ERRCODE = '23505';
  END IF;
  SELECT u.id INTO v_intended_user_id FROM auth.users u
  WHERE lower(btrim(u.email))=v_email AND u.email_confirmed_at IS NOT NULL
  ORDER BY u.id LIMIT 1;
  IF v_intended_user_id IS NOT NULL AND EXISTS (
    SELECT FROM auth.users u WHERE lower(btrim(u.email))=v_email
      AND u.email_confirmed_at IS NOT NULL AND u.id<>v_intended_user_id
  ) THEN
    RAISE EXCEPTION 'Для этого адреса найдено несколько подтверждённых аккаунтов' USING ERRCODE = '23505';
  END IF;
  IF p_previous_invite_id IS NOT NULL THEN
    SELECT * INTO v_previous FROM private.rabota_staff_invitations
    WHERE id=p_previous_invite_id AND email=v_email AND accepted_at IS NULL FOR UPDATE;
    IF NOT FOUND OR EXISTS (
      SELECT FROM private.rabota_staff_invitations newer WHERE newer.previous_id=p_previous_invite_id
    ) THEN
      RAISE EXCEPTION 'Приглашение уже изменилось. Обновите список' USING ERRCODE = '40001';
    END IF;
  ELSE
    SELECT * INTO v_previous FROM private.rabota_staff_invitations
    WHERE email=v_email AND accepted_at IS NULL
    ORDER BY created_at DESC,id LIMIT 1 FOR UPDATE;
    IF FOUND AND v_previous.revoked_at IS NULL AND v_previous.expires_at > clock_timestamp() THEN
      RAISE EXCEPTION 'Для этого адреса уже есть действующее приглашение' USING ERRCODE = '23505';
    END IF;
  END IF;
  IF p_role='master' THEN
    PERFORM private.rabota_staff_master_alias(coalesce(v_intended_user_id,p_request_id),v_name,v_previous.id);
  END IF;
  IF v_previous.id IS NOT NULL AND v_previous.revoked_at IS NULL THEN
    UPDATE private.rabota_staff_invitations SET revoked_at=clock_timestamp() WHERE id=v_previous.id;
    INSERT INTO private.rabota_staff_audit(member_user_id,invitation_id,actor_id,action,changes)
    VALUES (v_previous.intended_user_id,v_previous.id,v_actor,'invitation_revoked','{"reason":"reissued"}');
  END IF;
  INSERT INTO private.rabota_staff_invitations (
    id,token_hash,email,full_name,phone,role,hidden_modules,shown_modules,previous_id,intended_user_id,created_by
  ) VALUES (p_request_id,v_hash,v_email,v_name,v_phone,p_role,p_hidden_modules,p_shown_modules,
    v_previous.id,v_intended_user_id,v_actor) RETURNING * INTO v_invitation;
  INSERT INTO private.rabota_staff_audit(member_user_id,invitation_id,actor_id,action,changes)
  VALUES (v_intended_user_id,v_invitation.id,v_actor,'invitation_created',jsonb_build_object(
    'role',p_role,'hidden_modules',p_hidden_modules,'shown_modules',p_shown_modules,'expires_at',v_invitation.expires_at
  ));
  RETURN private.rabota_staff_invitation_json(v_invitation);
END;
$$;

CREATE FUNCTION private.rabota_staff_revoke_invite(p_invite_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_invitation private.rabota_staff_invitations%rowtype;
  v_email text;
BEGIN
  PERFORM private.rabota_staff_require_owner();
  SELECT email INTO v_email FROM private.rabota_staff_invitations WHERE id=p_invite_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Приглашение не найдено' USING ERRCODE = 'P0002';
  END IF;
  PERFORM private.rabota_staff_lock_email(v_email);
  SELECT * INTO v_invitation FROM private.rabota_staff_invitations WHERE id=p_invite_id FOR UPDATE;
  IF v_invitation.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Приглашение уже принято. Управляйте доступом в карточке сотрудника' USING ERRCODE = '40001';
  END IF;
  IF v_invitation.revoked_at IS NULL THEN
    UPDATE private.rabota_staff_invitations SET revoked_at=clock_timestamp() WHERE id=p_invite_id;
    INSERT INTO private.rabota_staff_audit(member_user_id,invitation_id,actor_id,action)
    VALUES (v_invitation.intended_user_id,p_invite_id,auth.uid(),'invitation_revoked');
  END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION private.rabota_staff_accept_invite(p_token text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_email text;
  v_verified_email text;
  v_invitation private.rabota_staff_invitations%rowtype;
  v_member public.rabota_members%rowtype;
  v_is_new boolean;
  v_alias text := '';
  v_hash bytea;
  v_activated_at timestamptz;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Войдите в подтверждённый аккаунт' USING ERRCODE = '42501';
  END IF;
  IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Приглашение недействительно, истекло или уже использовано' USING ERRCODE = '22023';
  END IF;
  v_hash := sha256(convert_to(p_token,'UTF8'));
  SELECT email INTO v_email FROM private.rabota_staff_invitations WHERE token_hash=v_hash;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Приглашение недействительно, истекло или уже использовано' USING ERRCODE = '22023';
  END IF;
  PERFORM private.rabota_staff_lock_email(v_email);
  SELECT * INTO v_invitation FROM private.rabota_staff_invitations
  WHERE token_hash=v_hash AND accepted_at IS NULL AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND OR v_invitation.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Приглашение недействительно, истекло или уже использовано' USING ERRCODE = '22023';
  END IF;
  SELECT lower(btrim(u.email)) INTO v_verified_email FROM auth.users u
  WHERE u.id=v_actor AND u.email_confirmed_at IS NOT NULL FOR SHARE;
  IF v_verified_email IS DISTINCT FROM v_email OR
    (v_invitation.intended_user_id IS NOT NULL AND v_invitation.intended_user_id<>v_actor) OR
    EXISTS (SELECT FROM auth.users u WHERE u.id<>v_actor AND u.email_confirmed_at IS NOT NULL
      AND lower(btrim(u.email))=v_email) THEN
    RAISE EXCEPTION 'Войдите с подтверждённой электронной почтой, указанной в приглашении' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_member FROM public.rabota_members WHERE user_id=v_actor FOR UPDATE;
  v_is_new := NOT FOUND;
  IF NOT v_is_new AND (v_member.role='owner' OR private.rabota_staff_status(v_member)<>'pending') THEN
    RAISE EXCEPTION 'Аккаунт уже связан с CRM. Обратитесь к владельцу' USING ERRCODE = '42501';
  END IF;
  IF v_invitation.role='master' THEN
    v_alias := private.rabota_staff_master_alias(v_actor,v_invitation.full_name,v_invitation.id);
  END IF;
  v_activated_at := clock_timestamp();
  IF v_is_new THEN
    INSERT INTO public.rabota_members(user_id,role,active,master_name,email,full_name,phone,activated_at)
    VALUES (v_actor,v_invitation.role,true,v_alias,v_email,v_invitation.full_name,v_invitation.phone,v_activated_at)
    RETURNING * INTO v_member;
    INSERT INTO private.rabota_staff_audit(member_user_id,invitation_id,actor_id,action)
    VALUES (v_actor,v_invitation.id,v_invitation.created_by,'created');
  ELSE
    UPDATE public.rabota_members SET role=v_invitation.role,active=true,master_name=v_alias,
      email=v_email,full_name=v_invitation.full_name,phone=v_invitation.phone,
      activated_at=v_activated_at,staff_revision=staff_revision+1
    WHERE user_id=v_actor RETURNING * INTO v_member;
  END IF;
  INSERT INTO public.rabota_module_visibility(user_id,hidden_modules,shown_modules)
  VALUES (v_actor,v_invitation.hidden_modules,v_invitation.shown_modules)
  ON CONFLICT (user_id) DO UPDATE SET hidden_modules=EXCLUDED.hidden_modules,shown_modules=EXCLUDED.shown_modules;
  UPDATE private.rabota_staff_invitations SET accepted_at=v_activated_at,accepted_by=v_actor WHERE id=v_invitation.id;
  INSERT INTO private.rabota_staff_audit(member_user_id,invitation_id,actor_id,action,changes)
  VALUES (v_actor,v_invitation.id,v_actor,'activated',jsonb_build_object('role',v_member.role,
    'hidden_modules',v_invitation.hidden_modules,'shown_modules',v_invitation.shown_modules));
  RETURN jsonb_build_object('user_id',v_actor,'role',v_member.role,'active',true,'master_name',v_member.master_name);
END;
$$;

CREATE FUNCTION private.rabota_staff_update(p_user_id uuid, p_action text, p_revision integer, p_request_id uuid,
  p_full_name text, p_phone text, p_role text, p_hidden_modules text[], p_shown_modules text[])
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_member public.rabota_members%rowtype;
  v_prior public.rabota_members%rowtype;
  v_visibility public.rabota_module_visibility%rowtype;
  v_request private.rabota_staff_audit%rowtype;
  v_previous_status text;
  v_fingerprint bytea;
  v_name text := nullif(btrim(p_full_name),'');
  v_phone text := btrim(p_phone);
  v_email text;
  v_hidden text[] := p_hidden_modules;
  v_shown text[] := p_shown_modules;
  v_changes jsonb;
  v_event text;
BEGIN
  PERFORM private.rabota_staff_require_owner();
  IF p_user_id IS NULL OR p_user_id=v_actor OR p_revision IS NULL OR p_request_id IS NULL
    OR p_action IS NULL OR p_action NOT IN ('profile','permissions','role','block','restore','archive','approve') THEN
    RAISE EXCEPTION 'Некорректное изменение сотрудника' USING ERRCODE = '22023';
  END IF;
  IF p_action='approve' THEN
    SELECT lower(btrim(u.email)) INTO v_email FROM auth.users u WHERE u.id=p_user_id AND u.email_confirmed_at IS NOT NULL;
    IF coalesce(v_email,'')='' THEN
      RAISE EXCEPTION 'Сотрудник должен подтвердить электронную почту' USING ERRCODE = '42501';
    END IF;
    PERFORM private.rabota_staff_lock_email(v_email);
    PERFORM FROM auth.users u
    WHERE u.id=p_user_id AND u.email_confirmed_at IS NOT NULL AND lower(btrim(u.email))=v_email FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Данные учётной записи изменились. Обновите список' USING ERRCODE = '40001';
    END IF;
  END IF;
  SELECT * INTO v_member FROM public.rabota_members WHERE user_id=p_user_id AND role<>'owner' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Сотрудник не найден' USING ERRCODE = 'P0002';
  END IF;
  v_fingerprint := sha256(convert_to(jsonb_build_array(p_action,p_revision,v_name,v_phone,p_role,v_hidden,v_shown)::text,'UTF8'));
  SELECT * INTO v_request FROM private.rabota_staff_audit WHERE request_id=p_request_id;
  IF FOUND THEN
    IF ROW(v_request.member_user_id,v_request.actor_id,v_request.request_fingerprint)
      IS DISTINCT FROM ROW(p_user_id,v_actor,v_fingerprint) THEN
      RAISE EXCEPTION 'Идентификатор уже использован для другого изменения' USING ERRCODE = '23505';
    END IF;
    RETURN private.rabota_staff_detail(p_user_id);
  END IF;
  IF p_revision <> v_member.staff_revision THEN
    RAISE EXCEPTION 'Карточка сотрудника обновилась. Загрузите текущие данные' USING ERRCODE = '40001';
  END IF;
  v_prior := v_member;
  v_previous_status := private.rabota_staff_status(v_prior);
  SELECT * INTO v_visibility FROM public.rabota_module_visibility WHERE user_id=p_user_id;
  CASE p_action
    WHEN 'profile' THEN
      v_phone := coalesce(v_phone,'');
      PERFORM private.rabota_staff_validate_profile(v_name,v_phone,false);
      v_member.full_name := v_name;
      v_member.phone := v_phone;
      v_event := 'profile_changed';
      v_changes := jsonb_build_object('fields',array_remove(ARRAY[
        CASE WHEN v_member.full_name IS DISTINCT FROM v_prior.full_name THEN 'full_name' END,
        CASE WHEN v_member.phone IS DISTINCT FROM v_prior.phone THEN 'phone' END
      ],NULL));
    WHEN 'permissions' THEN
      IF v_previous_status='pending' OR v_member.activated_at IS NULL THEN
        RAISE EXCEPTION 'Сначала подтвердите доступ сотрудника' USING ERRCODE = '22023';
      END IF;
      v_event := 'permissions_changed';
    WHEN 'role' THEN
      IF v_previous_status='pending' OR v_member.activated_at IS NULL THEN
        RAISE EXCEPTION 'Сначала подтвердите доступ сотрудника' USING ERRCODE = '22023';
      END IF;
      PERFORM private.rabota_staff_validate_role(p_role);
      v_member.role := p_role;
      IF p_role='master' AND v_member.role IS DISTINCT FROM v_prior.role THEN
        v_member.master_name := private.rabota_staff_master_alias(p_user_id,
          coalesce(nullif(btrim(v_prior.master_name),''),v_name,v_prior.full_name));
      END IF;
      IF v_hidden IS NULL AND v_shown IS NULL THEN
        v_hidden := ARRAY(SELECT key FROM unnest(v_visibility.hidden_modules) key
          WHERE key=ANY(private.rabota_staff_allowed_modules(p_role,false)));
        v_shown := ARRAY(SELECT key FROM unnest(v_visibility.shown_modules) key
          WHERE key=ANY(private.rabota_staff_allowed_modules(p_role,true)));
      END IF;
      v_event := 'role_changed';
      v_changes := jsonb_build_object('previous_role',v_prior.role,'role',p_role);
    WHEN 'block' THEN
      IF v_previous_status <> 'active' THEN
        RAISE EXCEPTION 'Заблокировать можно активного сотрудника' USING ERRCODE = '22023';
      END IF;
      v_member.active := false;
      v_member.blocked_at := clock_timestamp();
      v_event := 'blocked';
    WHEN 'restore' THEN
      IF v_previous_status NOT IN ('blocked','archived') THEN
        RAISE EXCEPTION 'Доступ уже не ограничен' USING ERRCODE = '22023';
      END IF;
      IF v_member.role='master' AND v_member.activated_at IS NOT NULL AND btrim(v_prior.master_name) <> '' THEN
        v_member.master_name := private.rabota_staff_master_alias(p_user_id,
          v_prior.master_name);
      END IF;
      v_member.active := v_member.activated_at IS NOT NULL;
      v_member.blocked_at := NULL;
      v_member.archived_at := NULL;
      v_event := 'restored';
    WHEN 'archive' THEN
      IF v_previous_status='archived' THEN
        RAISE EXCEPTION 'Сотрудник уже в архиве' USING ERRCODE = '22023';
      END IF;
      v_member.active := false;
      v_member.archived_at := clock_timestamp();
      v_event := 'archived';
    WHEN 'approve' THEN
      IF v_previous_status<>'pending' THEN
        RAISE EXCEPTION 'Для этого аккаунта нет нового запроса на доступ' USING ERRCODE = '22023';
      END IF;
      PERFORM private.rabota_staff_validate_role(p_role);
      v_name := coalesce(v_name,v_member.full_name);
      v_phone := coalesce(v_phone,v_member.phone,'');
      PERFORM private.rabota_staff_validate_profile(v_name,v_phone,false);
      v_member.role := p_role;
      v_member.full_name := v_name;
      v_member.phone := v_phone;
      v_member.active := true;
      v_member.activated_at := clock_timestamp();
      v_member.email := v_email;
      IF v_hidden IS NULL AND v_shown IS NULL THEN
        v_hidden := ARRAY[]::text[];
        v_shown := ARRAY[]::text[];
      END IF;
      WITH revoked AS (
        UPDATE private.rabota_staff_invitations SET revoked_at=clock_timestamp()
        WHERE email=v_email AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id
      )
      INSERT INTO private.rabota_staff_audit(member_user_id,invitation_id,actor_id,action,changes)
      SELECT p_user_id,id,v_actor,'invitation_revoked','{"reason":"request_approved"}' FROM revoked;
      v_member.master_name := CASE WHEN p_role='master' THEN private.rabota_staff_master_alias(p_user_id,v_name) ELSE '' END;
      v_event := 'activated';
      v_changes := jsonb_build_object('role',p_role,'source','request');
  END CASE;
  IF p_action IN ('role','permissions','approve') THEN
    PERFORM private.rabota_staff_validate_modules(v_member.role,v_hidden,v_shown);
    INSERT INTO public.rabota_module_visibility (user_id,hidden_modules,shown_modules)
    VALUES (p_user_id,v_hidden,v_shown)
    ON CONFLICT (user_id) DO UPDATE SET hidden_modules=EXCLUDED.hidden_modules,shown_modules=EXCLUDED.shown_modules
    WHERE ROW(rabota_module_visibility.hidden_modules,rabota_module_visibility.shown_modules)
      IS DISTINCT FROM ROW(EXCLUDED.hidden_modules,EXCLUDED.shown_modules);
    IF ROW(coalesce(v_visibility.hidden_modules,ARRAY[]::text[]),coalesce(v_visibility.shown_modules,ARRAY[]::text[]))
      IS DISTINCT FROM ROW(v_hidden,v_shown) THEN
      IF p_action='role' THEN
        INSERT INTO private.rabota_staff_audit(member_user_id,actor_id,action,changes)
        VALUES (p_user_id,v_actor,'permissions_changed',jsonb_build_object(
          'hidden_modules',v_hidden,'shown_modules',v_shown,'source','role_change'));
      END IF;
      v_changes := coalesce(v_changes,'{}'::jsonb) ||
        jsonb_build_object('hidden_modules',v_hidden,'shown_modules',v_shown);
    END IF;
  END IF;
  UPDATE public.rabota_members SET role=v_member.role,active=v_member.active,master_name=v_member.master_name,email=v_member.email,
    full_name=v_member.full_name,phone=v_member.phone,activated_at=v_member.activated_at,
    blocked_at=v_member.blocked_at,archived_at=v_member.archived_at,staff_revision=staff_revision+1
  WHERE user_id=p_user_id RETURNING * INTO v_member;
  INSERT INTO private.rabota_staff_audit(member_user_id,actor_id,action,changes,request_id,request_fingerprint)
  VALUES (p_user_id,v_actor,v_event,coalesce(v_changes,'{}'::jsonb) || jsonb_build_object(
    'previous_status',v_previous_status,'status',private.rabota_staff_status(v_member)),p_request_id,v_fingerprint);
  RETURN private.rabota_staff_detail(p_user_id);
END;
$$;

-- Keep the existing confirmed-email access request and legacy owner actions.
-- Account activation always uses the same lifecycle and audit implementation.
CREATE FUNCTION private.rabota_staff_request_access()
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_email text;
  v_member public.rabota_members%rowtype;
BEGIN
  SELECT lower(btrim(u.email)) INTO v_email FROM auth.users u WHERE u.id=v_user_id AND email_confirmed_at IS NOT NULL;
  IF coalesce(v_email,'')='' THEN
    RAISE EXCEPTION 'Сначала подтвердите электронную почту' USING ERRCODE = '42501';
  END IF;
  PERFORM private.rabota_staff_lock_email(v_email);
  SELECT * INTO v_member FROM public.rabota_members WHERE user_id=v_user_id FOR UPDATE;
  IF FOUND THEN
    IF private.rabota_staff_status(v_member) IN ('blocked','archived') THEN
      RAISE EXCEPTION 'Доступ отключён. Обратитесь к владельцу' USING ERRCODE = '42501';
    END IF;
    RETURN true;
  END IF;
  INSERT INTO public.rabota_members(user_id,role,active,master_name,email)
  SELECT u.id,'master',false,'',v_email
  FROM auth.users u WHERE u.id=v_user_id AND u.email_confirmed_at IS NOT NULL AND lower(btrim(u.email))=v_email;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Данные учётной записи изменились. Войдите снова' USING ERRCODE = '40001';
  END IF;
  INSERT INTO private.rabota_staff_audit(member_user_id,actor_id,action,changes)
  VALUES (v_user_id,v_user_id,'created','{"source":"request"}');
  RETURN true;
END;
$$;

CREATE FUNCTION private.rabota_staff_approve_legacy_master(p_user_id uuid, p_master_name text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_revision integer;
BEGIN
  PERFORM private.rabota_staff_require_owner();
  SELECT staff_revision INTO v_revision FROM public.rabota_members WHERE user_id=p_user_id AND role<>'owner';
  PERFORM private.rabota_staff_update(p_user_id,'approve',v_revision,gen_random_uuid(),p_master_name,NULL,'master',NULL,NULL);
  RETURN true;
END;
$$;

CREATE FUNCTION private.rabota_staff_provision_legacy_master(p_user_id uuid, p_master_name text, p_login text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_login text := lower(btrim(p_login));
  v_name text := btrim(p_master_name);
  v_email text;
  v_member public.rabota_members%rowtype;
BEGIN
  PERFORM private.rabota_staff_require_owner();
  PERFORM private.rabota_staff_validate_profile(v_name,'',false);
  IF v_login IS NULL OR v_login !~ '^[a-z][a-z0-9_]{2,23}$' THEN
    RAISE EXCEPTION 'Некорректный логин' USING ERRCODE = '22023';
  END IF;
  v_email := v_login || '@staff.rabota.invalid';
  PERFORM private.rabota_staff_lock_email(v_email);
  PERFORM FROM auth.users u WHERE u.id=p_user_id AND lower(u.email)=v_email AND u.email_confirmed_at IS NOT NULL FOR SHARE;
  IF NOT FOUND OR p_user_id=auth.uid() THEN
    RAISE EXCEPTION 'Учётная запись мастера не подтверждена системой' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_member FROM public.rabota_members WHERE user_id=p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.rabota_members(user_id,role,active,master_name,email)
    VALUES (p_user_id,'master',false,'',v_email)
    RETURNING * INTO v_member;
    INSERT INTO private.rabota_staff_audit(member_user_id,actor_id,action,changes)
    VALUES (p_user_id,auth.uid(),'created','{"source":"legacy_provision"}');
  ELSIF v_member.active AND v_member.role='master' AND lower(btrim(v_member.master_name))=lower(v_name) THEN
    RETURN true;
  END IF;
  PERFORM private.rabota_staff_update(p_user_id,'approve',v_member.staff_revision,gen_random_uuid(),v_name,NULL,'master',NULL,NULL);
  RETURN true;
END;
$$;

-- Private definer entry points require authorization in their bodies. Public
-- invoker wrappers are the only endpoints exposed by the CRM Data API.
CREATE FUNCTION public.rabota_staff_list(p_offset integer DEFAULT 0, p_limit integer DEFAULT 200)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = ''
RETURN private.rabota_staff_list(p_offset,p_limit);
CREATE FUNCTION public.rabota_staff_detail(p_user_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = ''
RETURN private.rabota_staff_detail(p_user_id);
CREATE FUNCTION public.rabota_staff_invite(p_request_id uuid, p_token_hash text, p_full_name text,
  p_phone text, p_email text, p_role text, p_hidden_modules text[], p_shown_modules text[],
  p_previous_invite_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SET search_path = ''
RETURN private.rabota_staff_invite(p_request_id,p_token_hash,p_full_name,p_phone,p_email,p_role,
  p_hidden_modules,p_shown_modules,p_previous_invite_id);
CREATE FUNCTION public.rabota_staff_revoke_invite(p_invite_id uuid)
RETURNS boolean LANGUAGE sql SET search_path = ''
RETURN private.rabota_staff_revoke_invite(p_invite_id);
CREATE FUNCTION public.rabota_staff_accept_invite(p_token text)
RETURNS jsonb LANGUAGE sql SET search_path = ''
RETURN private.rabota_staff_accept_invite(p_token);
CREATE FUNCTION public.rabota_staff_update(p_user_id uuid, p_action text, p_revision integer, p_request_id uuid,
  p_full_name text DEFAULT NULL, p_phone text DEFAULT NULL, p_role text DEFAULT NULL,
  p_hidden_modules text[] DEFAULT NULL, p_shown_modules text[] DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SET search_path = ''
RETURN private.rabota_staff_update(p_user_id,p_action,p_revision,p_request_id,p_full_name,p_phone,p_role,p_hidden_modules,p_shown_modules);

CREATE OR REPLACE FUNCTION public.rabota_request_access()
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path = ''
RETURN private.rabota_staff_request_access();
CREATE OR REPLACE FUNCTION public.rabota_approve_master(p_user_id uuid,p_master_name text)
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path = ''
RETURN private.rabota_staff_approve_legacy_master(p_user_id,p_master_name);
CREATE OR REPLACE FUNCTION public.rabota_provision_master(p_user_id uuid,p_master_name text,p_login text)
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path = ''
RETURN private.rabota_staff_provision_legacy_master(p_user_id,p_master_name,p_login);

REVOKE ALL ON FUNCTION
  private.rabota_staff_require_owner(),
  private.rabota_staff_status(public.rabota_members),
  private.rabota_staff_allowed_modules(text,boolean),
  private.rabota_staff_validate_modules(text,text[],text[]),
  private.rabota_staff_validate_role(text),
  private.rabota_staff_validate_profile(text,text,boolean),
  private.rabota_staff_lock_email(text),
  private.rabota_staff_master_alias(uuid,text,uuid),
  private.rabota_staff_member_json(public.rabota_members,public.rabota_module_visibility,text),
  private.rabota_staff_invitation_json(private.rabota_staff_invitations)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  public.rabota_staff_list(integer,integer),private.rabota_staff_list(integer,integer),
  public.rabota_staff_detail(uuid),private.rabota_staff_detail(uuid),
  public.rabota_staff_invite(uuid,text,text,text,text,text,text[],text[],uuid),
  private.rabota_staff_invite(uuid,text,text,text,text,text,text[],text[],uuid),
  public.rabota_staff_revoke_invite(uuid),private.rabota_staff_revoke_invite(uuid),
  public.rabota_staff_accept_invite(text),private.rabota_staff_accept_invite(text),
  public.rabota_staff_update(uuid,text,integer,uuid,text,text,text,text[],text[]),
  private.rabota_staff_update(uuid,text,integer,uuid,text,text,text,text[],text[]),
  public.rabota_request_access(),private.rabota_staff_request_access(),
  public.rabota_approve_master(uuid,text),private.rabota_staff_approve_legacy_master(uuid,text),
  public.rabota_provision_master(uuid,text,text),private.rabota_staff_provision_legacy_master(uuid,text,text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.rabota_staff_list(integer,integer),private.rabota_staff_list(integer,integer),
  public.rabota_staff_detail(uuid),private.rabota_staff_detail(uuid),
  public.rabota_staff_invite(uuid,text,text,text,text,text,text[],text[],uuid),
  private.rabota_staff_invite(uuid,text,text,text,text,text,text[],text[],uuid),
  public.rabota_staff_revoke_invite(uuid),private.rabota_staff_revoke_invite(uuid),
  public.rabota_staff_accept_invite(text),private.rabota_staff_accept_invite(text),
  public.rabota_staff_update(uuid,text,integer,uuid,text,text,text,text[],text[]),
  private.rabota_staff_update(uuid,text,integer,uuid,text,text,text,text[],text[]),
  public.rabota_request_access(),private.rabota_staff_request_access(),
  public.rabota_approve_master(uuid,text),private.rabota_staff_approve_legacy_master(uuid,text),
  public.rabota_provision_master(uuid,text,text),private.rabota_staff_provision_legacy_master(uuid,text,text)
TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
