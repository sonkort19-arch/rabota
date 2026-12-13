-- Disposable payroll cluster after the real staff/session and helper migrations.
\set ON_ERROR_STOP on
\ir ../../sql/20261213163000_rabota_reminders.sql

BEGIN;
SET LOCAL TIME ZONE 'America/Los_Angeles';

DO $grants$
BEGIN
  ASSERT NOT has_function_privilege('anon','public.rabota_reminders()','EXECUTE');
  ASSERT NOT has_function_privilege('anon','public.rabota_handle_reminder(uuid,timestamptz)','EXECUTE');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_reminder_orders','SELECT');
  ASSERT NOT has_table_privilege('authenticated','private.rabota_handled_reminders','SELECT,INSERT,UPDATE,DELETE');
  ASSERT NOT has_function_privilege('authenticated','private.rabota_reset_reminder()','EXECUTE');
END;
$grants$;

INSERT INTO public.rabota_members(user_id,role,active) VALUES
  ('e1000000-0000-4000-8000-000000000001','helper',true),
  ('e1000000-0000-4000-8000-000000000002','manager',false);
INSERT INTO public.rabota_module_visibility(user_id,hidden_modules,shown_modules) VALUES
  ('00000000-0000-4000-8000-000000000002',ARRAY['home','orders','clients','settings'],'{}'),
  ('00000000-0000-4000-8000-000000000003',ARRAY['orders','payments','reports','settings'],ARRAY['leads']);
SET LOCAL ROLE authenticated;
DO $denied$
DECLARE actor text;
BEGIN
  FOREACH actor IN ARRAY ARRAY['e1000000-0000-4000-8000-000000000001',
      'e1000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000003',gen_random_uuid()::text,''] LOOP
    PERFORM set_config('request.jwt.claim.sub',actor,true);
    BEGIN
      PERFORM public.rabota_reminders();
      RAISE EXCEPTION 'Unauthorized reminder read';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
      PERFORM public.rabota_handle_reminder(gen_random_uuid(),now());
      RAISE EXCEPTION 'Unauthorized reminder write';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
END;
$denied$;

RESET ROLE;
UPDATE public.rabota_module_visibility SET shown_modules=ARRAY['reports']
  WHERE user_id='00000000-0000-4000-8000-000000000002';
UPDATE public.rabota_module_visibility SET hidden_modules=ARRAY['orders']
  WHERE user_id='00000000-0000-4000-8000-000000000003';
SET LOCAL ROLE authenticated;
DO $shared$
DECLARE
  owner_id constant text := '00000000-0000-4000-8000-000000000001';
  manager_id constant text := '00000000-0000-4000-8000-000000000002';
  master_id constant text := '00000000-0000-4000-8000-000000000003';
  tomorrow constant date := (statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date+1;
  first_id constant uuid := gen_random_uuid();
  second_id constant uuid := gen_random_uuid();
  later_id constant uuid := gen_random_uuid();
  revision timestamptz;
  second_revision timestamptz;
  snapshot jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',owner_id,true);
  ASSERT public.rabota_reminders() = '{"total":0,"pending":[]}'::jsonb;
  INSERT INTO public.rabota_orders(id,name,phone,master,appointment_date,appointment_time,status) VALUES
    (first_id,'Клиент A','70000000001','Другой',tomorrow,'11:15','Записан'),
    (second_id,'Клиент Б','70000000002','Рауль',tomorrow,'16:00','В работе'),
    (later_id,'Позже','70000000003','Другой',tomorrow+1,'11:15','Записан'),
    (gen_random_uuid(),'Сегодня','70000000004','Другой',tomorrow-1,'13:00','Записан'),
    (gen_random_uuid(),'Отмена','70000000005','Другой',tomorrow,'13:00','Отменён'),
    (gen_random_uuid(),'Закрыт','70000000006','Другой',tomorrow,'17:00','Выполнен');
  snapshot := public.rabota_reminders();
  SELECT updated_at INTO STRICT revision FROM public.rabota_orders WHERE id=first_id;
  SELECT updated_at INTO STRICT second_revision FROM public.rabota_orders WHERE id=second_id;
  ASSERT snapshot = jsonb_build_object('total',2,'pending',jsonb_build_array(
    jsonb_build_object('id',first_id,'name','Клиент A','phone','70000000001','time','11:15','version',revision),
    jsonb_build_object('id',second_id,'name','Клиент Б','phone','70000000002','time','16:00','version',second_revision)));
  ASSERT NOT public.rabota_handle_reminder(later_id,(SELECT updated_at FROM public.rabota_orders WHERE id=later_id));
  ASSERT NOT public.rabota_handle_reminder(first_id,NULL);

  PERFORM set_config('request.jwt.claim.sub',master_id,true);
  ASSERT NOT EXISTS (SELECT FROM public.rabota_orders WHERE id=first_id);
  ASSERT public.rabota_reminders() = snapshot;
  ASSERT public.rabota_handle_reminder(first_id,revision);
  PERFORM set_config('request.jwt.claim.sub',manager_id,true);
  ASSERT public.rabota_reminders() = snapshot #- '{pending,0}';
  ASSERT public.rabota_handle_reminder(first_id,revision); -- retry after lost response
  ASSERT public.rabota_handle_reminder(second_id,second_revision);
  PERFORM set_config('request.jwt.claim.sub',owner_id,true);
  ASSERT public.rabota_reminders() = '{"total":2,"pending":[]}'::jsonb;
  ASSERT (SELECT updated_at FROM public.rabota_orders WHERE id=first_id) = revision;
  UPDATE public.rabota_orders SET details='Изменена заметка',status='В работе' WHERE id=first_id;
  ASSERT public.rabota_reminders() = '{"total":2,"pending":[]}'::jsonb;

  UPDATE public.rabota_orders SET appointment_time='12:30' WHERE id=first_id;
  ASSERT NOT public.rabota_handle_reminder(first_id,revision);
  ASSERT public.rabota_reminders() #>> '{pending,0,time}' = '12:30';
  ASSERT public.rabota_handle_reminder(first_id,(public.rabota_reminders() #>> '{pending,0,version}')::timestamptz);
  UPDATE public.rabota_orders SET appointment_time='11:15' WHERE id=first_id;
  ASSERT public.rabota_reminders() #>> '{pending,0,time}' = '11:15';
  UPDATE public.rabota_orders SET appointment_date=tomorrow+2 WHERE id=first_id;
  UPDATE public.rabota_orders SET status='Отменён' WHERE id=second_id;
  ASSERT public.rabota_reminders() = '{"total":0,"pending":[]}'::jsonb;
  UPDATE public.rabota_orders SET status='Записан' WHERE id=second_id;
  ASSERT public.rabota_reminders() #>> '{pending,0,id}' = second_id::text;
  ASSERT public.rabota_handle_reminder(second_id,(public.rabota_reminders() #>> '{pending,0,version}')::timestamptz);
  DELETE FROM public.rabota_orders WHERE id=second_id;
  ASSERT public.rabota_reminders() = '{"total":0,"pending":[]}'::jsonb;
END;
$shared$;
RESET ROLE;
DO $$ BEGIN ASSERT NOT EXISTS (SELECT FROM private.rabota_handled_reminders); END $$;
ROLLBACK;
\echo 'PASS: shared reminders, scoped contacts, role restrictions, retry, reschedule, cancellation and deletion'
