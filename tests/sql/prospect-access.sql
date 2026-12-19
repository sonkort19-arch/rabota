BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
DO $$
BEGIN
  ASSERT public.rabota_prospect_read('{"action":"count"}') = '{"count":0}'::jsonb;
  ASSERT NOT has_function_privilege('authenticated','private.rabota_prospect_access(uuid)','EXECUTE');
END $$;
SET LOCAL request.jwt.claim.sub='00000000-0000-0000-0000-000000000002';
SELECT public.rabota_prospect_read('{"action":"count"}');
DO $$
BEGIN
  BEGIN
    INSERT INTO public.rabota_module_visibility(user_id,shown_modules)
    VALUES ('00000000-0000-0000-0000-000000000003',ARRAY['prospects']);
    RAISE EXCEPTION 'manager changed another employee permissions';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL request.jwt.claim.sub='00000000-0000-0000-0000-000000000003';
DO $$
BEGIN
  BEGIN
    PERFORM public.rabota_prospect_read('{"action":"count"}');
    RAISE EXCEPTION 'master enabled by default';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
INSERT INTO public.rabota_module_visibility(user_id,hidden_modules,shown_modules) VALUES
  ('00000000-0000-0000-0000-000000000002',ARRAY['prospects'],'{}'),
  ('00000000-0000-0000-0000-000000000003','{}',ARRAY['prospects'])
ON CONFLICT (user_id) DO UPDATE SET hidden_modules=excluded.hidden_modules, shown_modules=excluded.shown_modules;
SET LOCAL request.jwt.claim.sub='00000000-0000-0000-0000-000000000003';
SELECT public.rabota_prospect_read('{"action":"count"}');
DO $$
BEGIN
  FOR i IN 2..4 BY 2 LOOP
    PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000'||i,true);
    BEGIN
      PERFORM public.rabota_prospect_read('{"action":"list","tab":"all"}');
      RAISE EXCEPTION 'revoked manager or helper can read';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
END $$;
ROLLBACK;
