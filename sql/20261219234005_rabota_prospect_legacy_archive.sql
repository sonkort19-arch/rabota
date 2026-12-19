-- Apply only after the new shell has replaced the legacy client. Historical
-- rows, foreign keys and order numbers remain unchanged. Old cached clients
-- receive an empty list and cannot change the archive or attach new orders.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
ALTER TABLE public.rabota_leads ENABLE ROW LEVEL SECURITY;
CREATE POLICY rabota_leads_archive ON public.rabota_leads
  AS RESTRICTIVE FOR ALL TO PUBLIC USING (false) WITH CHECK (false);
REVOKE INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON public.rabota_leads FROM PUBLIC,anon,authenticated;
ALTER TABLE public.rabota_orders DISABLE TRIGGER rabota_link_new_order_to_lead_trigger;

CREATE OR REPLACE FUNCTION private.rabota_authorize_order_lead_link()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
BEGIN
  IF TG_OP='INSERT' AND NEW.lead_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND NEW.lead_id IS NOT DISTINCT FROM OLD.lead_id THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Лиды перенесены в архив. Обновите CRM' USING ERRCODE='42501';
END;
$$;
REVOKE ALL ON FUNCTION private.rabota_authorize_order_lead_link() FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
COMMIT;

-- Rollback: restore just private.rabota_authorize_order_lead_link() from
-- 20261204100300, restore pre-release DML grants, enable the booking trigger
-- and drop only the rabota_leads_archive policy. Never restore stale orders.
