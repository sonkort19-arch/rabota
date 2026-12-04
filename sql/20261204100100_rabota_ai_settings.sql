-- Version AI preferences without changing prior chats, drafts or orders.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE private.rabota_ai_settings (
  revision integer PRIMARY KEY CHECK (revision > 0),
  instructions text NOT NULL CHECK (char_length(instructions) <= 2000),
  allow_create boolean NOT NULL,
  allow_move boolean NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by uuid NOT NULL
);
ALTER TABLE private.rabota_ai_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.rabota_ai_settings FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.rabota_ai_settings_snapshot(p_include_history boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  current_settings private.rabota_ai_settings%rowtype;
  history jsonb;
BEGIN
  IF private.rabota_my_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Настройки ИИ доступны только владельцу' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO current_settings
  FROM private.rabota_ai_settings ORDER BY revision DESC LIMIT 1;
  IF p_include_history THEN
    SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.revision DESC), '[]'::jsonb) INTO history
    FROM (SELECT * FROM private.rabota_ai_settings ORDER BY revision DESC LIMIT 30) AS s;
  END IF;
  RETURN jsonb_build_object(
    'revision', coalesce(current_settings.revision, 0),
    'instructions', coalesce(current_settings.instructions, ''),
    'allow_create', coalesce(current_settings.allow_create, true),
    'allow_move', coalesce(current_settings.allow_move, true),
    'history', history
  );
END;
$function$;

CREATE FUNCTION public.rabota_ai_save_settings(
  p_expected_revision integer,
  p_instructions text,
  p_allow_create boolean,
  p_allow_move boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  current_settings private.rabota_ai_settings%rowtype;
  normalized_instructions text := btrim(p_instructions);
BEGIN
  IF private.rabota_my_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Настройки ИИ доступны только владельцу' USING ERRCODE = '42501';
  END IF;
  IF p_expected_revision IS NULL OR p_expected_revision < 0 OR normalized_instructions IS NULL
    OR char_length(normalized_instructions) > 2000 OR p_allow_create IS NULL OR p_allow_move IS NULL
  THEN
    RAISE EXCEPTION 'Проверьте параметры настроек ИИ' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rabota_ai_settings'));
  SELECT * INTO current_settings
  FROM private.rabota_ai_settings ORDER BY revision DESC LIMIT 1;
  IF p_expected_revision <> coalesce(current_settings.revision, 0) THEN
    RAISE EXCEPTION 'Настройки ИИ уже изменились. Обновите раздел' USING ERRCODE = 'PT409';
  END IF;
  IF normalized_instructions IS DISTINCT FROM coalesce(current_settings.instructions, '')
    OR p_allow_create IS DISTINCT FROM coalesce(current_settings.allow_create, true)
    OR p_allow_move IS DISTINCT FROM coalesce(current_settings.allow_move, true)
  THEN
    INSERT INTO private.rabota_ai_settings (revision, instructions, allow_create, allow_move, changed_by)
    VALUES (p_expected_revision + 1, normalized_instructions, p_allow_create, p_allow_move, auth.uid());
  END IF;
  RETURN public.rabota_ai_settings_snapshot(true);
END;
$function$;

-- Deny disabled actions at draft preparation and confirmation, including the
-- existing RPC versions. A denied confirmation rolls back the full order write.
CREATE FUNCTION private.rabota_ai_guard_configured_action()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  allowed boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.state IS DISTINCT FROM 'applied' OR OLD.state = 'applied' THEN RETURN NEW; END IF;
  END IF;
  IF NEW.action IS NULL OR NEW.action NOT IN ('create', 'move') THEN
    RAISE EXCEPTION 'Неизвестное действие ИИ' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtext('rabota_ai_settings'));
  SELECT CASE NEW.action WHEN 'create' THEN allow_create WHEN 'move' THEN allow_move END INTO allowed
  FROM private.rabota_ai_settings ORDER BY revision DESC LIMIT 1;
  IF allowed IS FALSE THEN
    RAISE EXCEPTION 'Действие отключено в настройках ИИ' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.rabota_ai_settings_snapshot(boolean),
  public.rabota_ai_save_settings(integer, text, boolean, boolean),
  private.rabota_ai_guard_configured_action() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rabota_ai_settings_snapshot(boolean),
  public.rabota_ai_save_settings(integer, text, boolean, boolean) TO authenticated;

CREATE TRIGGER rabota_ai_guard_configured_action
  BEFORE INSERT OR UPDATE OF state ON public.rabota_ai_order_drafts
  FOR EACH ROW EXECUTE FUNCTION private.rabota_ai_guard_configured_action();

NOTIFY pgrst, 'reload schema';
COMMIT;

-- The previous application can use the existing RPCs. Keep persisted settings
-- and the draft guard during application rollback.
