-- Исключительно для одноразовой базы с синтетическими сотрудниками.
DO $$ BEGIN
 IF (SELECT count(*) FROM auth.users)<>6 OR NOT EXISTS(
   SELECT FROM public.rabota_members WHERE user_id='00000000-0000-4000-8000-000000000002' AND master_name='QA 2')
 THEN RAISE EXCEPTION 'Load access-seed.sql in isolated PostgreSQL first'; END IF;
END $$;
INSERT INTO private.rabota_business_settings_versions(section,revision,settings,changed_at)
SELECT section,1,data::jsonb,'2026-01-01 00:00+03' FROM (VALUES
 ('pricing','{"radiatorPrice":2000,"loopPrice":1000,"minimumPrice":10000,"cityFare":null,"outsideFare":null,"freeTravelFrom":null}'),
 ('schedule','{"start":"11:00","end":"20:00","lastArrival":"18:00","defaultWorkMinutes":180,"bookingTravelMinutes":20,
   "setupMinutes":25,"radiatorMinutes":25,"loopMinutes":10,"packMinutes":30,"cityTravelMinutes":40,"outsideTravelMinutes":60,"generalRadiators":1,
   "travelTariffs":[{"amount":0,"minutes":40},{"amount":500,"minutes":60},{"amount":1000,"minutes":120},{"amount":2000,"minutes":180},{"amount":5000,"minutes":240}]}'),
 ('diagnostic','{"price":3000,"durationMinutes":30,"ratePercent":50,"managerFee":250}'),
 ('expenses','{"categories":["Запчасти","Расходники","Реклама","Оборудование","Транспорт","Прочее"]}'),
 ('payments','{"methods":["cash","card"]}'),
 ('payroll','{"ratePercent":50,"bonus":1500}')
) configs(section,data);
