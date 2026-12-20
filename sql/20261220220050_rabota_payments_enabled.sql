-- Advertise the workspace only after all contracts are installed.
BEGIN;
SET LOCAL search_path='';
DO $capability$
DECLARE
  body text:=pg_get_functiondef('private.rabota_access_v1(uuid)'::regprocedure);
  anchor constant text:='RETURN result;';
BEGIN
  IF position('payments_api' IN body)>0 OR position('portrait_api' IN body)=0
     OR cardinality(string_to_array(body,anchor))<>2 THEN
    RAISE EXCEPTION 'Проверьте версию доступа CRM';
  END IF;
  EXECUTE replace(body,anchor,
    $insert$result:=result||jsonb_build_object('payments_api',1);
  RETURN result;$insert$);
END $capability$;
NOTIFY pgrst,'reload schema';
COMMIT;
