-- Owner-managed OpenAI key; absence of a row preserves the old configuration.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
CREATE TABLE private.rabota_ai_connection (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 secret_id uuid,
 last4 text,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 changed_by uuid NOT NULL,
 CHECK ((secret_id IS NULL AND last4 IS NULL) OR
        (secret_id IS NOT NULL AND last4 IS NOT NULL AND char_length(last4)=4))
);
ALTER TABLE private.rabota_ai_connection ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_ai_connection FROM PUBLIC, anon, authenticated;
CREATE FUNCTION public.rabota_ai_connection_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE cfg private.rabota_ai_connection%rowtype;
BEGIN
 IF private.rabota_my_role() IS DISTINCT FROM 'owner' THEN
  RAISE EXCEPTION 'Доступ только владельцу' USING ERRCODE='42501';
 END IF;
 SELECT * INTO cfg FROM private.rabota_ai_connection WHERE singleton;
 RETURN jsonb_build_object('mode',CASE WHEN cfg.singleton IS NULL THEN 'legacy'
   WHEN cfg.secret_id IS NULL THEN 'disabled' ELSE 'vault' END,'last4',cfg.last4);
END;
$$;
-- Only a trusted backend may retrieve the plaintext; it authenticates the
-- actual user and rechecks membership here. Never grant this RPC to clients.
CREATE FUNCTION public.rabota_ai_connection_secret(p_actor uuid,p_action text,p_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE cfg private.rabota_ai_connection%rowtype;
 secret_value text;
 next_id uuid;
BEGIN
 IF p_actor IS NULL OR NOT EXISTS(SELECT 1 FROM public.rabota_members m
   WHERE m.user_id=p_actor AND m.role='owner' AND m.active IS TRUE) THEN
  RAISE EXCEPTION 'Доступ запрещён' USING ERRCODE='42501';
 END IF;
 IF p_action IS NULL OR p_action NOT IN ('read','save','remove') THEN
  RAISE EXCEPTION 'Неизвестная операция' USING ERRCODE='22023';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtext('rabota_ai_connection'));
 SELECT * INTO cfg FROM private.rabota_ai_connection WHERE singleton;
 IF p_action='read' THEN
  IF cfg.secret_id IS NULL THEN
   RETURN jsonb_build_object('mode',CASE WHEN cfg.singleton IS NULL THEN 'legacy' ELSE 'disabled' END);
  END IF;
  SELECT decrypted_secret INTO secret_value FROM vault.decrypted_secrets WHERE id=cfg.secret_id;
  IF secret_value IS NULL THEN RAISE EXCEPTION 'Хранилище ключа недоступно'; END IF;
  RETURN jsonb_build_object('mode','vault','key',secret_value);
 ELSIF p_action='save' THEN
  IF p_key IS NULL OR char_length(p_key) NOT BETWEEN 20 AND 512 OR
   p_key !~ '^sk-[A-Za-z0-9_-]+$' THEN
   RAISE EXCEPTION 'Некорректный формат ключа' USING ERRCODE='22023';
  END IF;
  IF cfg.secret_id IS NULL THEN next_id:=vault.create_secret(p_key);
  ELSE next_id:=cfg.secret_id; PERFORM vault.update_secret(next_id,p_key); END IF;
  INSERT INTO private.rabota_ai_connection(singleton,secret_id,last4,changed_by)
   VALUES(true,next_id,right(p_key,4),p_actor)
   ON CONFLICT(singleton) DO UPDATE SET secret_id=EXCLUDED.secret_id,last4=EXCLUDED.last4,
   changed_at=clock_timestamp(),changed_by=EXCLUDED.changed_by;
  RETURN jsonb_build_object('mode','vault','last4',right(p_key,4));
 ELSE
  IF cfg.secret_id IS NOT NULL THEN DELETE FROM vault.secrets WHERE id=cfg.secret_id; END IF;
  INSERT INTO private.rabota_ai_connection(singleton,secret_id,last4,changed_by)
   VALUES(true,NULL,NULL,p_actor)
   ON CONFLICT(singleton) DO UPDATE SET secret_id=NULL,last4=NULL,
   changed_at=clock_timestamp(),changed_by=EXCLUDED.changed_by;
  RETURN jsonb_build_object('mode','disabled','last4',NULL);
 END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.rabota_ai_connection_status() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rabota_ai_connection_status() TO authenticated;
REVOKE ALL ON FUNCTION public.rabota_ai_connection_secret(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rabota_ai_connection_secret(uuid,text,text) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
