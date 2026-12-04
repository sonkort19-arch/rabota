-- Loaded only on the synthetic payroll v3 cluster after ai-order-travel.sql.
\ir ../../sql/20261204100100_rabota_ai_settings.sql

BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
DO $owner$
DECLARE
  preview jsonb;
  saved jsonb;
  confirmation jsonb;
BEGIN
  saved := public.rabota_ai_settings_snapshot(true);
  IF saved IS DISTINCT FROM
    '{"revision":0,"instructions":"","allow_create":true,"allow_move":true,"history":[]}'::jsonb
  THEN RAISE EXCEPTION 'Default settings did not preserve existing behavior'; END IF;

  preview := public.rabota_ai_prepare_order_v3(
    'create', 'Test order with changed AI rule', '2026-12-31', '13:00', p_price=>10000);
  saved := public.rabota_ai_save_settings(0, '  Test instructions  ', false, true);
  IF saved->>'revision' <> '1' OR saved->>'instructions' <> 'Test instructions'
    OR saved->>'allow_create' <> 'false' OR jsonb_array_length(saved->'history') <> 1
  THEN RAISE EXCEPTION 'Configured rule was not returned after save: %', saved; END IF;

  BEGIN
    PERFORM public.rabota_ai_save_settings(0, '', true, true);
    RAISE EXCEPTION 'A stale version updated AI settings';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_ai_save_settings(1, repeat('x', 2001), false, false);
    RAISE EXCEPTION 'Accepted oversized instructions';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_ai_prepare_order_v3('create', 'Disabled order', '2026-12-31', '14:00');
    RAISE EXCEPTION 'Prepared a disabled AI action';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.rabota_ai_confirm_order_v2((preview->>'draft_id')::uuid,false);
    RAISE EXCEPTION 'Confirmed an earlier draft after disabling creation';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.rabota_orders WHERE name='Test order with changed AI rule') THEN
    RAISE EXCEPTION 'Rejected confirmation left a persisted order';
  END IF;

  PERFORM public.rabota_ai_prepare_order_v3('move','Move remains enabled','2026-12-31','16:00');
  saved := public.rabota_ai_save_settings(1, '', true, true);
  IF saved->>'revision' <> '2' OR jsonb_array_length(saved->'history') <> 2
    OR saved->'history'->1->>'instructions' <> 'Test instructions'
  THEN RAISE EXCEPTION 'Restoring the original rule did not preserve change history'; END IF;

  confirmation := public.rabota_ai_confirm_order_v2((preview->>'draft_id')::uuid,false);
  IF confirmation->>'ok' <> 'true' THEN RAISE EXCEPTION 'Restored rule did not permit confirmation'; END IF;
  IF (public.rabota_ai_save_settings(2, '', true, true)->>'revision')::int <> 2 THEN
    RAISE EXCEPTION 'Unchanged settings created an extra version';
  END IF;
  PERFORM public.rabota_ai_save_settings(2, '', false, false);
  confirmation := public.rabota_ai_confirm_order_v2((preview->>'draft_id')::uuid,false);
  IF confirmation->>'already_applied' <> 'true' THEN
    RAISE EXCEPTION 'Confirming an already applied draft did not return the existing order';
  END IF;
END
$owner$;

DO $employee$
DECLARE
  actor text;
BEGIN
  FOREACH actor IN ARRAY ARRAY[
    '00000000-0000-4000-8000-000000000002', -- manager
    '00000000-0000-4000-8000-000000000003', -- master
    '' -- no identity
  ] LOOP
    PERFORM set_config('request.jwt.claim.sub', actor, true);
    BEGIN
      PERFORM public.rabota_ai_settings_snapshot(true);
      RAISE EXCEPTION 'Restricted role read AI settings';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      PERFORM public.rabota_ai_save_settings(2, '', true, true);
      RAISE EXCEPTION 'Restricted role changed AI settings';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END
$employee$;

SET LOCAL ROLE anon;
DO $anon$
BEGIN
  BEGIN
    PERFORM public.rabota_ai_settings_snapshot();
    RAISE EXCEPTION 'Anonymous role read AI settings';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$anon$;
ROLLBACK;

SELECT 'PASS: versioned AI settings, unchanged defaults, transactional confirmation and role restrictions';
