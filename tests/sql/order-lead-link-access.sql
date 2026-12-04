-- Loaded only on the synthetic role fixture after hidden-leads-access.sql.
-- Emulate the deployed booking trigger, which manages lead history as a definer.
ALTER TABLE public.rabota_orders ADD CONSTRAINT fixture_order_lead_fk
  FOREIGN KEY (lead_id) REFERENCES public.rabota_leads(id) ON DELETE SET NULL;
CREATE FUNCTION private.fixture_order_lead_booking()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $fixture$
BEGIN
  UPDATE public.rabota_leads
  SET status='booked', follow_up_date=NULL,
      history=history || jsonb_build_array(jsonb_build_object('event','Заказ оформлен','order_id',NEW.id::text))
  WHERE id=NEW.lead_id;
  RETURN NEW;
END
$fixture$;
CREATE TRIGGER fixture_order_lead_booking
  AFTER INSERT ON public.rabota_orders
  FOR EACH ROW WHEN (NEW.lead_id IS NOT NULL AND NEW.status<>'Отменён')
  EXECUTE FUNCTION private.fixture_order_lead_booking();

\ir ../../sql/20261204100200_rabota_hidden_order_writes.sql
\ir ../../sql/20261204100300_rabota_order_lead_link_access.sql

BEGIN;
INSERT INTO public.rabota_leads (id,name,phone,phone_normalized,follow_up_date,history,created_by)
VALUES
  ('a0000010-0000-4000-8000-000000000001','Test allowed lead','70000000010','70000000010',current_date+1,
   '[{"event":"Previous communication"}]'::jsonb,'00000000-0000-4000-8000-000000000001'),
  ('a0000010-0000-4000-8000-000000000002','Test untouched lead','70000000011','70000000011',current_date+2,
   '[{"event":"Previous communication"}]'::jsonb,'00000000-0000-4000-8000-000000000001');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
UPDATE public.rabota_module_visibility SET hidden_modules=ARRAY[]::text[]
WHERE user_id='00000000-0000-4000-8000-000000000002';

SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
INSERT INTO public.rabota_orders (id,name,phone,lead_id)
VALUES ('a0000011-0000-4000-8000-000000000001','Test booked order','70000000010','a0000010-0000-4000-8000-000000000001');

SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
UPDATE public.rabota_module_visibility SET hidden_modules=ARRAY['leads']
WHERE user_id='00000000-0000-4000-8000-000000000002';

SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
DO $manager$
DECLARE
  order_id constant uuid:='a0000011-0000-4000-8000-000000000001';
  initial_lead constant uuid:='a0000010-0000-4000-8000-000000000001';
  other_lead constant uuid:='a0000010-0000-4000-8000-000000000002';
BEGIN
  UPDATE public.rabota_orders SET details='Test order notes',lead_id=initial_lead WHERE id=order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unchanged link prevented editing the order'; END IF;
  INSERT INTO public.rabota_orders (name) VALUES ('Test ordinary order');
  BEGIN
    INSERT INTO public.rabota_orders (name,phone,lead_id)
    VALUES ('Denied linked creation','70000000011',other_lead);
    RAISE EXCEPTION 'Disabled Sales accepted a new link';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.rabota_orders SET lead_id=other_lead WHERE id=order_id;
    RAISE EXCEPTION 'Disabled Sales accepted a changed link';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.rabota_orders SET lead_id=NULL WHERE id=order_id;
    RAISE EXCEPTION 'Disabled Sales accepted removing a link';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$manager$;

RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',true);
DO $no_identity$
BEGIN
  INSERT INTO public.rabota_orders (name) VALUES ('Test system booking without a lead');
  BEGIN
    INSERT INTO public.rabota_orders (name,phone,lead_id)
    VALUES ('Denied actor-less association','70000000011','a0000010-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'A link was created without an active role';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF NOT EXISTS (SELECT 1 FROM public.rabota_leads
    WHERE id='a0000010-0000-4000-8000-000000000001' AND status='booked' AND follow_up_date IS NULL
      AND jsonb_array_length(history)=2 AND history->0->>'event'='Previous communication'
      AND history->1->>'order_id'='a0000011-0000-4000-8000-000000000001')
    OR NOT EXISTS (SELECT 1 FROM public.rabota_leads
    WHERE id='a0000010-0000-4000-8000-000000000002' AND status='new' AND follow_up_date=current_date+2
      AND history='[{"event":"Previous communication"}]'::jsonb) THEN
    RAISE EXCEPTION 'Lead booking semantics or existing lead history changed';
  END IF;
  IF (SELECT lead_id FROM public.rabota_orders WHERE id='a0000011-0000-4000-8000-000000000001')
    IS DISTINCT FROM 'a0000010-0000-4000-8000-000000000001'::uuid THEN
    RAISE EXCEPTION 'Original order link was changed';
  END IF;
END
$no_identity$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
INSERT INTO public.rabota_orders (name,phone,lead_id)
VALUES ('Test owner booking','70000000011','a0000010-0000-4000-8000-000000000002');
DO $owner$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.rabota_leads
    WHERE id='a0000010-0000-4000-8000-000000000002' AND status='booked'
      AND follow_up_date IS NULL AND jsonb_array_length(history)=2) THEN
    RAISE EXCEPTION 'The owner could not book and link a lead';
  END IF;
END
$owner$;

UPDATE public.rabota_module_visibility SET hidden_modules=ARRAY['orders']
WHERE user_id='00000000-0000-4000-8000-000000000002';
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
DELETE FROM public.rabota_leads WHERE id='a0000010-0000-4000-8000-000000000001';
DO $manager_cleanup$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.rabota_orders
    WHERE id='a0000011-0000-4000-8000-000000000001' AND lead_id IS NULL AND details='Test order notes') THEN
    RAISE EXCEPTION 'An authorized lead deletion with Orders hidden must only clear the link';
  END IF;
END
$manager_cleanup$;

RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',true);
DELETE FROM public.rabota_leads WHERE id='a0000010-0000-4000-8000-000000000002';
DO $system_cleanup$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.rabota_orders WHERE name='Test owner booking' AND lead_id IS NULL) THEN
    RAISE EXCEPTION 'Database-side allowed lead deletion did not clear the link';
  END IF;
END
$system_cleanup$;
ROLLBACK;

SELECT 'PASS: authorized order-to-lead linkage, unchanged edits, history and reminder preservation' AS outcome;
