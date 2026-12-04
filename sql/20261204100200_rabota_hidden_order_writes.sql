-- Apply the saved Orders permission both to REST writes and to order RPCs.
-- Reads keep the role and assignment scope used by Home, Clients and reports.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION private.rabota_authorize_order_write()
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
    RAISE EXCEPTION 'Владелец отключил работу с заказами для этого сотрудника' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.rabota_authorize_order_write() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER rabota_authorize_order_write
  BEFORE INSERT OR UPDATE ON public.rabota_orders
  FOR EACH ROW EXECUTE FUNCTION private.rabota_authorize_order_write();

COMMIT;

-- An application rollback can retain the guard. If reverting the permission
-- itself is approved, drop the trigger and function. No stored preferences change.
