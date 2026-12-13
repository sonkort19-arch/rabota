-- Shared reminder drafts cannot look up other masters' orders in the browser.
-- Include only the service name needed by the draft, never amounts or notes.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, public;

-- Check the deployed projection and reset rule before replacing their definitions.
DO $preflight$
BEGIN
  IF md5(pg_get_viewdef('private.rabota_reminder_orders'::regclass)) <> '8765540d716359b81d6443fdae2b1ffd'
    OR NOT EXISTS (SELECT FROM pg_trigger
      WHERE tgrelid='public.rabota_orders'::regclass AND tgname='rabota_reset_reminder'
        -- pg_restore flattens the nested OR from the row comparison.
        AND tgenabled='O' AND md5(pg_get_triggerdef(oid)) IN
          ('6a52532f5e1ad17a4d62837f695e3013','266f131a2558f25550cd17da091a381f'))
    OR NOT EXISTS (SELECT FROM pg_proc WHERE oid='private.rabota_reminders()'::regprocedure
      AND md5(prosrc)='3d95e9a968c0008bfcd333e50ab6c14f' AND prosecdef
      AND proowner=current_user::regrole::oid AND proconfig=ARRAY['search_path=""'])
    OR has_table_privilege('authenticated','private.rabota_reminder_orders','SELECT') THEN
    RAISE EXCEPTION 'Reminder definitions changed. Review before installing service drafts.';
  END IF;
END
$preflight$;

CREATE OR REPLACE VIEW private.rabota_reminder_orders WITH (security_invoker = true) AS
SELECT id, name, phone, appointment_time, coalesce(updated_at, created_at) AS version, service_type
FROM public.rabota_orders
WHERE appointment_date = (statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date + 1
  AND appointment_time IS NOT NULL AND status IN ('Записан', 'В работе');

-- A draft prepared for a different service no longer describes the appointment.
CREATE OR REPLACE TRIGGER rabota_reset_reminder
AFTER UPDATE OF appointment_date, appointment_time, status, service_type ON public.rabota_orders
FOR EACH ROW WHEN (
  (OLD.appointment_date, OLD.appointment_time, OLD.service_type)
    IS DISTINCT FROM (NEW.appointment_date, NEW.appointment_time, NEW.service_type)
  OR NEW.status IN ('Отменён', 'Выполнен')
) EXECUTE FUNCTION private.rabota_reset_reminder();

CREATE OR REPLACE FUNCTION private.rabota_reminders()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM private.rabota_require_reminder_access();
  RETURN (
    SELECT jsonb_build_object('total', count(*), 'pending', coalesce(
      jsonb_agg(jsonb_build_object(
        'id', o.id, 'name', o.name, 'phone', o.phone,
        'time', left(o.appointment_time::text, 5), 'version', o.version,
        'serviceType', o.service_type
      ) ORDER BY o.appointment_time, o.id) FILTER (WHERE h.order_id IS NULL), '[]'::jsonb))
    FROM private.rabota_reminder_orders o
    LEFT JOIN private.rabota_handled_reminders h ON h.order_id = o.id
  );
END;
$$;

COMMIT;
