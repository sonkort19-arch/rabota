-- Optional activation on the verified deployment only, after updating rabota-push.
-- Never import this file on a restored server or during installation of the tables.
BEGIN;
SET LOCAL search_path='';
DO $guard$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_extension WHERE extname='pg_cron') OR
    NOT EXISTS (SELECT FROM pg_extension WHERE extname='pg_net') OR
    NOT EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('private.rabota_push_new_assignment()')
       AND prosrc LIKE '%yedzfmibceboncrytbqz.supabase.co/functions/v1/rabota-push%') THEN
   RAISE EXCEPTION 'Проверьте адрес действующего обработчика и расширения Push';
 END IF;
END $guard$;
CREATE OR REPLACE FUNCTION private.rabota_wallet_push_tick()
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE task uuid; hook text;
BEGIN
  FOR task IN SELECT id FROM private.rabota_wallet_notices
     WHERE claimed_at IS NULL ORDER BY created_at,id LIMIT 20
  LOOP
    IF hook IS NULL THEN
      hook:=nullif(public.rabota_internal_push_secrets()->>'webhook_secret','');
      IF hook IS NULL THEN RAISE EXCEPTION 'Push webhook unavailable'; END IF;
    END IF;
    PERFORM net.http_post(
      url:='https://yedzfmibceboncrytbqz.supabase.co/functions/v1/rabota-push',
      headers:=jsonb_build_object('Content-Type','application/json','x-rabota-hook',hook),
      body:=jsonb_build_object('action','wallet','job_id',task),timeout_milliseconds:=20000);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION private.rabota_wallet_push_tick() FROM PUBLIC,anon,authenticated,service_role;
SELECT cron.schedule('rabota-wallet-push','* * * * *','SELECT private.rabota_wallet_push_tick()');
COMMIT;
