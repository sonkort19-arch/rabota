-- One shared mark per appointment. Keep contacts and scheduling data only on
-- the order. Handling a reminder must not update the order or its revision.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE private.rabota_handled_reminders (
  order_id uuid PRIMARY KEY REFERENCES public.rabota_orders(id) ON DELETE CASCADE
);
ALTER TABLE private.rabota_handled_reminders ENABLE ROW LEVEL SECURITY;

-- Use the same eligibility rules for listing and marking. Legacy revisions
-- can be null until the first edit stamped by zz_rabota_orders_updated_at_revision.
CREATE VIEW private.rabota_reminder_orders WITH (security_invoker = true) AS
SELECT id, name, phone, appointment_time, coalesce(updated_at, created_at) AS version
FROM public.rabota_orders
WHERE appointment_date = (statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date + 1
  AND appointment_time IS NOT NULL AND status IN ('Записан', 'В работе');

REVOKE ALL ON private.rabota_handled_reminders, private.rabota_reminder_orders
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.rabota_reset_reminder()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  DELETE FROM private.rabota_handled_reminders WHERE order_id = OLD.id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.rabota_reset_reminder() FROM PUBLIC, anon, authenticated, service_role;

-- Covers ordinary edits and moves through any RPC, including A → B → A.
CREATE TRIGGER rabota_reset_reminder
AFTER UPDATE OF appointment_date, appointment_time, status ON public.rabota_orders
FOR EACH ROW WHEN (
  (OLD.appointment_date, OLD.appointment_time) IS DISTINCT FROM (NEW.appointment_date, NEW.appointment_time)
  OR NEW.status IN ('Отменён', 'Выполнен')
) EXECUTE FUNCTION private.rabota_reset_reminder();

-- A hidden orders or clients module alone does not remove access. Respect
-- a fully disabled menu, where leads no longer has a separate entry point.
CREATE FUNCTION private.rabota_require_reminder_access()
RETURNS void LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  employee_role text := private.rabota_my_role();
BEGIN
  IF employee_role = 'owner' THEN RETURN; END IF;
  IF coalesce(employee_role, '') NOT IN ('manager', 'master') OR EXISTS (
    SELECT FROM public.rabota_module_visibility v
    WHERE v.user_id = auth.uid()
      AND array_remove(private.rabota_staff_allowed_modules(employee_role, false), 'leads') <@ v.hidden_modules
      AND cardinality(array_remove(v.shown_modules, 'leads')) = 0
  ) THEN
    RAISE EXCEPTION 'Нет доступа к напоминаниям' USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.rabota_require_reminder_access() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.rabota_reminders()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM private.rabota_require_reminder_access();
  RETURN (
    SELECT jsonb_build_object('total', count(*), 'pending', coalesce(
      jsonb_agg(jsonb_build_object(
        'id', o.id, 'name', o.name, 'phone', o.phone,
        'time', left(o.appointment_time::text, 5), 'version', o.version
      ) ORDER BY o.appointment_time, o.id) FILTER (WHERE h.order_id IS NULL), '[]'::jsonb))
    FROM private.rabota_reminder_orders o
    LEFT JOIN private.rabota_handled_reminders h ON h.order_id = o.id
  );
END;
$$;

CREATE FUNCTION private.rabota_handle_reminder(p_order_id uuid, p_version timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s'
AS $$
BEGIN
  PERFORM private.rabota_require_reminder_access();
  -- Serialize with rescheduling. A delayed click cannot hide a new visit.
  PERFORM 1 FROM private.rabota_reminder_orders
    WHERE id = p_order_id AND version = p_version FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO private.rabota_handled_reminders(order_id) VALUES (p_order_id)
    ON CONFLICT (order_id) DO NOTHING;
  RETURN true;
END;
$$;

CREATE FUNCTION public.rabota_reminders()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
RETURN private.rabota_reminders();

CREATE FUNCTION public.rabota_handle_reminder(p_order_id uuid, p_version timestamptz)
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path = ''
RETURN private.rabota_handle_reminder(p_order_id, p_version);

REVOKE ALL ON FUNCTION
  private.rabota_reminders(), public.rabota_reminders(),
  private.rabota_handle_reminder(uuid,timestamptz), public.rabota_handle_reminder(uuid,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  private.rabota_reminders(), public.rabota_reminders(),
  private.rabota_handle_reminder(uuid,timestamptz), public.rabota_handle_reminder(uuid,timestamptz)
  TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- Roll back the shell first. Revoke the RPC grants to disable access while
-- preserving the marks and reset trigger for a later release.
