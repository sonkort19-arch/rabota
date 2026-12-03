-- Loaded after module-visibility.sql on the isolated cluster.
INSERT INTO public.rabota_module_visibility (user_id, hidden_modules, revision)
VALUES ('00000000-0000-4000-8000-000000000002', ARRAY['leads'], 4);

\ir ../../sql/20261203231548_rabota_optional_module_visibility.sql

BEGIN;
SET LOCAL ROLE authenticated;
DO $owner$
DECLARE
  manager_id constant uuid := '00000000-0000-4000-8000-000000000002';
  master_id constant uuid := '00000000-0000-4000-8000-000000000003';
  owner_id constant uuid := '00000000-0000-4000-8000-000000000001';
  new_revision integer;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', owner_id::text, true);
  IF NOT EXISTS (
    SELECT 1 FROM public.rabota_module_visibility
    WHERE user_id=manager_id AND revision=4 AND hidden_modules=ARRAY['leads'] AND shown_modules=ARRAY[]::text[]
  ) THEN RAISE EXCEPTION 'Existing visibility settings changed during migration'; END IF;

  UPDATE public.rabota_module_visibility
    SET hidden_modules=ARRAY['clients'], shown_modules=ARRAY['expenses', 'payments', 'reports', 'growth', 'ai']
    WHERE user_id=manager_id AND revision=4 RETURNING revision INTO new_revision;
  IF new_revision IS DISTINCT FROM 5 THEN
    RAISE EXCEPTION 'Expected both visibility preferences to share one revision';
  END IF;
  UPDATE public.rabota_module_visibility SET shown_modules=ARRAY[]::text[] WHERE user_id=manager_id AND revision=4;
  IF FOUND THEN RAISE EXCEPTION 'Stale update changed the optional modules'; END IF;

  INSERT INTO public.rabota_module_visibility (user_id, hidden_modules, shown_modules)
  VALUES (master_id, ARRAY['settings'], ARRAY['home', 'leads', 'clients', 'expenses', 'growth', 'ai']);
  BEGIN
    UPDATE public.rabota_module_visibility SET shown_modules=ARRAY['clients'] WHERE user_id=manager_id;
    RAISE EXCEPTION 'Manager default was accepted as an optional section';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.rabota_module_visibility SET shown_modules=ARRAY['payments'] WHERE user_id=master_id;
    RAISE EXCEPTION 'Master default was accepted as an optional section';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $owner$;

DO $employee$
DECLARE
  manager_id constant uuid := '00000000-0000-4000-8000-000000000002';
  master_id constant uuid := '00000000-0000-4000-8000-000000000003';
  actor_id uuid;
BEGIN
  FOREACH actor_id IN ARRAY ARRAY[manager_id, master_id] LOOP
    PERFORM set_config('request.jwt.claim.sub', actor_id::text, true);
    IF NOT EXISTS (
      SELECT 1 FROM public.rabota_module_visibility WHERE user_id=actor_id AND 'expenses'=ANY(shown_modules)
    ) OR EXISTS (SELECT 1 FROM public.rabota_module_visibility WHERE user_id<>actor_id) THEN
      RAISE EXCEPTION 'Employee % should read only their own updated preferences', actor_id;
    END IF;
    UPDATE public.rabota_module_visibility SET shown_modules=ARRAY[]::text[] WHERE user_id=actor_id;
    IF FOUND THEN RAISE EXCEPTION 'Employee changed their own optional modules'; END IF;
    IF EXISTS (SELECT 1 FROM public.rabota_finance_operations WHERE kind='expense')
      OR EXISTS (SELECT 1 FROM public.rabota_growth_plan) THEN
      RAISE EXCEPTION 'Optional section preference granted access to owner-only data';
    END IF;
  END LOOP;
END $employee$;
ROLLBACK;

SELECT 'PASS: optional modules preserve existing visibility, revision checks and staff data restrictions' AS outcome;
