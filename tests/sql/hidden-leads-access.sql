-- Loaded after the original visibility and role fixtures on a disposable cluster.
\ir ../../sql/rabota_shared_leads_20261108.sql

INSERT INTO public.rabota_leads (name, phone, phone_normalized, created_by)
VALUES ('Synthetic lead', '+7 000 000 00 01', '70000000001', '00000000-0000-4000-8000-000000000001');

\ir ../../sql/20261204100000_rabota_hidden_leads_access.sql

BEGIN;
SET LOCAL ROLE authenticated;
DO $test$
DECLARE
  owner_id constant text := '00000000-0000-4000-8000-000000000001';
  manager_id constant text := '00000000-0000-4000-8000-000000000002';
  master_id constant text := '00000000-0000-4000-8000-000000000003';
  inactive_owner_id constant text := '00000000-0000-4000-8000-000000000010';
  actor_id text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', owner_id, true);
  IF (SELECT count(*) FROM public.rabota_leads) <> 1 THEN
    RAISE EXCEPTION 'Owner lost access to the existing lead';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.rabota_module_visibility
    WHERE user_id = manager_id::uuid AND hidden_modules = ARRAY['leads'] AND revision = 4
  ) THEN
    RAISE EXCEPTION 'Existing visibility was modified by the migration';
  END IF;
  INSERT INTO public.rabota_module_visibility (user_id, shown_modules)
  VALUES (master_id::uuid, ARRAY['leads']);

  FOREACH actor_id IN ARRAY ARRAY[manager_id, master_id, inactive_owner_id] LOOP
    PERFORM set_config('request.jwt.claim.sub', actor_id, true);
    IF EXISTS (SELECT 1 FROM public.rabota_leads) THEN
      RAISE EXCEPTION 'Restricted role could read the lead: %', actor_id;
    END IF;
    UPDATE public.rabota_leads SET notes = 'Restricted update';
    IF FOUND THEN RAISE EXCEPTION 'Restricted role could update the lead'; END IF;
    DELETE FROM public.rabota_leads;
    IF FOUND THEN RAISE EXCEPTION 'Restricted role could delete the lead'; END IF;
    BEGIN
      INSERT INTO public.rabota_leads (name, phone, phone_normalized)
      VALUES ('Restricted insert', '+7 000 000 00 02', '70000000002');
      RAISE EXCEPTION 'Restricted role could create a lead';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  PERFORM set_config('request.jwt.claim.sub', owner_id, true);
  UPDATE public.rabota_module_visibility SET hidden_modules = ARRAY[]::text[]
  WHERE user_id = manager_id::uuid;
  PERFORM set_config('request.jwt.claim.sub', manager_id, true);
  IF (SELECT count(*) FROM public.rabota_leads) <> 1 THEN
    RAISE EXCEPTION 'Manager did not regain access to the existing lead';
  END IF;
  INSERT INTO public.rabota_leads (name, phone, phone_normalized)
  VALUES ('Manager lead', '+7 000 000 00 02', '70000000002');
  UPDATE public.rabota_leads SET notes = 'Allowed' WHERE phone_normalized = '70000000002';
  IF NOT FOUND THEN RAISE EXCEPTION 'Manager could not update a lead'; END IF;
  DELETE FROM public.rabota_leads WHERE phone_normalized = '70000000002';
  IF NOT FOUND THEN RAISE EXCEPTION 'Manager could not delete a lead'; END IF;
END
$test$;

SET LOCAL ROLE anon;
DO $anonymous$
BEGIN
  BEGIN
    PERFORM 1 FROM public.rabota_leads;
    RAISE EXCEPTION 'Anonymous actor could read leads';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$anonymous$;
ROLLBACK;

SELECT 'PASS: hidden sales access, unchanged role grants and data preservation' AS outcome;

\ir order-lead-link-access.sql
