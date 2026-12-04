-- Authorize lead linkage before the existing order-to-lead booking trigger.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION private.rabota_order_lead_fk_cleanup(p_old_lead_id uuid, p_new_lead_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
RETURN pg_catalog.pg_trigger_depth() > 1
  AND p_old_lead_id IS NOT NULL AND p_new_lead_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.rabota_leads WHERE id = p_old_lead_id);

CREATE FUNCTION private.rabota_authorize_order_lead_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  actor_id uuid := auth.uid();
  actor_role text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.lead_id IS NULL THEN RETURN NEW; END IF;
  ELSIF NEW.lead_id IS NOT DISTINCT FROM OLD.lead_id
    OR private.rabota_order_lead_fk_cleanup(OLD.lead_id, NEW.lead_id) THEN
    RETURN NEW;
  END IF;

  actor_role := private.rabota_my_role();
  IF actor_id IS NULL OR coalesce(actor_role, '') NOT IN ('owner', 'manager') OR (
    actor_role = 'manager' AND EXISTS (
      SELECT 1
      FROM public.rabota_module_visibility AS visibility
      WHERE visibility.user_id = actor_id
        AND 'leads' = ANY(visibility.hidden_modules)
    )
  ) THEN
    RAISE EXCEPTION 'Нет доступа к привязке заказа к лиду' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.rabota_authorize_order_lead_link(),
  private.rabota_order_lead_fk_cleanup(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE TRIGGER rabota_authorize_order_lead_link
  BEFORE INSERT OR UPDATE OF lead_id ON public.rabota_orders
  FOR EACH ROW EXECUTE FUNCTION private.rabota_authorize_order_lead_link();

-- A permitted lead deletion uses ON DELETE SET NULL. Retain the independent
-- Sales workflow even when the actor's access to order mutations is disabled.
CREATE OR REPLACE FUNCTION private.rabota_authorize_order_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF private.rabota_my_role() IN ('manager', 'master') AND EXISTS (
    SELECT 1
    FROM public.rabota_module_visibility AS visibility
    WHERE visibility.user_id = auth.uid()
      AND 'orders' = ANY(visibility.hidden_modules)
  ) THEN
    IF TG_OP = 'UPDATE' THEN
      IF private.rabota_order_lead_fk_cleanup(OLD.lead_id, NEW.lead_id)
        AND (to_jsonb(NEW) - ARRAY['lead_id', 'updated_at'])
          IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['lead_id', 'updated_at']) THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'Владелец отключил работу с заказами для этого сотрудника' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

COMMIT;

-- Application rollback can retain the guard and existing order-to-lead links.
