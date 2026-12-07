-- Run only against an isolated database with the Vault extension installed.
\ir ../../sql/20261207060000_rabota_openai_connection.sql
BEGIN;
DO $privileges$
BEGIN
 IF has_function_privilege('authenticated','public.rabota_ai_connection_secret(uuid,text,text)','EXECUTE') OR
    has_function_privilege('anon','public.rabota_ai_connection_secret(uuid,text,text)','EXECUTE') OR
    has_function_privilege('anon','public.rabota_ai_connection_status()','EXECUTE') THEN
   RAISE EXCEPTION 'Untrusted role can access secret RPC';
 END IF;
 IF NOT has_function_privilege('service_role','public.rabota_ai_connection_secret(uuid,text,text)','EXECUTE') THEN
   RAISE EXCEPTION 'Missing server permission';
 END IF;
END
$privileges$;
ROLLBACK;
