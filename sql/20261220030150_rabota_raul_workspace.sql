-- Owner-approved, one-time profile change for the bound wallet holder. No role
-- defaults, payroll policy, sessions, cash balances or other employees change.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='4s';

-- Tell compatible clients when to request the redacted archive. This is a
-- response capability, not a permission that can be supplied by a caller.
-- The initial change is a migration, not an interactive owner session.
DO $capability$
DECLARE
 body text:=pg_get_functiondef('private.rabota_access_v1(uuid)'::regprocedure);
BEGIN
 IF position('orders.raul_workspace' in body)>0 THEN RETURN; END IF;
 IF position('RETURN result;' in body)=0 OR position('actor.full_name AS actor_name' in body)=0 OR
    position('a JOIN public.rabota_members actor ON a.actor_id=actor.user_id' in body)=0 THEN
   RAISE EXCEPTION 'Проверьте версию редактора прав';
 END IF;
 body:=replace(body,'RETURN result;', $code$
  result:=result||jsonb_build_object('work_inbox',true);
  IF subject=private.rabota_wallet_master() AND m.role='master' AND rights?'orders.enabled' THEN
    result:=jsonb_set(result,ARRAY['rights','orders.raul_workspace'],'true'::jsonb);
  END IF;
  RETURN result;$code$);
 body:=replace(body,'a JOIN public.rabota_members actor ON a.actor_id=actor.user_id',
                     'a LEFT JOIN public.rabota_members actor ON a.actor_id=actor.user_id');
 body:=replace(body,'actor.full_name AS actor_name',
    $code$CASE WHEN a.changes->>'source'='raul-workspace-v1'
      THEN 'Обновление CRM по решению владельца' ELSE actor.full_name END AS actor_name$code$);
 EXECUTE body;
END $capability$;

DO $configure$
DECLARE
 holder uuid:=private.rabota_wallet_master();
 previous jsonb;
 effective jsonb;
 profile jsonb:='{
   "orders.enabled":true,"orders.scope":"assigned","orders.full":true,
   "orders.create":true,"orders.accept":true,"orders.complete":true,"orders.pay":true,
   "orders.edit":true,"orders.reschedule":true,"orders.cancel":true,"orders.history":true,
   "orders.assign":false,"orders.recipient":false,"orders.helper":false,
   "orders.confirm_helper":false,"orders.report_helper":false,
   "reports.enabled":false,"calendar.enabled":true,"payments.enabled":false,"payments.income":false,
   "payments.transfer":false,"salary.enabled":false,"reminders.enabled":false,
   "settings.enabled":true,"settings.notifications":true,"settings.whatsapp":false,"settings.system":false,
   "wallet.enabled":true,"wallet.balance":true,"wallet.transfers":true,"wallet.expenses":true,
   "wallet.expense_add":true,"wallet.send":true,"wallet.confirm_reverse":true,
   "wallet.correct":true,"wallet.reconcile":true,"wallet.accruals":true
 }';
BEGIN
 IF holder IS NULL OR holder IS DISTINCT FROM
    (SELECT master_user_id FROM private.rabota_payroll_policy_v3 WHERE singleton) THEN
   RAISE EXCEPTION 'Невозможно подтвердить сотрудника кассы';
 END IF;
 PERFORM 1 FROM public.rabota_members WHERE user_id=holder AND active AND role='master'
    AND blocked_at IS NULL AND archived_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Профиль мастера недоступен'; END IF;
 IF EXISTS(SELECT FROM private.rabota_staff_audit WHERE member_user_id=holder
      AND action='permissions_changed' AND changes->>'source'='raul-workspace-v1') THEN RETURN; END IF;
 -- Stop instead of overwriting edits made between preflight and cutover.
 IF EXISTS(SELECT FROM private.rabota_access_overrides WHERE user_id=holder) THEN
   RAISE EXCEPTION 'До установки изменились персональные права. Требуется сверка.';
 END IF;
 previous:=private.rabota_rights_for(holder);
 IF EXISTS(SELECT FROM jsonb_object_keys(profile) k WHERE NOT (previous?k)) THEN
   RAISE EXCEPTION 'Список действий изменился';
 END IF;
 INSERT INTO private.rabota_access_overrides(user_id,overrides) VALUES(holder,profile);
 UPDATE public.rabota_members SET staff_revision=staff_revision+1 WHERE user_id=holder;
 effective:=private.rabota_rights_for(holder);
 IF NOT (effective @> profile) OR EXISTS (
   SELECT FROM jsonb_each(effective) e WHERE e.value='true' AND NOT (profile?e.key)
 ) THEN RAISE EXCEPTION 'Права отличаются от согласованного профиля'; END IF;
 INSERT INTO private.rabota_staff_audit(member_user_id,actor_id,action,changes)
 VALUES(holder,'00000000-0000-0000-0000-000000000000','permissions_changed',jsonb_build_object(
   'source','raul-workspace-v1','before',previous,'after',effective,'overrides',profile));
END $configure$;
NOTIFY pgrst,'reload schema';
COMMIT;
