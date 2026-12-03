-- Loaded by module-permissions.sql on the isolated cluster.
\ir ../../sql/20261203225100_rabota_module_visibility.sql

BEGIN;
SET LOCAL ROLE authenticated;
DO $owner$
DECLARE
  manager_id constant uuid := '00000000-0000-4000-8000-000000000002';
  master_id constant uuid := '00000000-0000-4000-8000-000000000003';
  owner_id constant uuid := '00000000-0000-4000-8000-000000000001';
  pending_id constant uuid := '00000000-0000-4000-8000-000000000005';
  new_revision integer;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', owner_id::text, true);
  IF EXISTS (SELECT 1 FROM public.rabota_module_visibility) THEN
    RAISE EXCEPTION 'Existing employees should start without preference records';
  END IF;

  INSERT INTO public.rabota_module_visibility (user_id, hidden_modules)
  VALUES (manager_id, ARRAY['leads']), (master_id, ARRAY['orders', 'payments', 'reports', 'settings']);
  IF (SELECT count(*) FROM public.rabota_module_visibility WHERE revision=1) <> 2 THEN
    RAISE EXCEPTION 'Owner cannot read both employees at initial revision';
  END IF;

  UPDATE public.rabota_module_visibility SET hidden_modules=ARRAY['leads','clients']
  WHERE user_id=manager_id AND revision=1 RETURNING revision INTO new_revision;
  IF new_revision IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Expected successful versioned update';
  END IF;
  UPDATE public.rabota_module_visibility SET hidden_modules=ARRAY[]::text[]
  WHERE user_id=manager_id AND revision=1;
  IF FOUND THEN RAISE EXCEPTION 'A stale version overwrote newer preferences'; END IF;

  BEGIN
    INSERT INTO public.rabota_module_visibility (user_id,hidden_modules) VALUES (manager_id,ARRAY['orders']);
    RAISE EXCEPTION 'A competing insert replaced saved preferences';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.rabota_module_visibility SET hidden_modules=ARRAY['payments'] WHERE user_id=manager_id;
    RAISE EXCEPTION 'Owner hid a module unavailable to the manager';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.rabota_module_visibility SET revision=1 WHERE user_id=manager_id;
    RAISE EXCEPTION 'Owner overwrote the preference revision explicitly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.rabota_module_visibility (user_id) VALUES (owner_id);
    RAISE EXCEPTION 'Owner should not receive visibility overrides';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.rabota_module_visibility (user_id) VALUES (pending_id);
    RAISE EXCEPTION 'Pending account should not receive visibility overrides';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $owner$;

DO $employee$
DECLARE
  manager_id constant uuid := '00000000-0000-4000-8000-000000000002';
  master_id constant uuid := '00000000-0000-4000-8000-000000000003';
  other_master_id constant uuid := '00000000-0000-4000-8000-000000000004';
  inactive_owner_id constant uuid := '00000000-0000-4000-8000-000000000010';
  actor_id uuid;
BEGIN
  FOREACH actor_id IN ARRAY ARRAY[manager_id, master_id] LOOP
    PERFORM set_config('request.jwt.claim.sub', actor_id::text, true);
    IF (SELECT array_agg(user_id) FROM public.rabota_module_visibility) IS DISTINCT FROM ARRAY[actor_id] THEN
      RAISE EXCEPTION 'Employee % should read only their own preferences', actor_id;
    END IF;
    UPDATE public.rabota_module_visibility SET hidden_modules=ARRAY[]::text[] WHERE user_id=actor_id;
    IF FOUND THEN RAISE EXCEPTION 'Employee changed their own preferences'; END IF;
    BEGIN
      INSERT INTO public.rabota_module_visibility (user_id) VALUES (other_master_id);
      RAISE EXCEPTION 'Employee created preferences for someone else';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  PERFORM set_config('request.jwt.claim.sub', inactive_owner_id::text, true);
  IF EXISTS (SELECT 1 FROM public.rabota_module_visibility) THEN
    RAISE EXCEPTION 'Deactivated owner can read employees’ preferences';
  END IF;
END $employee$;

RESET ROLE;
UPDATE public.rabota_members SET active=false WHERE user_id='00000000-0000-4000-8000-000000000003';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000003', true);
DO $inactive$
BEGIN
  IF EXISTS (SELECT 1 FROM public.rabota_module_visibility) THEN
    RAISE EXCEPTION 'Deactivated employee can read preferences';
  END IF;
END $inactive$;

SET LOCAL ROLE anon;
DO $anonymous$
BEGIN
  BEGIN
    PERFORM 1 FROM public.rabota_module_visibility;
    RAISE EXCEPTION 'Anonymous user can read visibility preferences';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $anonymous$;
ROLLBACK;

SELECT 'PASS: owner-only versioned writes and employee visibility preference RLS' AS outcome;
