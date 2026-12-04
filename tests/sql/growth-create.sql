\ir ../../sql/20261204105100_rabota_growth_create.sql

BEGIN;
SET LOCAL ROLE authenticated;
DO $owner$
DECLARE
  year_id uuid := '64000000-0000-4000-8000-000000000001';
  month_id uuid := '64000000-0000-4000-8000-000000000002';
  week_id uuid := '64000000-0000-4000-8000-000000000003';
  day_id uuid := '64000000-0000-4000-8000-000000000004';
  misc_id uuid := '64000000-0000-4000-8000-000000000005';
  receipt jsonb;
  other_owner_task uuid;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000009', true);
  SELECT id INTO STRICT other_owner_task FROM public.rabota_growth_plan WHERE title = 'Another owner task';
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
  receipt := public.rabota_growth_create_item_v1(year_id, 'year', 'Test annual goal', 'Annual details', '2032-05-01', NULL, 300000.01);
  IF receipt->>'start_on' <> '2032-01-01' OR receipt->>'end_on' <> '2032-12-31'
    OR (receipt->>'target_rub')::numeric <> 300000.01 OR receipt->>'owner_id' <> auth.uid()::text THEN
    RAISE EXCEPTION 'Annual goal period, amount or owner is incorrect';
  END IF;
  IF receipt IS DISTINCT FROM public.rabota_growth_create_item_v1(year_id, 'year', 'Test annual goal', 'Annual details', '2032-05-01', NULL, 300000.01) THEN
    RAISE EXCEPTION 'Identical retry did not return the same receipt';
  END IF;
  PERFORM public.rabota_growth_create_item_v1(month_id, 'month', 'Test February goal', '', '2032-02-04', year_id, NULL);
  receipt := public.rabota_growth_create_item_v1(week_id, 'week', 'Test crossing week', '', '2032-02-01', month_id, NULL);
  IF receipt->>'parent_id' <> month_id::text OR receipt->>'start_on' <> '2032-01-26' OR receipt->>'end_on' <> '2032-02-01' THEN
    RAISE EXCEPTION 'Week bounds or parent are incorrect';
  END IF;
  PERFORM public.rabota_growth_create_item_v1(day_id, 'day', 'Test daily task', '', '2032-02-01', week_id, NULL);
  IF (SELECT count(*) FROM public.rabota_growth_plan) <> 5 THEN
    RAISE EXCEPTION 'Duplicate, hidden or lost growth records';
  END IF;
  BEGIN
    PERFORM public.rabota_growth_create_item_v1(year_id, 'year', 'Changed retry', '', '2032-05-01', NULL, NULL);
    RAISE EXCEPTION 'Mismatched retry unexpectedly wrote a task';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_growth_create_item_v1(misc_id, 'day', 'Invalid private parent', '', '2027-01-01', other_owner_task, NULL);
    RAISE EXCEPTION 'Foreign owner link was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_growth_create_item_v1(misc_id, 'week', 'Invalid period link', '', '2032-09-10', month_id, NULL);
    RAISE EXCEPTION 'Unrelated periods were accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    INSERT INTO public.rabota_growth_plan (kind,title,start_on,end_on) VALUES ('day','Direct bypass','2032-01-01','2032-01-01');
    RAISE EXCEPTION 'Direct SQL insert was accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $owner$;

DO $restricted$
DECLARE
  actor text;
BEGIN
  FOREACH actor IN ARRAY ARRAY[
    '00000000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000003',
    '00000000-0000-4000-8000-000000000010',
    ''
  ] LOOP
    PERFORM set_config('request.jwt.claim.sub', actor, true);
    BEGIN
      PERFORM public.rabota_growth_create_item_v1('64000000-0000-4000-8000-000000000009', 'year', 'Forbidden', '', '2032-01-01', NULL, NULL);
      RAISE EXCEPTION 'Growth write accepted for restricted actor %', actor;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END $restricted$;
SET LOCAL ROLE anon;
DO $anonymous$
BEGIN
  IF has_function_privilege(current_user, 'public.rabota_growth_create_item_v1(uuid,text,text,text,date,uuid,numeric)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Anonymous growth execution granted';
  END IF;
END $anonymous$;
ROLLBACK;
SELECT 'PASS: owner-only growth creation, hierarchy validation and idempotent retry' AS outcome;
