-- Anonymous callers have no CRM privileges. Preserve only explicit application grants.
SELECT pg_temp.company_revoke(false);
DROP FUNCTION pg_temp.company_revoke(boolean);
-- The invoker bodies that refer to private functions by name need USAGE.
-- Private is not exposed through PostgREST and EXECUTE is granted per function.
GRANT USAGE ON SCHEMA private TO authenticated;
SET LOCAL row_security=on;
DO $check$
BEGIN
  IF EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
      WHERE n.nspname='public' AND c.relname ~ '^rabota_' AND c.relkind='r' AND NOT c.relrowsecurity)
    OR NOT has_column_privilege('authenticated','public.rabota_members','user_id','SELECT')
    OR NOT has_function_privilege('authenticated','public.rabota_access_v1(uuid)','EXECUTE')
    OR NOT has_function_privilege('authenticated','private.rabota_access_v1(uuid)','EXECUTE')
    OR NOT has_function_privilege('authenticated',
      'public.rabota_staff_invite(uuid,text,text,text,text,text,text[],text[],uuid)','EXECUTE')
    OR has_schema_privilege('authenticated','private','CREATE')
    OR has_schema_privilege('anon','private','USAGE') THEN
    RAISE EXCEPTION 'Проверьте RLS, права на команду и закрытую схему';
  END IF;
END $check$;

-- Same transitive permission catalogue as 20261220011030, generated in
-- the destination. Do not copy any overrides, memberships or invitations.
WITH RECURSIVE modules AS (
  SELECT value m, value->>'key' AS name FROM jsonb_array_elements(private.rabota_access_catalog())
), keys(key,kind,requires) AS (
  SELECT name||'.enabled','flag',ARRAY(SELECT jsonb_array_elements_text(m->'requires')) FROM modules
  UNION ALL
  SELECT name||'.'||(a->>'key'),'flag',array_prepend(name||'.enabled',ARRAY(SELECT jsonb_array_elements_text(a->'requires')))
  FROM modules CROSS JOIN LATERAL jsonb_array_elements(m->'actions') a
  UNION ALL
  SELECT name||'.scope','scope','{}' FROM modules WHERE m?'scopes'
  UNION ALL
  SELECT name||'.'||filter,filter,'{}' FROM modules, unnest(ARRAY['staff','cashboxes']) filter WHERE m?filter
), deps(key,dependency) AS (
  SELECT key,unnest(requires) FROM keys
  UNION
  SELECT d.key,unnest(k.requires) FROM deps d JOIN keys k ON k.key=d.dependency
)
INSERT INTO private.rabota_access_keys
SELECT k.key,k.kind,ARRAY(SELECT dependency FROM deps d WHERE d.key=k.key ORDER BY dependency) FROM keys k;

-- Defaults from the business settings, booking, travel tariffs and service
-- migrations. The existing category trigger populates the payment form.
INSERT INTO private.rabota_payment_gate DEFAULT VALUES;
INSERT INTO private.rabota_business_settings_versions(section, revision, settings)
VALUES
  ('pricing',1,'{"radiatorPrice":2000,"loopPrice":1000,"minimumPrice":10000,"cityFare":null,"outsideFare":null,"freeTravelFrom":null}'),
  ('schedule',1,'{"start":"11:00","end":"20:00","lastArrival":"18:00","radiatorMinutes":25,"loopMinutes":10,
    "defaultWorkMinutes":180,"cityTravelMinutes":40,"outsideTravelMinutes":60,"bookingTravelMinutes":20,
    "setupMinutes":25,"packMinutes":30,"generalRadiators":1,"travelTariffs":[
    {"amount":0,"minutes":40},{"amount":500,"minutes":60},{"amount":1000,"minutes":120},
    {"amount":2000,"minutes":180},{"amount":5000,"minutes":240}]}'),
  ('expenses',1,'{"categories":["Запчасти","Расходники","Реклама","Оборудование","Транспорт","Прочее"]}'),
  ('payments',1,'{"methods":["cash","card"]}'),
  ('payroll',1,'{"ratePercent":50,"bonus":1500}'),
  ('diagnostic',1,'{"price":3000,"durationMinutes":30,"ratePercent":50,"managerFee":250}');

-- Remaining default choices from 20261220220020. The category trigger
-- has already assigned ordinals 1..6.
INSERT INTO private.rabota_payment_categories(name,advertising,ordinal)
VALUES ('Бензин',false,7),('Инструменты',false,8),('Ремонт автомобиля',false,9),('Аренда',false,10);

DO $defaults$
BEGIN
  IF EXISTS(SELECT FROM private.rabota_business_settings_versions
      WHERE private.rabota_business_settings_valid(section,settings) IS DISTINCT FROM true)
    OR (SELECT count(*) FROM private.rabota_payment_categories)<>10
    OR NOT EXISTS(SELECT FROM private.rabota_access_keys WHERE key='orders.enabled')
    OR EXISTS(SELECT FROM public.rabota_members) OR EXISTS(SELECT FROM public.rabota_orders)
    OR EXISTS(SELECT FROM auth.users) THEN
    RAISE EXCEPTION 'Проверьте начальные настройки и отсутствие рабочих записей';
  END IF;
END $defaults$;
NOTIFY pgrst,'reload schema';
COMMIT;
