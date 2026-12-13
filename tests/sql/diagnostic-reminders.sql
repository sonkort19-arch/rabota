-- Disposable payroll cluster after service and reminder migrations.
\set ON_ERROR_STOP on
\ir ../../sql/20261214100300_rabota_diagnostic_reminders.sql

BEGIN;
SET LOCAL ROLE authenticated;
DO $draft$
DECLARE
  visit constant uuid := gen_random_uuid();
  tomorrow constant date := (statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date+1;
  item jsonb;
  revision timestamptz;
BEGIN
  ASSERT NOT has_function_privilege('anon','public.rabota_reminders()','EXECUTE');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_reminder_orders','SELECT');
  PERFORM set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
  INSERT INTO public.rabota_orders(id,name,phone,master,assigned_user_id,appointment_date,appointment_time,status,
      price,travel_amount,radiators,floor_loops)
    VALUES(visit,'Клиент','70000000001','Рауль','00000000-0000-4000-8000-000000000003',
      tomorrow,'11:00','Записан',10000,0,1,0) RETURNING updated_at INTO revision;
  SELECT value INTO STRICT item FROM jsonb_array_elements(public.rabota_reminders()->'pending')
    WHERE value->>'id'=visit::text;
  ASSERT item->>'serviceType'='flush';
  ASSERT public.rabota_handle_reminder(visit,revision);
  UPDATE public.rabota_orders SET service_type='diagnostic',price=3000,radiators=0 WHERE id=visit;
  ASSERT NOT public.rabota_handle_reminder(visit,revision);
  PERFORM set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
  SELECT value INTO STRICT item FROM jsonb_array_elements(public.rabota_reminders()->'pending')
    WHERE value->>'id'=visit::text;
  ASSERT item->>'serviceType'='diagnostic';
  ASSERT item - ARRAY['id','name','phone','time','version','serviceType']='{}'::jsonb;
  ASSERT public.rabota_handle_reminder(visit,(item->>'version')::timestamptz);
END;
$draft$;
ROLLBACK;
\echo 'PASS: changing the service refreshes the shared draft without exposing financial data'
