-- CRM only. No account, payment, payroll rule, or historical visibility row changes.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='45s';
SET LOCAL search_path='';

-- Constant default is a metadata-only shell capability marker on PostgreSQL 17.
ALTER TABLE public.rabota_members ADD COLUMN access_api smallint NOT NULL DEFAULT 1 CHECK(access_api=1);
GRANT SELECT(access_api) ON public.rabota_members TO authenticated;
CREATE TABLE private.rabota_access_overrides (
  user_id uuid PRIMARY KEY REFERENCES public.rabota_members(user_id),
  overrides jsonb NOT NULL CHECK(jsonb_typeof(overrides)='object')
);
CREATE TABLE private.rabota_wallet_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  master_id uuid NOT NULL REFERENCES public.rabota_members(user_id)
);
ALTER TABLE private.rabota_wallet_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rabota_access_overrides ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_wallet_config,private.rabota_access_overrides FROM PUBLIC,anon,authenticated,service_role;

-- Capture the existing canonical master once. A later name, manager or policy change
-- cannot change the holder of a running balance. Check the id before deployment.
DO $bind$
DECLARE master uuid;
BEGIN
  SELECT m.user_id INTO STRICT master
  FROM private.rabota_payroll_policy_v3 p JOIN public.rabota_members m ON m.user_id=p.master_user_id
  WHERE p.singleton AND m.role='master' AND m.active AND m.archived_at IS NULL AND m.blocked_at IS NULL
  FOR SHARE OF p,m;
  INSERT INTO private.rabota_wallet_config(master_id) VALUES(master);
END $bind$;

CREATE FUNCTION private.rabota_wallet_master() RETURNS uuid LANGUAGE sql STABLE SET search_path=''
RETURN (SELECT master_id FROM private.rabota_wallet_config WHERE singleton);

-- Scope this check to CRM. A valid but unexpired JWT from a signed-out device
-- must not continue to pass RLS or older owner-only RPCs.
CREATE OR REPLACE FUNCTION private.rabota_staff_session_valid(p_revoked_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path=''
RETURN EXISTS(
  SELECT FROM auth.sessions s WHERE s.user_id=(SELECT auth.uid())
  AND s.id=CASE WHEN (SELECT auth.jwt()->>'session_id') ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
                THEN (SELECT auth.jwt()->>'session_id')::uuid END
  AND (s.not_after IS NULL OR s.not_after>statement_timestamp())
  AND (p_revoked_at IS NULL OR s.created_at>p_revoked_at)
);

-- Keep helper separate from the legacy role predicate. Old SECURITY DEFINER
-- functions that assume every non-manager is a master retain that boundary.
CREATE FUNCTION private.rabota_access_actor() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
RETURN coalesce(private.rabota_my_role(),CASE WHEN private.rabota_helper_actor() IS NOT NULL THEN 'helper' END);

-- One catalogue feeds the editor, validation, dependency resolution and all server gates.
CREATE FUNCTION private.rabota_access_catalog() RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=''
AS $catalog$ SELECT $json$
[
  {"key":"home","label":"Главная","actions":[],"requires":["orders.enabled"]},
  {"key":"orders","label":"Заказы","actions":[
    {"key":"full","label":"Полные карточки с контактами и ценами"},
    {"key":"create","label":"Создавать заказы","requires":["orders.full"]},
    {"key":"edit","label":"Изменять данные","requires":["orders.full"]},
    {"key":"assign","label":"Назначать мастера","requires":["orders.full"]},
    {"key":"helper","label":"Назначать помощника","requires":["orders.full"]},
    {"key":"accept","label":"Принимать заказ","requires":["orders.full"]},
    {"key":"reschedule","label":"Переносить визит","requires":["orders.full"]},
    {"key":"complete","label":"Завершать работу","requires":["orders.full"]},
    {"key":"cancel","label":"Отменять заказ","requires":["orders.full"]},
    {"key":"pay","label":"Отмечать оплату клиента","requires":["orders.full"]},
    {"key":"recipient","label":"Выбирать получателя оплаты","requires":["orders.pay","orders.full"]},
    {"key":"history","label":"Смотреть историю переноса","requires":["orders.full"]},
    {"key":"confirm_helper","label":"Подтверждать участие помощника","requires":["orders.full"]},
    {"key":"report_helper","label":"Сообщать о своём участии помощником"}],"scopes":["own","assigned","all"],"note":"Когда оплата завершает заказ, также требуется право завершения работы."},
  {"key":"calendar","label":"Календарь","actions":[],"requires":["orders.full"],"note":"Создание, перенос, назначение и оплата в календаре используют права раздела «Заказы»."},
  {"key":"clients","label":"Клиенты","actions":[
    {"key":"history","label":"Смотреть историю заказов"}],"requires":["orders.full"],"note":"Карточка клиента собирается из доступных заказов. Контакты меняются в заказе."},
  {"key":"prospects","label":"Потенциальные клиенты","actions":[
    {"key":"create","label":"Добавлять обращения"},
    {"key":"edit","label":"Изменять данные"},
    {"key":"process","label":"Обрабатывать обращения"},
    {"key":"book","label":"Записывать на услугу","requires":["orders.create","prospects.process"]},
    {"key":"archive","label":"Архивировать"},
    {"key":"history","label":"Смотреть историю"}],"scopes":["own","assigned","all"]},
  {"key":"reminders","label":"Напоминания","actions":[
    {"key":"process","label":"Открывать WhatsApp и отмечать обработку"}],"scopes":["own","assigned","all"]},
  {"key":"wallet","label":"Доступ к кассе Рауля","actions":[
    {"key":"balance","label":"Видеть сумму и состояние расчётов"},
    {"key":"reconcile","label":"Сверка и детализация"},
    {"key":"transfers","label":"История передач"},
    {"key":"expenses","label":"История расходов"},
    {"key":"discounts","label":"История скидок"},
    {"key":"corrections","label":"История исправлений"},
    {"key":"analytics","label":"Кассовая аналитика"},
    {"key":"profit","label":"Прибыль"},
    {"key":"accruals","label":"Начисления"},
    {"key":"export","label":"Выгружать доступные данные"},
    {"key":"receive","label":"Принимать деньги от Рауля"},
    {"key":"reject","label":"Отклонять передачу с причиной"},
    {"key":"expense_add","label":"Добавлять расходы"},
    {"key":"receipts","label":"Просматривать чеки"},
    {"key":"allocate","label":"Распределять расходы"},
    {"key":"approve","label":"Подтверждать расходы"},
    {"key":"expense_reject","label":"Отклонять расходы"},
    {"key":"expense_post","label":"Проводить расходы компании без согласования","requires":["wallet.expense_add","wallet.allocate"]},
    {"key":"reverse","label":"Передавать деньги Раулю"},
    {"key":"correct","label":"Исправление суммы своих оплаченных заказов","requires":["orders.full"]},
    {"key":"correct_closed","label":"Исправлять закрытые расчёты","requires":["orders.full"]},
    {"key":"refund","label":"Проводить возвраты","requires":["refunds.create"]},
    {"key":"refund_decide","label":"Выбирать доли и судьбу начислений при возврате"},
    {"key":"send","label":"Заявлять передачу компании"},
    {"key":"confirm_reverse","label":"Принимать или отклонять передачу от компании"},
    {"key":"expense_void","label":"Отменять связанные расходы","requires":["wallet.expenses"]}]},
  {"key":"payments","label":"Кассы и поступления","actions":[
    {"key":"income","label":"Смотреть поступления"},
    {"key":"create","label":"Оформлять поступление"},
    {"key":"transfer","label":"Смотреть прежние переводы"}],"staff":true,"cashboxes":true},
  {"key":"expenses","label":"Расходы","actions":[
    {"key":"create","label":"Добавлять расходы"},
    {"key":"void","label":"Отменять расходы"}],"staff":true,"cashboxes":true},
  {"key":"salary","label":"Зарплата и выплаты","actions":[
    {"key":"payout","label":"Оформлять выплату"}],"staff":true,"cashboxes":true},
  {"key":"refunds","label":"Возвраты","actions":[
    {"key":"create","label":"Проводить полный возврат клиенту","requires":["orders.full"]}],"staff":true,"cashboxes":true},
  {"key":"reports","label":"Отчёты","actions":[
    {"key":"sources","label":"Откуда узнали","requires":["orders.full"]},
    {"key":"prospects","label":"Потенциальные клиенты","requires":["prospects.enabled"]},
    {"key":"orders","label":"Динамика заказов","requires":["orders.full"]},
    {"key":"profit","label":"Прибыль по заказам","requires":["orders.full"]},
    {"key":"review","label":"Финансовая сверка","requires":["orders.full"]},
    {"key":"amounts","label":"Суммы оплат"},
    {"key":"details","label":"Детализация"},
    {"key":"export","label":"Выгружать CSV"}],"staff":true},
  {"key":"growth","label":"Развитие MOBA","actions":[
    {"key":"create","label":"Создавать цели и задачи"},
    {"key":"edit","label":"Отмечать выполнение"}]},
  {"key":"settings","label":"Настройки","actions":[
    {"key":"schedule","label":"Подбор времени","requires":["orders.full"]},
    {"key":"whatsapp","label":"Шаблоны WhatsApp"},
    {"key":"notifications","label":"Уведомления"},
    {"key":"system","label":"Версия и диагностика"}],"note":"Аккаунт и выход доступны всегда. Роли, доступы и инструкции ИИ меняет только владелец."},
  {"key":"business","label":"Настройки бизнеса","actions":[
    {"key":"pricing","label":"Ценообразование"},
    {"key":"diagnostic","label":"Диагностика"},
    {"key":"schedule","label":"Расписание"},
    {"key":"expenses","label":"Категории расходов"},
    {"key":"payments","label":"Способы оплаты"},
    {"key":"payroll","label":"Правила зарплаты"},
    {"key":"edit","label":"Сохранять изменения"},
    {"key":"history","label":"Смотреть историю"},
    {"key":"restore","label":"Восстанавливать версию","requires":["business.history","business.edit"]}],"requires":["settings.enabled"]},
  {"key":"ai","label":"ИИ-чат","actions":[
    {"key":"chat","label":"Отправлять сообщения"},
    {"key":"create","label":"Предлагать создание заказа","requires":["ai.chat","orders.create"]},
    {"key":"reschedule","label":"Предлагать перенос визита","requires":["ai.chat","orders.reschedule"]},
    {"key":"confirm","label":"Подтверждать разрешённые действия","requires":["ai.chat"]}]}
]
$json$::jsonb $catalog$;

-- Materialize all transitive requirements once. An action always requires its
-- own enabled module, even when saved before a later switch-off.
CREATE TABLE private.rabota_access_keys(
  key text PRIMARY KEY, kind text NOT NULL, requires text[] NOT NULL
);
ALTER TABLE private.rabota_access_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_access_keys FROM PUBLIC,anon,authenticated,service_role;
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

CREATE FUNCTION private.rabota_access_defaults(p_user uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=''
AS $$
DECLARE
  r text;
  hidden text[];
  shown text[];
  enabled text[];
  flags text[];
  holder boolean:=p_user=private.rabota_wallet_master();
BEGIN
  SELECT m.role,coalesce(v.hidden_modules,'{}'),coalesce(v.shown_modules,'{}') INTO r,hidden,shown
  FROM public.rabota_members m LEFT JOIN public.rabota_module_visibility v ON v.user_id=m.user_id
  WHERE m.user_id=p_user;
  IF r IS NULL THEN RETURN '{}'::jsonb; END IF;
  -- Legacy overrides stay in place, including the retired leads key. A visible
  -- optional tile alone never creates write or company-wide finance permission.
  enabled := ARRAY(SELECT unnest(private.rabota_staff_allowed_modules(r,false)) EXCEPT SELECT unnest(hidden)) || shown;
  flags := ARRAY['settings.system'];
  IF r IN ('manager','master') THEN
    enabled := enabled || ARRAY['calendar'];
    IF cardinality(array_remove(enabled,'leads'))>1 THEN
      enabled := array_append(enabled,'reminders');
    END IF;
    IF 'reminders'=ANY(enabled) THEN enabled:=array_append(enabled,'salary'); END IF;
    flags:=flags || ARRAY['orders.full','orders.accept','orders.complete','orders.pay','orders.history',
      'clients.history','prospects.create','prospects.edit','prospects.process','prospects.book',
      'prospects.history','reminders.process','reports.sources','reports.amounts','reports.details',
      'settings.whatsapp','settings.notifications'];
  END IF;
  IF r='manager' THEN
    flags:=flags || ARRAY['orders.create','orders.edit','orders.assign','orders.helper','orders.reschedule',
      'orders.cancel','settings.schedule'];
  ELSIF r='master' THEN
    flags:=flags || ARRAY['orders.confirm_helper','payments.income','payments.transfer'];
    IF holder THEN flags:=flags || ARRAY['orders.create','reports.profit']; END IF;
  ELSIF r='helper' THEN
    flags:=flags || ARRAY['orders.report_helper','settings.notifications'];
  END IF;
  IF holder AND r='master' THEN
    enabled:=array_append(enabled,'wallet');
    flags:=flags || ARRAY['wallet.balance','wallet.transfers','wallet.expenses','wallet.expense_add',
      'wallet.send','wallet.confirm_reverse','wallet.correct'];
  END IF;
  RETURN (SELECT jsonb_object_agg(k.key,
    CASE WHEN kind='flag' THEN to_jsonb(r='owner' OR k.key=ANY(flags)
       OR (split_part(k.key,'.',2)='enabled' AND split_part(k.key,'.',1)=ANY(enabled)))
    WHEN kind='scope' THEN to_jsonb(CASE WHEN k.key='orders.scope' AND r IN ('master','helper')
                                       THEN 'assigned'::text ELSE 'all' END)
    ELSE 'null'::jsonb END)
   FROM private.rabota_access_keys k);
END
$$;

CREATE FUNCTION private.rabota_access_effective(p_user uuid,p_requested jsonb)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=''
AS $$
 SELECT jsonb_object_agg(k.key,
   CASE WHEN k.kind<>'flag' THEN p_requested->k.key
        ELSE to_jsonb(coalesce(p_requested->k.key='true'::jsonb,false)
             AND NOT EXISTS(SELECT FROM unnest(k.requires) req WHERE p_requested->req IS DISTINCT FROM 'true'::jsonb)
             AND (CASE
               WHEN (SELECT role FROM public.rabota_members WHERE user_id=p_user)='owner' THEN true
               WHEN p_user=(SELECT private.rabota_wallet_master()) THEN k.key NOT IN
                    ('wallet.receive','wallet.reject','wallet.reverse','wallet.correct_closed')
               ELSE k.key NOT IN ('wallet.send','wallet.confirm_reverse') END)) END)
 FROM private.rabota_access_keys k
$$;

CREATE FUNCTION private.rabota_rights_for(p_user uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=''
AS $$
 SELECT coalesce((SELECT private.rabota_access_effective(p_user,private.rabota_access_defaults(p_user)||
           coalesce(a.overrides,'{}'))
   FROM public.rabota_members m LEFT JOIN private.rabota_access_overrides a ON a.user_id=m.user_id
   WHERE m.user_id=p_user AND m.active AND m.archived_at IS NULL AND m.blocked_at IS NULL
     AND (m.user_id IS DISTINCT FROM (SELECT auth.uid()) OR private.rabota_staff_session_valid(m.staff_sessions_revoked_at))
 ),'{}'::jsonb)
$$;

CREATE FUNCTION private.rabota_my_rights() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
RETURN private.rabota_rights_for(auth.uid());

CREATE FUNCTION private.rabota_can_for(p_user uuid,p_key text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=''
RETURN coalesce(private.rabota_rights_for(p_user)->p_key='true'::jsonb,false);

CREATE FUNCTION private.rabota_can(p_key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
RETURN private.rabota_can_for(auth.uid(),p_key);

-- Staff and cashbox filters are intersections. Null grants only the subject's
-- existing personal scope. A new delegated posting requires explicit boxes.
-- In row filters a scalar subquery obtains this context once per statement.
-- Only this session can supply the context for reads and RPC authorization.
-- The pure predicate has no privileges, table reads, state or side effects.
CREATE FUNCTION private.rabota_finance_context() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
RETURN private.rabota_my_rights() || jsonb_build_object('actor',auth.uid(),'owner',private.rabota_my_role()='owner');

CREATE FUNCTION private.rabota_in_ledger(rights jsonb,p_key text,p_staff uuid,p_box text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=''
AS $$
DECLARE
  actor uuid:=(rights->>'actor')::uuid;
  section text:=split_part(p_key,'.',1);
  staff jsonb:=rights->(section||'.staff');
  boxes jsonb:=rights->(section||'.cashboxes');
BEGIN
  IF rights->p_key IS DISTINCT FROM 'true'::jsonb THEN RETURN false; END IF;
  IF rights->'owner'='true'::jsonb THEN RETURN true; END IF;
  IF section NOT IN ('payments','expenses','salary','refunds','reports') THEN RETURN false; END IF;
  RETURN coalesce(
    (CASE WHEN staff='null'::jsonb THEN p_staff=actor ELSE staff?p_staff::text END)
    AND (p_box IS NULL OR (CASE WHEN boxes='null'::jsonb THEN
      p_staff=actor AND p_key IN ('salary.enabled','payments.income','payments.transfer')
      ELSE boxes?p_box END))
  ,false);
END $$;

CREATE FUNCTION private.rabota_finance_allowed(p_key text,p_staff uuid,p_box text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
RETURN private.rabota_in_ledger(private.rabota_finance_context(),p_key,p_staff,p_box);
REVOKE ALL ON FUNCTION private.rabota_finance_context(),private.rabota_in_ledger(jsonb,text,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_finance_context(),private.rabota_in_ledger(jsonb,text,uuid,text)
  TO authenticated;

CREATE FUNCTION private.rabota_order_allowed(p_key text,p_order_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  rights jsonb:=private.rabota_my_rights();
  actor uuid:=auth.uid();
  scope_key text:=CASE WHEN p_key LIKE 'reminders.%' THEN 'reminders.scope' ELSE 'orders.scope' END;
BEGIN
  IF rights->p_key IS DISTINCT FROM 'true'::jsonb
    OR (scope_key='orders.scope' AND rights->'orders.enabled' IS DISTINCT FROM 'true'::jsonb)
    THEN RETURN false; END IF;
  RETURN EXISTS(SELECT FROM public.rabota_orders o WHERE o.id=p_order_id AND
    CASE rights->>scope_key
      WHEN 'all' THEN true
      WHEN 'own' THEN o.created_by=actor
      WHEN 'assigned' THEN o.assigned_user_id=actor OR EXISTS (
        SELECT FROM private.rabota_helper_assignments a WHERE a.order_id=o.id
          AND a.helper_id=actor AND a.master_id=o.assigned_user_id)
      ELSE false END);
END $$;

-- Standalone guarded editor. The owner and every other employee use the very
-- same projection. Only the owner receives personnel choices and the audit log.
CREATE FUNCTION private.rabota_access_v1(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor_role text:=private.rabota_access_actor();
  subject uuid:=coalesce(p_user_id,auth.uid());
  m public.rabota_members%rowtype;
  rights jsonb;
  result jsonb;
BEGIN
  IF actor_role IS NULL OR (subject<>auth.uid() AND actor_role<>'owner') THEN
    RAISE EXCEPTION 'Нет доступа к правам сотрудника' USING ERRCODE='42501';
  END IF;
  SELECT * INTO STRICT m FROM public.rabota_members WHERE user_id=subject;
  rights:=private.rabota_rights_for(subject);
  result:=jsonb_build_object('user_id',subject,'role',m.role,'revision',m.staff_revision,
    'wallet_master',subject=private.rabota_wallet_master(),
    'wallet_master_id',CASE WHEN actor_role='owner' OR rights->'orders.enabled'='true'::jsonb
                             OR rights->'wallet.enabled'='true'::jsonb THEN private.rabota_wallet_master() END,
    'rights',rights);
  IF actor_role='owner' AND p_user_id IS NOT NULL AND p_user_id<>auth.uid() THEN
    result:=result||jsonb_build_object(
      'catalog',private.rabota_access_catalog(),
      'defaults',private.rabota_access_defaults(subject),
      'overrides',coalesce((SELECT overrides FROM private.rabota_access_overrides WHERE user_id=subject),'{}'),
      'staff',coalesce((SELECT jsonb_agg(jsonb_build_object('id',user_id,'name',
         coalesce(nullif(btrim(full_name),''),nullif(btrim(master_name),''),'Сотрудник')) ORDER BY full_name,user_id)
        FROM public.rabota_members WHERE active AND blocked_at IS NULL AND archived_at IS NULL),'[]'),
      'cashboxes','[{"id":"cash","name":"Наличные"},{"id":"card","name":"Карта"}]'::jsonb,
      'audit',coalesce((SELECT jsonb_agg(to_jsonb(log) ORDER BY created_at DESC)
        FROM (SELECT a.actor_id,a.created_at,actor.full_name AS actor_name,
                     a.changes->'before' AS before,a.changes->'after' AS after
              FROM private.rabota_staff_audit a JOIN public.rabota_members actor ON a.actor_id=actor.user_id
              WHERE a.member_user_id=subject AND a.action='permissions_changed' AND a.changes?'after'
              ORDER BY a.id DESC LIMIT 50) log),'[]'));
  END IF;
  RETURN result;
END $$;

CREATE FUNCTION private.rabota_set_access_v1(p_user_id uuid,p_revision bigint,p_overrides jsonb,p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='3s'
AS $$
DECLARE
  actor uuid:=auth.uid();
  rev integer;
  prior private.rabota_staff_audit%rowtype;
  fingerprint bytea:=sha256(convert_to(jsonb_build_array('access-v1',p_user_id,p_revision,p_overrides)::text,'UTF8'));
  previous jsonb;
  item record;
BEGIN
  IF private.rabota_staff_order_or_push_actor() IS DISTINCT FROM 'owner' OR actor=p_user_id THEN
    RAISE EXCEPTION 'Только владелец назначает права сотрудникам' USING ERRCODE='42501';
  END IF;
  IF p_user_id IS NULL OR p_revision IS NULL OR p_request_id IS NULL
     OR jsonb_typeof(p_overrides) IS DISTINCT FROM 'object' OR octet_length(p_overrides::text)>65536 THEN
    RAISE EXCEPTION 'Проверьте реквизиты изменения прав' USING ERRCODE='22023';
  END IF;
  SELECT staff_revision INTO rev FROM public.rabota_members
    WHERE user_id=p_user_id AND role<>'owner' AND active AND archived_at IS NULL AND blocked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Сотрудник недоступен' USING ERRCODE='42501'; END IF;
  SELECT * INTO prior FROM private.rabota_staff_audit WHERE request_id=p_request_id;
  IF FOUND THEN
    IF (prior.actor_id,prior.member_user_id,prior.request_fingerprint)
        IS DISTINCT FROM (actor,p_user_id,fingerprint) THEN
      RAISE EXCEPTION 'Запрос уже использован для другого изменения' USING ERRCODE='23505';
    END IF;
    RETURN private.rabota_access_v1(p_user_id);
  END IF;
  IF rev IS DISTINCT FROM p_revision THEN
    RAISE EXCEPTION 'Карточка изменилась. Обновите права' USING ERRCODE='40001';
  END IF;

  FOR item IN SELECT i.key,i.value,k.kind FROM jsonb_each(p_overrides) i
                 LEFT JOIN private.rabota_access_keys k USING(key) LOOP
    IF (CASE item.kind
      WHEN 'flag' THEN jsonb_typeof(item.value)<>'boolean'
      WHEN 'scope' THEN jsonb_typeof(item.value)<>'string' OR item.value#>>'{}' NOT IN ('own','assigned','all')
      WHEN 'staff' THEN CASE jsonb_typeof(item.value) WHEN 'null' THEN false WHEN 'array' THEN EXISTS(
        SELECT FROM jsonb_array_elements_text(item.value) a(id)
        WHERE NOT EXISTS(SELECT FROM public.rabota_members WHERE user_id::text=a.id))
        ELSE true END
      WHEN 'cashboxes' THEN item.value<>'null'::jsonb AND NOT item.value <@ '["cash","card"]'::jsonb
        OR jsonb_typeof(item.value) NOT IN ('null','array')
      ELSE true END) THEN
      RAISE EXCEPTION 'Недопустимый параметр прав: %',item.key USING ERRCODE='22023';
    END IF;
  END LOOP;
  previous:=private.rabota_rights_for(p_user_id);
  INSERT INTO private.rabota_access_overrides(user_id,overrides) VALUES(p_user_id,p_overrides)
    ON CONFLICT(user_id) DO UPDATE SET overrides=excluded.overrides;
  UPDATE public.rabota_members SET staff_revision=staff_revision+1 WHERE user_id=p_user_id;
  IF NOT private.rabota_can_for(p_user_id,'settings.notifications')
      OR NOT private.rabota_can_for(p_user_id,'orders.full') THEN
    UPDATE public.rabota_push_subscriptions SET active=false,updated_at=clock_timestamp()
      WHERE user_id=p_user_id AND active;
  END IF;
  INSERT INTO private.rabota_staff_audit(member_user_id,actor_id,action,changes,request_id,request_fingerprint)
    VALUES(p_user_id,actor,'permissions_changed',jsonb_build_object(
      'before',previous,'after',private.rabota_rights_for(p_user_id),'overrides',p_overrides),p_request_id,fingerprint);
  RETURN private.rabota_access_v1(p_user_id);
END $$;

CREATE FUNCTION public.rabota_access_v1(p_user_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_access_v1(p_user_id);
CREATE FUNCTION public.rabota_set_access_v1(p_user_id uuid,p_revision bigint,p_overrides jsonb,p_request_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_set_access_v1(p_user_id,p_revision,p_overrides,p_request_id);

REVOKE ALL ON FUNCTION private.rabota_wallet_master(),private.rabota_access_actor(),
  private.rabota_access_catalog(),private.rabota_access_defaults(uuid),private.rabota_access_effective(uuid,jsonb),
  private.rabota_rights_for(uuid),private.rabota_my_rights(),private.rabota_can_for(uuid,text),
  private.rabota_can(text),private.rabota_finance_allowed(text,uuid,text),private.rabota_order_allowed(text,uuid),
  private.rabota_access_v1(uuid),private.rabota_set_access_v1(uuid,bigint,jsonb,uuid),
  public.rabota_access_v1(uuid),public.rabota_set_access_v1(uuid,bigint,jsonb,uuid)
FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_access_v1(uuid),private.rabota_set_access_v1(uuid,bigint,jsonb,uuid),
  public.rabota_access_v1(uuid),public.rabota_set_access_v1(uuid,bigint,jsonb,uuid),
  private.rabota_my_rights(),private.rabota_can(text),private.rabota_finance_allowed(text,uuid,text)
TO authenticated;

-- The v3 source stays the single payroll calculator. The public entry point
-- drops whole projections when a user no longer has the corresponding right.
ALTER FUNCTION public.rabota_payroll_snapshot_v3() SET SCHEMA private;
ALTER FUNCTION private.rabota_payroll_snapshot_v3() RENAME TO rabota_payroll_snapshot_base_v3;
REVOKE ALL ON FUNCTION private.rabota_payroll_snapshot_base_v3() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.rabota_payroll_snapshot_v3() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  r text:=private.rabota_access_actor();
  rights jsonb:=private.rabota_my_rights();
  base jsonb;
  envelope jsonb:=jsonb_build_object('version',3,'accounting_version',1,'state','not_applicable');
  self_pay boolean:=private.rabota_finance_allowed('salary.enabled',auth.uid(),NULL);
  own_cash boolean:=private.rabota_finance_allowed('payments.income',auth.uid(),NULL);
BEGIN
  IF r IS NULL THEN RAISE EXCEPTION 'Нет доступа к расчётам' USING ERRCODE='42501'; END IF;
  IF r='owner' THEN RETURN private.rabota_payroll_snapshot_base_v3(); END IF;
  IF r='master' AND (self_pay OR own_cash) THEN
    base:=private.rabota_payroll_snapshot_base_v3();
    IF self_pay THEN
      envelope:=base-ARRAY['accounting_receipts','accounting_refunds','accounting_payouts',
        'manager_payroll_costs','additional_masters','wallet_payments','wallet_totals'];
      IF base?'payouts' AND rights->'salary.cashboxes'<>'null'::jsonb AND
         NOT rights->'salary.cashboxes' @> '["cash","card"]'::jsonb THEN
        -- A partial payout list cannot be used to verify the complete salary.
        -- Keep the authoritative employee totals and hide movements in other tills.
        envelope:=(envelope-ARRAY['held_events','payroll_reallocations'])||jsonb_build_object('payouts',
          coalesce((SELECT jsonb_agg(item) FROM jsonb_array_elements(base->'payouts') item
                    WHERE (rights->'salary.cashboxes')?(item->>'payment_method')),'[]'));
      END IF;
    END IF;
    IF own_cash AND (rights->'payments.cashboxes'='null'::jsonb OR
       rights->'payments.cashboxes' @> '["cash","card"]'::jsonb) THEN
      envelope:=envelope||jsonb_build_object(
        'accounting_receipts',coalesce(base->'accounting_receipts','[]'),
        'accounting_refunds',coalesce(base->'accounting_refunds','[]'));
      IF base?'wallet_payments' THEN
        envelope:=envelope||jsonb_build_object('wallet_payments',CASE WHEN self_pay AND base->>'state'='active' THEN base->'wallet_payments'
          ELSE coalesce((SELECT jsonb_agg(jsonb_build_object('order_id',row->'order_id',
             'cash',row->'cash','card',row->'card','receiver',row->'receiver'))
             FROM jsonb_array_elements(base->'wallet_payments') row),'[]') END);
      END IF;
    END IF;
    IF self_pay AND base->>'state'='active' THEN
      -- A salary statement is independent of the order-profit report. The
      -- accounting permission alone controls receipt/refund amounts.
      envelope:=envelope||jsonb_build_object(
        'payroll_projection',CASE WHEN envelope?'accounting_receipts' THEN 'salary_receipts' ELSE 'salary_only' END,
        'orders',coalesce((SELECT jsonb_agg(CASE WHEN envelope?'accounting_receipts'
           THEN item-'company_share' ELSE item-ARRAY['company_share','paid_amount'] END ORDER BY pos)
          FROM jsonb_array_elements(base->'orders') WITH ORDINALITY AS rows(item,pos)),'[]'));
      IF NOT envelope?'accounting_receipts' THEN
        envelope:=envelope||jsonb_build_object(
          'refunds',coalesce((SELECT jsonb_agg(item-'amount' ORDER BY pos)
            FROM jsonb_array_elements(base->'refunds') WITH ORDINALITY AS rows(item,pos)),'[]'),
          'holds',coalesce((SELECT jsonb_agg((item-'payment_amount')||jsonb_build_object('cash_on_hold',false) ORDER BY pos)
            FROM jsonb_array_elements(base->'holds') WITH ORDINALITY AS rows(item,pos)
            WHERE item->'payroll_on_hold'='true'::jsonb),'[]'));
      END IF;
    END IF;
  END IF;
  RETURN envelope;
END $$;
CREATE FUNCTION public.rabota_payroll_snapshot_v3() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_payroll_snapshot_v3();
REVOKE ALL ON FUNCTION private.rabota_payroll_snapshot_v3(),public.rabota_payroll_snapshot_v3()
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_payroll_snapshot_v3(),public.rabota_payroll_snapshot_v3() TO authenticated;

-- Change only the named checks of the installed procedures. Refuse an
-- unrecognized body instead of discarding fixes to the underlying accounting.
CREATE FUNCTION pg_temp.rabota_guard(sig regprocedure,old_fragment text,new_fragment text,expected int DEFAULT 1)
RETURNS void LANGUAGE plpgsql SET search_path=''
AS $$
DECLARE ddl text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO STRICT ddl FROM pg_proc p
    WHERE p.oid=sig AND p.proowner=current_user::regrole AND p.proname LIKE 'rabota\_%'
      AND p.pronamespace IN ('public'::regnamespace,'private'::regnamespace);
  IF cardinality(string_to_array(ddl,old_fragment))-1<>expected THEN
    RAISE EXCEPTION 'Unexpected CRM definition for %, expected % occurrences of %',sig,expected,old_fragment;
  END IF;
  EXECUTE replace(ddl,old_fragment,new_fragment);
END $$;

SELECT pg_temp.rabota_guard('private.rabota_manager_snapshot(uuid)',
  $old$v_actor IS NULL OR v_role IS NULL OR NOT(v_role='owner' OR (v_role='manager' AND v_member=v_actor))$old$,
  $new$NOT private.rabota_finance_allowed('salary.enabled',v_member,NULL)
    OR (v_member IS DISTINCT FROM auth.uid() AND private.rabota_access_actor()<>'owner')$new$);
SELECT pg_temp.rabota_guard('private.rabota_helper_payroll(uuid)',
  $old$private.rabota_my_role() IS DISTINCT FROM 'owner' AND
  NOT (coalesce(private.rabota_helper_actor()=v_member,false) AND private.rabota_helper_can_use('salary'))$old$,
  $new$NOT private.rabota_finance_allowed('salary.enabled',v_member,NULL)
    OR (v_member IS DISTINCT FROM auth.uid() AND private.rabota_access_actor()<>'owner')$new$);


-- Authorization checks that precede writes share the profile lock with
-- deactivation and access changes. Always read the current rights after locking.
CREATE FUNCTION private.rabota_access_write() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
BEGIN
  IF private.rabota_staff_order_or_push_actor() IS NULL THEN
    RAISE EXCEPTION 'Нет активного сеанса' USING ERRCODE='42501';
  END IF;
  RETURN private.rabota_my_rights();
END $$;
CREATE FUNCTION private.rabota_own_helper_orders() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT a.order_id FROM private.rabota_helper_assignments a
  JOIN public.rabota_orders o ON o.id=a.order_id AND o.assigned_user_id=a.master_id
  WHERE a.helper_id=(SELECT private.rabota_helper_actor()) AND (SELECT private.rabota_can('orders.full'))
$$;
REVOKE ALL ON FUNCTION private.rabota_access_write(),private.rabota_own_helper_orders()
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_access_write(),private.rabota_own_helper_orders() TO authenticated;

-- One restrictive policy covers direct SELECT/UPDATE and PostgREST RETURNING.
-- Helpers retain the reduced RPC until the owner grants full cards.
ALTER POLICY rabota_staff_session_scope ON public.rabota_orders USING (
  (SELECT private.rabota_can('orders.full')) AND
  CASE (SELECT private.rabota_my_rights()->>'orders.scope')
    WHEN 'all' THEN true
    WHEN 'own' THEN created_by=(SELECT auth.uid())
    WHEN 'assigned' THEN assigned_user_id=(SELECT auth.uid())
      OR id IN (SELECT private.rabota_own_helper_orders())
    ELSE false END
) WITH CHECK (
  (SELECT private.rabota_can('orders.full')) AND
  CASE (SELECT private.rabota_my_rights()->>'orders.scope')
    WHEN 'all' THEN true
    WHEN 'own' THEN created_by=(SELECT auth.uid())
    WHEN 'assigned' THEN assigned_user_id=(SELECT auth.uid())
      OR id IN (SELECT private.rabota_own_helper_orders())
    ELSE false END
);
ALTER POLICY rabota_scoped_orders_read ON public.rabota_orders USING ((SELECT private.rabota_can('orders.full')));
DROP POLICY rabota_raul_create_own_bookings ON public.rabota_orders;
ALTER POLICY rabota_managers_insert_orders ON public.rabota_orders WITH CHECK (
  (SELECT private.rabota_can('orders.create')) AND created_by=(SELECT auth.uid())
);
ALTER POLICY rabota_managers_update_orders ON public.rabota_orders
 USING ((SELECT private.rabota_can('orders.full')))
 WITH CHECK ((SELECT private.rabota_can('orders.full')));

-- Table-level editing cannot substitute for a financial RPC. The existing
-- payment guard also verifies the effective function owner and payment intent.
CREATE OR REPLACE FUNCTION private.rabota_authorize_order_write()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $$
DECLARE
  rights jsonb;
  changed text[]:=ARRAY['updated_at','appointment_date','appointment_time','master','assigned_user_id',
                        'status','completed_at','travel_taken'];
  need text;
BEGIN
  IF auth.uid() IS NULL AND current_user NOT IN ('authenticated','anon') THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND current_user=(SELECT pg_get_userbyid(proowner) FROM pg_proc
      WHERE oid='public.rabota_record_order_payment(uuid,numeric,text)'::regprocedure)
      AND current_setting('rabota.order_payment_intent',true) IN
          ('payment:'||OLD.id,'correct:'||OLD.id,'refund-v3:'||OLD.id) THEN RETURN NEW; END IF;
  rights:=private.rabota_access_write();
  IF rights->'orders.full' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'Нет доступа к заказам' USING ERRCODE='42501';
  END IF;
  IF private.rabota_my_role()='owner' THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' THEN
    NEW.created_by:=auth.uid();
    IF rights->'orders.create' IS DISTINCT FROM 'true'::jsonb OR
       (private.rabota_my_role()='master' AND
         (NEW.status<>'Записан' OR NEW.completed_at IS NOT NULL OR NEW.legacy_id IS NOT NULL
          OR btrim(NEW.name)='' OR btrim(NEW.phone)='' OR NEW.appointment_date IS NULL OR NEW.appointment_time IS NULL
          OR NEW.price<0 OR NEW.radiators<0 OR NEW.floor_loops<0)) THEN
      RAISE EXCEPTION 'Создание такого заказа недоступно' USING ERRCODE='42501';
    END IF;
  ELSE
    IF OLD.id IS DISTINCT FROM NEW.id OR OLD.created_by IS DISTINCT FROM NEW.created_by OR
       OLD.created_at IS DISTINCT FROM NEW.created_at OR OLD.legacy_id IS DISTINCT FROM NEW.legacy_id THEN
      RAISE EXCEPTION 'Нельзя менять идентификатор или авторство заказа' USING ERRCODE='42501';
    END IF;
    IF ROW(NEW.master,NEW.assigned_user_id) IS DISTINCT FROM ROW(OLD.master,OLD.assigned_user_id)
       AND rights->'orders.assign' IS DISTINCT FROM 'true'::jsonb THEN
      RAISE EXCEPTION 'Назначение недоступно' USING ERRCODE='42501';
    END IF;
    IF (NEW.appointment_date,NEW.appointment_time) IS DISTINCT FROM (OLD.appointment_date,OLD.appointment_time)
       AND rights->'orders.reschedule' IS DISTINCT FROM 'true'::jsonb THEN
      RAISE EXCEPTION 'Перенос недоступен' USING ERRCODE='42501';
    END IF;
    IF ((to_jsonb(NEW)-changed) IS DISTINCT FROM (to_jsonb(OLD)-changed)
        OR (NEW.travel_taken IS DISTINCT FROM OLD.travel_taken AND NEW.status<>'Отменён'))
       AND rights->'orders.edit' IS DISTINCT FROM 'true'::jsonb THEN
      RAISE EXCEPTION 'Редактирование недоступно' USING ERRCODE='42501';
    END IF;
    IF private.rabota_my_role()='master' AND rights->'orders.edit' IS DISTINCT FROM 'true'::jsonb AND
       ((NEW.status='В работе' AND OLD.status NOT IN ('Записан','В работе')) OR
        (NEW.status='Выполнен' AND OLD.status NOT IN ('В работе','Выполнен')) OR
        (NEW.completed_at IS DISTINCT FROM OLD.completed_at AND NEW.status=OLD.status)) THEN
      RAISE EXCEPTION 'Проверьте этап работы' USING ERRCODE='42501';
    END IF;
    IF OLD.status='Отменён' AND NEW.status<>'Отменён'
       AND rights->'orders.cancel' IS DISTINCT FROM 'true'::jsonb THEN
      RAISE EXCEPTION 'Восстановление отменённого заказа недоступно' USING ERRCODE='42501';
    END IF;
    IF OLD.status='Выполнен' AND NEW.status<>'Выполнен'
       AND rights->'orders.complete' IS DISTINCT FROM 'true'::jsonb THEN
      RAISE EXCEPTION 'Изменение выполненного заказа недоступно' USING ERRCODE='42501';
    END IF;
  END IF;
  IF (TG_OP='INSERT' AND NEW.status<>'Записан') OR
     (TG_OP='UPDATE' AND NEW.status IS DISTINCT FROM OLD.status) THEN
    need:=CASE NEW.status WHEN 'В работе' THEN 'orders.accept' WHEN 'Выполнен' THEN 'orders.complete'
                          WHEN 'Отменён' THEN 'orders.cancel' ELSE 'orders.edit' END;
    IF rights->need IS DISTINCT FROM 'true'::jsonb THEN
      RAISE EXCEPTION 'Смена статуса недоступна' USING ERRCODE='42501';
    END IF;
  END IF;
  IF NEW.completed_at IS DISTINCT FROM OLD.completed_at AND
     rights->'orders.complete' IS DISTINCT FROM 'true'::jsonb AND
     NOT (NEW.status='Отменён' AND NEW.completed_at IS NULL) THEN
    RAISE EXCEPTION 'Завершение недоступно' USING ERRCODE='42501';
  END IF;
  IF NEW.status='Отменён' AND NEW.travel_taken IS DISTINCT FROM OLD.travel_taken
      AND rights->'orders.cancel' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'Решение о поездке недоступно' USING ERRCODE='42501';
  END IF;
  IF TG_OP='UPDATE' AND (to_jsonb(NEW)-'updated_at')=(to_jsonb(OLD)-'updated_at')
     AND rights->'orders.edit' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'Редактирование недоступно' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;

SELECT pg_temp.rabota_guard('private.rabota_link_master()',
  $old$actor_role NOT IN ('owner', 'manager', 'master')$old$,
  $new$actor_role NOT IN ('owner', 'manager', 'master','helper')$new$);
SELECT pg_temp.rabota_guard('private.rabota_link_master()',
  $old$IF actor_role = 'master' AND NEW.assigned_user_id IS DISTINCT FROM auth.uid() THEN$old$,
  $new$IF actor_role IS NOT NULL AND NOT private.rabota_can('orders.assign')
       AND ((actor_role='master' AND NEW.assigned_user_id IS DISTINCT FROM auth.uid())
         OR (actor_role<>'master' AND (requested_name<>'' OR NEW.assigned_user_id IS NOT NULL))) THEN$new$);
SELECT pg_temp.rabota_guard('private.rabota_manager_creator_guard()',
  $old$private.rabota_my_role() IN ('owner','manager','master')$old$,
  $new$private.rabota_access_actor() IS NOT NULL$new$);
SELECT pg_temp.rabota_guard('public.rabota_master_action(uuid,text)',
  $old$IF (SELECT private.rabota_my_role()) IS DISTINCT FROM 'master' THEN$old$,
  $new$IF private.rabota_staff_order_or_push_actor() IS DISTINCT FROM 'master'
      OR NOT private.rabota_order_allowed('orders.'||p_action,p_order_id) THEN$new$);

CREATE FUNCTION private.rabota_assignable_masters_v2() RETURNS TABLE(master_name text,user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT btrim(m.master_name),m.user_id FROM public.rabota_members m
  WHERE m.active AND m.role='master' AND btrim(m.master_name)<>'' AND m.blocked_at IS NULL AND m.archived_at IS NULL
    AND ((SELECT private.rabota_can('orders.assign'))
      OR ((SELECT private.rabota_can('orders.full')) AND m.user_id=(SELECT auth.uid())))
    AND NOT EXISTS(SELECT FROM public.rabota_members other WHERE other.active AND other.role='master'
      AND lower(btrim(other.master_name))=lower(btrim(m.master_name)) AND other.user_id<>m.user_id)
  ORDER BY 1
$$;
CREATE FUNCTION public.rabota_assignable_masters_v2() RETURNS TABLE(master_name text,user_id uuid)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
BEGIN ATOMIC
  SELECT * FROM private.rabota_assignable_masters_v2();
END;
CREATE OR REPLACE FUNCTION private.rabota_staff_assignable_masters() RETURNS TABLE(master_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$ SELECT m.master_name FROM private.rabota_assignable_masters_v2() m $$;
REVOKE ALL ON FUNCTION private.rabota_assignable_masters_v2(),public.rabota_assignable_masters_v2()
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_assignable_masters_v2(),public.rabota_assignable_masters_v2() TO authenticated;

SELECT pg_temp.rabota_guard('private.rabota_reschedule_order(uuid,uuid,timestamptz,date,time)',
  $old$IF v_actor IS NULL OR coalesce(v_role,'') NOT IN ('owner','manager') THEN$old$,
  $new$IF private.rabota_staff_order_or_push_actor() IS NULL
     OR NOT private.rabota_order_allowed('orders.reschedule',p_order_id) THEN$new$);
SELECT pg_temp.rabota_guard('private.rabota_reschedule_order(uuid,uuid,timestamptz,date,time)',
  $old$Перенос доступен владельцу и менеджеру$old$,$new$Перенос этого заказа недоступен$new$);
SELECT pg_temp.rabota_guard('private.rabota_order_reschedule_history(uuid)',
  $old$IF v_actor IS NULL OR coalesce(v_role,'') NOT IN ('owner','manager','master')
    OR NOT EXISTS (SELECT 1 FROM public.rabota_orders o WHERE o.id=p_order_id
      AND (v_role IN ('owner','manager') OR o.assigned_user_id=v_actor)) THEN$old$,
  $new$IF NOT private.rabota_order_allowed('orders.history',p_order_id) THEN$new$);

-- Older notifications must never return clients' names outside current order scope.
CREATE POLICY rabota_personal_notification_scope ON public.rabota_order_notifications AS RESTRICTIVE
 FOR ALL TO authenticated USING (
   (SELECT private.rabota_can('settings.notifications')) AND order_id IN (SELECT id FROM public.rabota_orders)
 );



-- Existing helper endpoints, including direct calls from old clients.
CREATE OR REPLACE FUNCTION private.rabota_helper_ready() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
RETURN private.rabota_can('orders.full');
CREATE OR REPLACE FUNCTION private.rabota_helper_can_use(p_module text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
RETURN private.rabota_helper_actor() IS NOT NULL AND p_module IN ('home','orders','salary','settings')
 AND private.rabota_can(p_module||'.enabled');
CREATE OR REPLACE FUNCTION private.rabota_helper_order_allowed(p_order uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
RETURN private.rabota_order_allowed('orders.full',p_order);
SELECT pg_temp.rabota_guard('private.rabota_helper_order_controls(uuid)',
  $old$r IN ('owner','manager')$old$,$new$private.rabota_can('orders.helper')$new$,2);
SELECT pg_temp.rabota_guard('private.rabota_helper_order_controls(uuid)',
  $old$r IN ('owner','master')$old$,$new$private.rabota_can('orders.confirm_helper') AND a.helper_id<>auth.uid()$new$);
SELECT pg_temp.rabota_guard('private.rabota_helper_order_controls(uuid)',
  $old$r IN ('owner','manager','master')$old$,
  $new$(private.rabota_can('orders.helper') OR private.rabota_can('orders.confirm_helper'))$new$);
SELECT pg_temp.rabota_guard('private.rabota_helper_order_change(uuid,int,text,uuid)',
  $old$IF NOT private.rabota_helper_order_allowed(p_order) THEN$old$,
  $new$IF private.rabota_staff_order_or_push_actor() IS NULL OR NOT private.rabota_helper_order_allowed(p_order) THEN$new$);
SELECT pg_temp.rabota_guard('private.rabota_helper_order_change(uuid,int,text,uuid)',
  $old$r NOT IN ('owner','manager')$old$,$new$NOT private.rabota_can('orders.helper')$new$);
SELECT pg_temp.rabota_guard('private.rabota_helper_order_change(uuid,int,text,uuid)',
  $old$r NOT IN ('owner','master')$old$,$new$(NOT private.rabota_can('orders.confirm_helper') OR a.helper_id=auth.uid())$new$);
SELECT pg_temp.rabota_guard('private.rabota_helper_order_change(uuid,int,text,uuid)',
  $old$ELSIF p_action='remove' THEN$old$,
  $new$ELSIF p_action='remove' AND (private.rabota_can('orders.helper')
      OR private.rabota_can('orders.confirm_helper')) THEN$new$);
SELECT pg_temp.rabota_guard('private.rabota_helper_report(uuid)',
  $old$IF NOT private.rabota_helper_can_use('orders') THEN$old$,
  $new$IF private.rabota_staff_order_or_push_actor() IS DISTINCT FROM 'helper'
      OR NOT private.rabota_order_allowed('orders.report_helper',p_order) THEN$new$);
SELECT pg_temp.rabota_guard('private.rabota_helper_orders()',
  $old$WHERE a.helper_id=auth.uid() AND a.master_id=o.assigned_user_id$old$,
  $new$WHERE a.helper_id=auth.uid() AND a.master_id=o.assigned_user_id
     AND ((SELECT private.rabota_my_rights()->>'orders.scope')<>'own' OR o.created_by=auth.uid())$new$);
SELECT pg_temp.rabota_guard('private.rabota_helper_notices()',
  $old$WHERE helper_id=auth.uid()$old$,
  $new$WHERE helper_id=auth.uid() AND (SELECT private.rabota_can('settings.notifications'))
     AND CASE WHEN kind='payout' THEN private.rabota_finance_allowed('salary.enabled',auth.uid(),NULL)
       ELSE EXISTS (SELECT FROM public.rabota_orders o
         WHERE o.order_number=private.rabota_helper_notices.order_number
           AND private.rabota_order_allowed('orders.enabled',o.id)) END$new$);

-- Scope employee-specific services before calling the existing payroll algorithms.
SELECT pg_temp.rabota_guard('public.rabota_payroll_payout_v3(numeric,text,text,uuid,uuid)',
  $old$IF v_actor IS NULL OR (SELECT private.rabota_my_role()) IS DISTINCT FROM 'owner' THEN$old$,
  $new$IF private.rabota_staff_order_or_push_actor() IS NULL OR p_master_user_id=v_actor
      OR NOT private.rabota_finance_allowed('salary.payout',p_master_user_id,p_payment_method) THEN$new$);
SELECT pg_temp.rabota_guard('private.rabota_manager_payout(uuid,numeric,text,text,uuid)',
  $old$IF v_actor IS NULL OR private.rabota_my_role() IS DISTINCT FROM 'owner' THEN$old$,
  $new$IF private.rabota_staff_order_or_push_actor() IS NULL OR p_member=v_actor
      OR NOT private.rabota_finance_allowed('salary.payout',p_member,p_method)
      OR (private.rabota_access_actor()<>'owner' AND NOT EXISTS (
        SELECT FROM public.rabota_members m WHERE m.user_id=p_member AND m.active
         AND m.role='manager' AND m.archived_at IS NULL AND m.blocked_at IS NULL FOR SHARE)) THEN$new$);
SELECT pg_temp.rabota_guard('private.rabota_helper_payout(uuid,numeric,text,text,uuid)',
  $old$IF private.rabota_my_role() IS DISTINCT FROM 'owner' THEN$old$,
  $new$IF private.rabota_staff_order_or_push_actor() IS NULL OR p_member=auth.uid()
      OR NOT private.rabota_finance_allowed('salary.payout',p_member,p_method)
      OR (private.rabota_access_actor()<>'owner' AND NOT EXISTS (
        SELECT FROM public.rabota_members m WHERE m.user_id=p_member AND m.active
         AND m.role='helper' AND m.archived_at IS NULL AND m.blocked_at IS NULL FOR SHARE)) THEN$new$);
SELECT pg_temp.rabota_guard('private.rabota_staff_payroll_view(uuid,boolean)',
  $old$IF auth.uid() IS NULL OR (SELECT private.rabota_my_role()) IS DISTINCT FROM 'owner' THEN$old$,
  $new$IF NOT private.rabota_finance_allowed('salary.enabled',p_member_id,NULL)
       OR (p_member_id IS DISTINCT FROM auth.uid() AND private.rabota_access_actor()<>'owner') THEN$new$);
SELECT pg_temp.rabota_guard('private.rabota_staff_payroll_view(uuid,boolean)',
  $old$WHERE f.master_user_id = p_member_id AND f.kind IN$old$,
  $new$WHERE f.master_user_id = p_member_id AND private.rabota_in_ledger((SELECT private.rabota_finance_context()),'salary.enabled',p_member_id,f.payment_method)
      AND f.kind IN$new$);
SELECT pg_temp.rabota_guard('private.rabota_manager_snapshot(uuid)',
  $old$WHERE master_user_id=v_member AND kind='manager_payout' AND voided_at IS NULL$old$,
  $new$WHERE master_user_id=v_member AND kind='manager_payout' AND voided_at IS NULL
      AND private.rabota_in_ledger((SELECT private.rabota_finance_context()),'salary.enabled',v_member,payment_method)$new$);
SELECT pg_temp.rabota_guard('private.rabota_helper_payroll(uuid)',
  $old$WHERE f.kind='helper_payout' AND f.master_user_id=v_member AND f.voided_at IS NULL$old$,
  $new$WHERE f.kind='helper_payout' AND f.master_user_id=v_member AND f.voided_at IS NULL
       AND private.rabota_in_ledger((SELECT private.rabota_finance_context()),'salary.enabled',v_member,f.payment_method)$new$);
-- Obsolete paths are replaced by request-id aware v3 payout and expense entry points.
REVOKE EXECUTE ON FUNCTION public.rabota_finance_record(text,numeric,uuid,text),
  public.rabota_salary_payout_v2(text,numeric,text,text,uuid,uuid) FROM PUBLIC,anon,authenticated;

SELECT pg_temp.rabota_guard('public.rabota_record_expense_v1(numeric,text,uuid)',
  $old$IF v_actor IS NULL OR (SELECT private.rabota_my_role()) IS DISTINCT FROM 'owner' THEN$old$,
  $new$IF private.rabota_staff_order_or_push_actor() IS NULL
      OR NOT private.rabota_finance_allowed('expenses.create',v_actor,NULL) THEN
    RAISE EXCEPTION 'Нет права на добавление расхода' USING ERRCODE='42501';
  END IF;
  IF private.rabota_access_actor()<>'owner' AND left(v_note,1)='[' AND v_note ~ ' · Заказ №[0-9]{1,8}$'
     AND NOT EXISTS(SELECT FROM public.rabota_orders o
       WHERE o.order_number=substring(v_note FROM ' · Заказ №([0-9]{1,8})$')::int
         AND private.rabota_order_allowed('orders.full',o.id) FOR SHARE) THEN$new$);
SELECT pg_temp.rabota_guard('public.rabota_cashbook_record_v1(text,numeric,text,text,text,uuid)',
  $old$IF v_actor IS NULL OR (SELECT private.rabota_my_role()) IS DISTINCT FROM 'owner' THEN$old$,
  $new$IF private.rabota_staff_order_or_push_actor() IS NULL OR NOT private.rabota_finance_allowed(
       CASE p_kind WHEN 'income' THEN 'payments.create' ELSE 'expenses.create' END,v_actor,
       CASE p_kind WHEN 'income' THEN p_to_account ELSE p_from_account END) THEN$new$);
SELECT pg_temp.rabota_guard('public.rabota_finance_void(uuid)',
  $old$if (select private.rabota_my_role()) IS DISTINCT FROM 'owner' then$old$,
  $new$if private.rabota_staff_order_or_push_actor() IS NULL OR
     (private.rabota_access_actor()<>'owner' AND NOT EXISTS(
       SELECT FROM public.rabota_finance_operations f WHERE f.id=p_operation_id AND f.kind='expense'
         AND f.voided_at IS NULL AND private.rabota_finance_allowed('expenses.void',f.created_by,f.payment_method)
       FOR UPDATE)) then$new$);

ALTER POLICY rabota_finance_read ON public.rabota_finance_operations
 USING ((SELECT private.rabota_my_role())='owner' OR (kind='expense' AND
  private.rabota_in_ledger((SELECT private.rabota_finance_context()),'expenses.enabled',created_by,payment_method))
  OR (kind IN ('raul_payout','timur_payout','manager_payout','helper_payout') AND
  private.rabota_in_ledger((SELECT private.rabota_finance_context()),'salary.enabled',master_user_id,payment_method)));
ALTER POLICY rabota_staff_session_scope ON public.rabota_finance_operations
 USING ((SELECT private.rabota_my_role())='owner' OR (kind='expense' AND
  private.rabota_in_ledger((SELECT private.rabota_finance_context()),'expenses.enabled',created_by,payment_method))
  OR (kind IN ('raul_payout','timur_payout','manager_payout','helper_payout') AND
  private.rabota_in_ledger((SELECT private.rabota_finance_context()),'salary.enabled',master_user_id,payment_method))) WITH CHECK(false);

ALTER POLICY rabota_staff_session_scope ON public.rabota_cashbook_entries
 USING ((SELECT private.rabota_my_role())='owner' OR
   (kind='income' AND private.rabota_in_ledger((SELECT private.rabota_finance_context()),'payments.income',created_by,to_account)) OR
   (kind='expense' AND private.rabota_in_ledger((SELECT private.rabota_finance_context()),'expenses.enabled',created_by,from_account))) WITH CHECK(false);
ALTER POLICY rabota_cashbook_owner_read_v1 ON public.rabota_cashbook_entries
 USING ((SELECT private.rabota_can('payments.income')) OR (SELECT private.rabota_can('expenses.enabled')));

CREATE POLICY rabota_personal_collections ON public.rabota_cash_collections AS RESTRICTIVE
 FOR SELECT TO authenticated USING (private.rabota_in_ledger((SELECT private.rabota_finance_context()),'payments.transfer',master_user_id,'cash'));
CREATE POLICY rabota_personal_transfers ON public.rabota_cash_transfer_events AS RESTRICTIVE
 FOR SELECT TO authenticated USING (private.rabota_in_ledger((SELECT private.rabota_finance_context()),'payments.transfer',master_user_id,'cash'));

-- Delegation projection never calls the owner snapshot or passes its fields to
-- the device. Query the existing accounting functions, with filters before JSON.
CREATE FUNCTION private.rabota_finance_access_v1() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  rights jsonb:=private.rabota_finance_context();
  actor uuid:=auth.uid();
  result jsonb;
  employee record;
  ledger jsonb;
  salaries jsonb:='[]';
  actor_role text:=private.rabota_access_actor();
  detailed boolean:=rights->'reports.details'='true'::jsonb;
  payments jsonb:='[]';
  holder uuid:=private.rabota_wallet_master();
BEGIN
  IF NOT rights @> '{"salary.enabled":true}' AND NOT rights @> '{"expenses.enabled":true}'
    AND NOT rights @> '{"payments.enabled":true}' AND NOT rights @> '{"refunds.enabled":true}'
    AND NOT rights @> '{"reports.review":true}' AND NOT rights @> '{"reports.profit":true}' THEN
    RAISE EXCEPTION 'Нет доступа к финансам' USING ERRCODE='42501';
  END IF;
  FOR employee IN SELECT user_id,role,coalesce(nullif(full_name,''),nullif(master_name,''),'Сотрудник') AS name
       FROM public.rabota_members m WHERE m.active AND m.role<>'owner'
       AND private.rabota_in_ledger(rights,'salary.enabled',m.user_id,NULL) LOOP
    ledger:=CASE employee.role
      WHEN 'manager' THEN (SELECT to_jsonb(t) FROM private.rabota_manager_totals(employee.user_id) t
        WHERE EXISTS(SELECT FROM private.rabota_manager_rules WHERE member_id=employee.user_id))
      WHEN 'helper' THEN (SELECT to_jsonb(t) FROM private.rabota_helper_totals(employee.user_id) t)
      WHEN 'master' THEN (SELECT to_jsonb(t) FROM private.rabota_payroll_policy_v3 p
        CROSS JOIN LATERAL private.rabota_payroll_totals_v3(employee.user_id,p.activated_at) t
        WHERE p.master_user_id=employee.user_id OR EXISTS(
           SELECT FROM private.rabota_additional_payroll_masters() WHERE master_id=employee.user_id)) END;
    IF ledger?'earned' THEN
      salaries:=salaries||jsonb_build_object('employee_id',employee.user_id,'employee_name',employee.name,
        'role',employee.role,'earned',ledger->'earned','paid',ledger->'paid',
        'due',greatest((ledger->>'earned')::numeric-(ledger->>'paid')::numeric,0));
    END IF;
  END LOOP;
  SELECT jsonb_build_object(
    'salaries',salaries,
    'staff',coalesce((SELECT jsonb_agg(jsonb_build_object('id',user_id,'role',role,'name',
        coalesce(nullif(full_name,''),nullif(master_name,''),'Сотрудник')) ORDER BY full_name)
      FROM public.rabota_members m WHERE active AND EXISTS(SELECT FROM
        unnest(ARRAY['salary.enabled','payments.enabled','expenses.enabled','refunds.enabled']) k
        WHERE private.rabota_in_ledger(rights,k,m.user_id,NULL))),'[]'),
    'receipts',CASE WHEN rights->'payments.income'='true'::jsonb THEN coalesce((
      SELECT jsonb_agg(to_jsonb(r) ORDER BY r.paid_at DESC NULLS LAST,r.order_id)
      FROM private.rabota_accounting_receipts_v1(NULL::uuid) r
      WHERE CASE WHEN r.payment_method IN ('cash','card') THEN
        private.rabota_in_ledger(rights,'payments.income',r.master_id,r.payment_method)
        ELSE private.rabota_in_ledger(rights,'payments.income',r.master_id,'cash')
         AND private.rabota_in_ledger(rights,'payments.income',r.master_id,'card') END),'[]') ELSE '[]' END,
    'refunds',CASE WHEN rights->'refunds.enabled'='true'::jsonb THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object('order_id',f.order_id,'amount',f.amount,'refunded_at',f.refunded_at)
          ORDER BY f.refunded_at DESC) FROM private.rabota_payroll_refunds_v3 f JOIN public.rabota_orders o ON o.id=f.order_id
      WHERE (o.payment_method='card' OR private.rabota_in_ledger(rights,'refunds.enabled',o.assigned_user_id,'cash'))
        AND (o.payment_method='cash' OR private.rabota_in_ledger(rights,'refunds.enabled',o.assigned_user_id,'card'))),'[]') ELSE '[]' END,
    'cashbook',coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'kind',b.kind,'amount',b.amount,
        'from_account',b.from_account,'to_account',b.to_account,'note',b.note,'created_at',b.created_at)
        ORDER BY b.created_at DESC,b.id) FROM public.rabota_cashbook_entries b
      WHERE (kind='income' AND private.rabota_in_ledger(rights,'payments.income',created_by,to_account))
         OR (kind='expense' AND private.rabota_in_ledger(rights,'expenses.enabled',created_by,from_account))
         OR (kind='transfer' AND private.rabota_in_ledger(rights,'payments.transfer',created_by,from_account)
                            AND private.rabota_in_ledger(rights,'payments.transfer',created_by,to_account))),'[]'),
    'expenses',coalesce((SELECT jsonb_agg(jsonb_build_object('id',f.id,'amount',f.amount,'note',f.note,
        'created_at',f.created_at,'created_by',f.created_by) ORDER BY f.created_at DESC,f.id)
      FROM public.rabota_finance_operations f WHERE f.kind='expense' AND f.voided_at IS NULL
       AND private.rabota_in_ledger(rights,'expenses.enabled',f.created_by,f.payment_method)),'[]')
  ) INTO result;
  -- Read the existing payroll projection, payment decomposition and expense
  -- rows under one snapshot. Output follows profit-report.js reportRow and
  -- awaitsCalculation. The caller never receives the intermediate ledgers.
  IF rights->'reports.profit'='true'::jsonb OR rights->'reports.review'='true'::jsonb THEN
    IF rights->'reports.profit'='true'::jsonb AND to_regprocedure('private.rabota_order_money_projection()') IS NOT NULL THEN
      -- This function is installed by the later, compatible payment migration.
      EXECUTE 'SELECT private.rabota_order_money_projection()' INTO STRICT payments;
    END IF;
    WITH visible AS MATERIALIZED (
      SELECT o.id,o.order_number,o.assigned_user_id,o.service_type,o.paid,o.price,o.travel_amount,o.status,o.created_at
      FROM public.rabota_orders o WHERE actor_role='owner' OR (
        CASE rights->>'orders.scope'
          WHEN 'all' THEN true WHEN 'own' THEN o.created_by=actor
          WHEN 'assigned' THEN o.assigned_user_id=actor OR o.id IN (SELECT private.rabota_own_helper_orders()) END
        AND CASE WHEN rights->'reports.staff'='null'::jsonb THEN CASE actor_role
          WHEN 'manager' THEN o.created_by=actor WHEN 'master' THEN o.assigned_user_id=actor
          ELSE o.id IN (SELECT private.rabota_own_helper_orders()) END
          ELSE (rights->'reports.staff')?o.created_by::text OR (rights->'reports.staff')?o.assigned_user_id::text END)
    ), masters AS MATERIALIZED (
      SELECT p.master_user_id AS id,p.activated_at FROM private.rabota_payroll_policy_v3 p
      UNION SELECT m.master_id,p.activated_at FROM private.rabota_additional_payroll_masters() m
        CROSS JOIN private.rabota_payroll_policy_v3 p
    ), projection AS MATERIALIZED (
      SELECT (item->>'order_id')::uuid AS id,(item->>'company_share')::numeric AS company_share
      FROM masters m CROSS JOIN LATERAL
        jsonb_array_elements(private.rabota_payroll_member_v3(m.id,m.activated_at,false)->'orders') item
    ), travel AS (
      SELECT e.order_id,sum(e.delta) AS earned FROM private.rabota_payroll_travel_events e
      JOIN masters m ON m.id=e.master_user_id GROUP BY e.order_id
    ), manager AS (
      SELECT (value->>'order_id')::uuid AS id,sum((value->>'amount')::numeric) AS fee
      FROM jsonb_array_elements(private.rabota_manager_costs()) WHERE value->>'order_id' IS NOT NULL GROUP BY 1
    ), unique_numbers AS (
      SELECT order_number,(array_agg(id))[1] AS id FROM public.rabota_orders
      WHERE order_number>0 GROUP BY order_number HAVING count(*)=1
    ), costs AS (
      -- Match only a complete expense label, just as linkedExpenseNote does.
      SELECT coalesce(f.order_id,n.id) AS id,sum(f.amount) AS amount
      FROM public.rabota_finance_operations f LEFT JOIN unique_numbers n ON f.order_id IS NULL AND
        n.order_number=substring(f.note FROM '^\[[^\]\r\n]{1,25}\][^\r\n]* · Заказ №([0-9]{1,8})$')::integer
      WHERE f.kind='expense' AND f.voided_at IS NULL AND f.amount>0 GROUP BY 1
    ), breakdown AS (
      SELECT * FROM jsonb_to_recordset(payments) AS x(order_id uuid,wallet boolean,refund_master bigint,master bigint,travel bigint)
    ), rows AS MATERIALIZED (
      SELECT v.id,v.order_number,v.created_at,
        (coalesce(h.payroll_on_hold,false) OR (f.order_id IS NULL AND v.paid AND
           (r.order_id IS NULL OR (p.id IS NULL AND
              (coalesce(v.assigned_user_id=holder,false) OR v.service_type='diagnostic'))))) AS pending,
        round(
          CASE WHEN f.order_id IS NOT NULL AND b.wallet THEN (b.refund_master-b.master-b.travel)::numeric/100
          ELSE CASE WHEN f.order_id IS NOT NULL THEN 0
                    ELSE coalesce(p.company_share,r.amount-v.travel_amount,0) END
             - greatest(0,coalesce(t.earned,0)-
                 CASE WHEN r.order_id IS NOT NULL THEN v.travel_amount ELSE 0 END+
                 CASE WHEN f.order_id IS NOT NULL THEN v.travel_amount ELSE 0 END)
          END
          - CASE WHEN v.service_type='diagnostic' OR b.wallet THEN coalesce(m.fee,0) ELSE 0 END
          - coalesce(c.amount,0),2) AS margin
      FROM visible v
      LEFT JOIN private.rabota_payroll_cutover_holds_v3 h ON h.order_id=v.id
      LEFT JOIN private.rabota_payroll_refunds_v3 f ON f.order_id=v.id
      LEFT JOIN private.rabota_accounting_receipts_v1(NULL::uuid) r ON r.order_id=v.id
      LEFT JOIN projection p ON p.id=v.id
      LEFT JOIN travel t ON t.order_id=v.id
      LEFT JOIN breakdown b ON b.order_id=v.id
      LEFT JOIN manager m ON m.id=v.id
      LEFT JOIN costs c ON c.id=v.id
      WHERE h.payroll_on_hold OR v.paid OR r.order_id IS NOT NULL OR f.order_id IS NOT NULL OR p.id IS NOT NULL OR t.earned<>0 OR c.id IS NOT NULL
       OR (v.service_type='diagnostic' AND v.status='Выполнен' AND v.price=0 AND v.travel_amount=0)
    )
    SELECT result||jsonb_build_object(
      'review',CASE WHEN rights->'reports.review'='true'::jsonb THEN coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'order_id',CASE WHEN detailed THEN v.id END,
          'order_number',CASE WHEN detailed THEN v.order_number END,
          'reason',CASE WHEN detailed THEN h.reason ELSE 'Требует сверки' END))
        FROM visible v JOIN private.rabota_payroll_cutover_holds_v3 h ON h.order_id=v.id),'[]') ELSE '[]' END,
      'profit',CASE WHEN rights->'reports.profit' IS DISTINCT FROM 'true'::jsonb THEN '[]'::jsonb
        WHEN detailed THEN coalesce((SELECT jsonb_agg(jsonb_build_object(
          'order_id',id,'order_number',order_number,'pending',pending,
          'net_profit',CASE WHEN NOT pending THEN margin END) ORDER BY created_at DESC,id)
          FROM rows),'[]')
        ELSE coalesce((SELECT jsonb_agg(to_jsonb(summary) ORDER BY pending) FROM (
             SELECT pending,CASE WHEN NOT pending THEN sum(margin) END AS net_profit
             FROM rows GROUP BY pending) summary),'[]') END)
    INTO result;
  END IF;
  RETURN result;
END $$;
CREATE FUNCTION public.rabota_finance_access_v1() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_finance_access_v1();
REVOKE ALL ON FUNCTION private.rabota_finance_access_v1(),public.rabota_finance_access_v1()
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_finance_access_v1(),public.rabota_finance_access_v1() TO authenticated;



-- Reminder scope is deliberately independent of the order list.
CREATE OR REPLACE FUNCTION private.rabota_require_reminder_access()
RETURNS void LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=''
AS $$ BEGIN
  IF NOT private.rabota_can('reminders.enabled') THEN
    RAISE EXCEPTION 'Нет доступа к напоминаниям' USING ERRCODE='42501';
  END IF;
END $$;
SELECT pg_temp.rabota_guard('private.rabota_reminders()',
  $old$LEFT JOIN private.rabota_handled_reminders h ON h.order_id = o.id$old$,
  $new$LEFT JOIN private.rabota_handled_reminders h ON h.order_id = o.id
    WHERE private.rabota_order_allowed('reminders.enabled',o.id)$new$);
SELECT pg_temp.rabota_guard('private.rabota_handle_reminder(uuid,timestamptz)',
  $old$PERFORM private.rabota_require_reminder_access();$old$,
  $new$IF private.rabota_staff_order_or_push_actor() IS NULL
       OR NOT private.rabota_order_allowed('reminders.process',p_order_id) THEN
      RAISE EXCEPTION 'Нет доступа к обработке напоминания' USING ERRCODE='42501';
    END IF;$new$);

-- Prospect scope. An own card is one the actor originally created. The
-- responsible employee is the creator of the current or repeated inquiry.
CREATE OR REPLACE FUNCTION private.rabota_prospect_access(p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN private.rabota_can_for(p_user_id,'prospects.enabled');
CREATE OR REPLACE FUNCTION private.rabota_require_prospects() RETURNS text
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=''
AS $$
BEGIN
  IF NOT private.rabota_can('prospects.enabled') THEN
    RAISE EXCEPTION 'Нет доступа к потенциальным клиентам' USING ERRCODE='42501';
  END IF;
  RETURN private.rabota_access_actor();
END $$;
CREATE FUNCTION private.rabota_prospect_in_scope(p_card uuid,p_employee uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=''
AS $$
  SELECT CASE private.rabota_my_rights()->>'prospects.scope'
    WHEN 'own' THEN EXISTS(SELECT FROM private.rabota_prospects WHERE id=p_card AND created_by=auth.uid())
    WHEN 'assigned' THEN p_employee=auth.uid()
    WHEN 'all' THEN true ELSE false END
$$;
REVOKE ALL ON FUNCTION private.rabota_prospect_in_scope(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Every list/detail/lookup and idempotent replay reads this same private view.
CREATE OR REPLACE VIEW private.rabota_prospect_cards WITH (security_invoker=true) AS
SELECT p.id,p.name,p.phone,p.version,p.updated_at,p.last_contact,
  i.id AS inquiry_id,i.created_at,i.created_by,i.source,i.comment,i.mode,i.next_date,
  left(i.next_time::text,5) AS next_time,i.attempts,i.status,i.reason,
  private.rabota_prospect_staff_name(m.full_name,m.master_name) AS employee_name,
  CASE WHEN p.locked_until>statement_timestamp() THEN p.locked_by END AS locked_by,
  CASE WHEN p.locked_until>statement_timestamp() THEN p.locked_until END AS locked_until,
  CASE WHEN p.locked_until>statement_timestamp()
       THEN private.rabota_prospect_staff_name(l.full_name,l.master_name) END AS locked_name,
  i.status='active' AND private.rabota_prospect_due(i.mode,i.next_date,i.next_time)<=statement_timestamp() AS due,
  i.status='active' AND private.rabota_prospect_overdue(i.next_date,i.next_time)<statement_timestamp() AS overdue
FROM private.rabota_prospects p
JOIN private.rabota_prospect_inquiries i ON i.prospect_id=p.id AND i.is_current
LEFT JOIN public.rabota_members m ON m.user_id=i.created_by
LEFT JOIN public.rabota_members l ON l.user_id=p.locked_by
WHERE p.archived_at IS NULL AND (SELECT private.rabota_can('prospects.enabled'))
  AND CASE (SELECT private.rabota_my_rights()->>'prospects.scope') WHEN 'own' THEN p.created_by=(SELECT auth.uid())
      WHEN 'assigned' THEN i.created_by=(SELECT auth.uid()) WHEN 'all' THEN true ELSE false END;
REVOKE ALL ON private.rabota_prospect_cards FROM PUBLIC,anon,authenticated,service_role;

SELECT pg_temp.rabota_guard('private.rabota_prospect_read(jsonb)',
  $old$WHERE private.rabota_prospect_access(m.user_id)$old$,
  $new$WHERE private.rabota_prospect_access(m.user_id) AND (
     (SELECT private.rabota_my_rights()->>'prospects.scope')='all' OR m.user_id=auth.uid()
     OR m.user_id IN (SELECT created_by FROM private.rabota_prospect_cards))$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_read(jsonb)',
  $old$WHERE i.is_current AND i.status='active'$old$,
  $new$WHERE i.is_current AND i.status='active'
       AND ((SELECT private.rabota_my_rights()->>'prospects.scope')='all'
            OR private.rabota_prospect_in_scope(i.prospect_id,i.created_by))$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_read(jsonb)',
  $old$can_orders := actor_role='owner' OR NOT EXISTS (
    SELECT FROM public.rabota_module_visibility v
    WHERE v.user_id=auth.uid() AND 'orders'=ANY(v.hidden_modules));$old$,
  $new$can_orders := private.rabota_can('orders.full');$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_read(jsonb)',
  $old$(actor_role IN ('owner','manager') OR o.assigned_user_id=auth.uid())$old$,
  $new$private.rabota_order_allowed('orders.full',o.id)$new$,2);
SELECT pg_temp.rabota_guard('private.rabota_prospect_read(jsonb)',
  $old$WHERE e.prospect_id=(item->>'id')::uuid;$old$,
  $new$WHERE e.prospect_id=(item->>'id')::uuid AND (SELECT private.rabota_can('prospects.history'))
      AND ((SELECT private.rabota_my_rights()->>'prospects.scope')<>'assigned' OR EXISTS(
        SELECT FROM private.rabota_prospect_inquiries i WHERE i.id=e.inquiry_id AND i.created_by=auth.uid()));$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_write(jsonb)',
  $old$IF op='archive' AND actor_role<>'owner' THEN
    RAISE EXCEPTION 'Архивирование доступно владельцу' USING ERRCODE='42501';$old$,
  $new$IF private.rabota_staff_order_or_push_actor() IS NULL
     OR NOT private.rabota_can(CASE WHEN op IN ('create','repeat') THEN 'prospects.create'
       WHEN op='archive' THEN 'prospects.archive' WHEN op='edit' THEN 'prospects.edit' ELSE 'prospects.process' END) THEN
    RAISE EXCEPTION 'Нет доступа к действию с обращением' USING ERRCODE='42501';$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_write(jsonb)',
  $old$before_change := inquiry;$old$,
  $new$IF NOT private.rabota_prospect_in_scope(card.id,inquiry.created_by) THEN
      RAISE EXCEPTION 'Нет доступа к обращению' USING ERRCODE='42501';
    END IF;
    before_change := inquiry;$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_record_order(jsonb,uuid,int,boolean)',
  $old$IF actor_role<>'owner' AND EXISTS (SELECT FROM public.rabota_module_visibility v
      WHERE v.user_id=actor AND 'orders'=ANY(v.hidden_modules)) THEN$old$,
  $new$IF private.rabota_staff_order_or_push_actor() IS NULL OR NOT private.rabota_can('prospects.book') THEN$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_record_order(jsonb,uuid,int,boolean)',
  $old$WHERE i.id=p_inquiry_id AND p.archived_at IS NULL FOR UPDATE OF p;$old$,
  $new$WHERE i.id=p_inquiry_id AND p.archived_at IS NULL
    AND private.rabota_prospect_in_scope(p.id,i.created_by) FOR UPDATE OF p;$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_record_order(jsonb,uuid,int,boolean)',
  $old$(actor_role IN ('manager','owner') OR o.assigned_user_id=actor)$old$,
  $new$private.rabota_order_allowed('orders.create',o.id)$new$);

-- Source reports preserve the two original attribution rules. With detail
-- disabled the ID cannot be used to deep-link an order; amounts are optional.
CREATE OR REPLACE FUNCTION private.rabota_order_sources_v1()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor uuid:=auth.uid();
  actor_role text:=private.rabota_access_actor();
  rights jsonb:=private.rabota_my_rights();
  staff jsonb:=rights->'reports.staff';
BEGIN
  IF rights->'reports.sources' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'Нет доступа к отчёту по источникам' USING ERRCODE='42501';
  END IF;
  RETURN (
    SELECT jsonb_build_object('role',actor_role,'user_id',actor,'orders',
      coalesce(jsonb_agg(jsonb_build_object(
        'id',CASE WHEN rights->'reports.details'='true'::jsonb THEN o.id ELSE gen_random_uuid() END,
        'client_source',o.client_source,'created_at',o.created_at,'status',o.status,
        'paid_at',r.paid_at,'amount',CASE WHEN rights->'reports.amounts'='true'::jsonb THEN r.amount END,
        'cancelled_at',CASE WHEN o.status='Отменён' THEN coalesce(f.refunded_at,c.cancelled_at) END
      ) ORDER BY o.id),'[]'::jsonb))
    FROM public.rabota_orders o
    LEFT JOIN private.rabota_order_cancellations c ON c.order_id=o.id
    LEFT JOIN private.rabota_payroll_refunds_v3 f ON f.order_id=o.id
    LEFT JOIN private.rabota_accounting_receipts_v1(NULL::uuid) r
      ON r.order_id=o.id AND o.status='Выполнен' AND f.order_id IS NULL
    WHERE actor_role='owner' OR (
      CASE rights->>'orders.scope'
        WHEN 'all' THEN true WHEN 'own' THEN o.created_by=actor
        WHEN 'assigned' THEN o.assigned_user_id=actor OR o.id IN (SELECT private.rabota_own_helper_orders()) END
      AND CASE WHEN staff='null'::jsonb THEN CASE actor_role
        WHEN 'manager' THEN o.created_by=actor WHEN 'master' THEN o.assigned_user_id=actor
        ELSE o.id IN (SELECT private.rabota_own_helper_orders()) END
        ELSE (staff?o.created_by::text OR staff?o.assigned_user_id::text) END)
  );
END $$;

SELECT pg_temp.rabota_guard('private.rabota_prospect_report()',
  $old$IF actor IS NULL OR private.rabota_my_role() IS DISTINCT FROM 'owner' THEN$old$,
  $new$IF NOT private.rabota_can('reports.prospects') THEN$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_report()',
  $old$actor uuid := auth.uid();$old$,
  $new$actor uuid := auth.uid();
  rights jsonb:=private.rabota_my_rights();
  show_details boolean:=rights->'reports.details'='true'::jsonb;
  is_owner boolean:=private.rabota_access_actor()='owner';$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_report()',
  $old$coalesce(nullif(btrim(p.name),''),p.phone) AS client,$old$,
  $new$CASE WHEN show_details THEN coalesce(nullif(btrim(p.name),''),p.phone) END AS client,$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_report()',
  $old$WHERE p.archived_at IS NULL$old$,
  $new$WHERE p.archived_at IS NULL AND (
          is_owner OR (CASE rights->>'prospects.scope' WHEN 'all' THEN true WHEN 'own' THEN p.created_by=actor
            WHEN 'assigned' THEN i.created_by=actor END
            AND CASE WHEN rights->'reports.staff'='null'::jsonb THEN i.created_by=actor
                ELSE (rights->'reports.staff')?i.created_by::text END))$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_report()',
  $old$'role','owner','user_id',actor$old$,$new$'role',private.rabota_access_actor(),'user_id',actor$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_report()',
  $old$WHERE m.role IN ('owner','master','manager')$old$,
  $new$WHERE m.role IN ('owner','master','manager','helper') AND (is_owner OR (show_details AND
        (m.user_id=actor OR (rights->'reports.staff')?m.user_id::text)))$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_report()',
  $old$'id',l.order_id,'inquiry_id',l.inquiry_id$old$,
  $new$'id',CASE WHEN show_details AND private.rabota_order_allowed('orders.full',l.order_id)
                      THEN l.order_id ELSE gen_random_uuid() END,'inquiry_id',l.inquiry_id$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_report()',
  $old$'paid_at',r.paid_at,'amount',r.amount$old$,
  $new$'paid_at',r.paid_at,'amount',CASE WHEN rights->'reports.amounts'='true'::jsonb THEN r.amount END$new$);



-- MOBA tasks remain personal. Delegation never changes the owner of a plan.
ALTER POLICY rabota_staff_session_scope ON public.rabota_growth_plan
 USING (owner_id=(SELECT auth.uid()) AND (SELECT private.rabota_can('growth.enabled')))
 WITH CHECK (owner_id=(SELECT auth.uid()) AND (SELECT private.rabota_can('growth.edit')));
ALTER POLICY growth_owner_read ON public.rabota_growth_plan USING (owner_id=(SELECT auth.uid()));
ALTER POLICY growth_owner_checkoff ON public.rabota_growth_plan
 USING (owner_id=(SELECT auth.uid()) AND (SELECT private.rabota_can('growth.edit')))
 WITH CHECK (owner_id=(SELECT auth.uid()));
GRANT UPDATE(completed,completed_at,updated_at) ON public.rabota_growth_plan TO authenticated;
SELECT pg_temp.rabota_guard('public.rabota_growth_create_item_v1(uuid,text,text,text,date,uuid,numeric)',
  $old$actor IS NULL OR private.rabota_my_role() IS DISTINCT FROM 'owner'$old$,
  $new$private.rabota_staff_order_or_push_actor() IS NULL OR NOT private.rabota_can('growth.create')$new$);

-- A booking may need prices and durations. It never needs a manager fee or
-- payroll rate unless the corresponding business settings section is granted.
CREATE OR REPLACE FUNCTION public.rabota_business_settings_v1(p_services boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE rights jsonb:=private.rabota_my_rights();
BEGIN
  IF rights='{}'::jsonb THEN RAISE EXCEPTION 'Нет доступа к настройкам' USING ERRCODE='42501'; END IF;
  RETURN coalesce((
    SELECT jsonb_object_agg(section,jsonb_build_object('revision',revision,'settings',
      CASE WHEN section='diagnostic' AND rights->'business.diagnostic' IS DISTINCT FROM 'true'::jsonb
        THEN settings-ARRAY['ratePercent','managerFee'] ELSE settings END))
    FROM (
      SELECT DISTINCT ON (section) section,revision,settings
      FROM private.rabota_business_settings_versions
      WHERE (rights->('business.'||section)='true'::jsonb
         OR (section IN ('pricing','schedule','diagnostic') AND rights->'orders.full'='true'::jsonb)
         OR (section='payments' AND (rights->'orders.full'='true'::jsonb OR rights->'payments.enabled'='true'::jsonb))
         OR (section='expenses' AND rights->'expenses.enabled'='true'::jsonb))
        AND (section<>'diagnostic' OR p_services IS TRUE)
      ORDER BY section,revision DESC
    ) AS current_settings
  ),'{}'::jsonb);
END $$;
SELECT pg_temp.rabota_guard('public.rabota_business_settings_history_v1(text,int)',
 $old$private.rabota_my_role() IS DISTINCT FROM 'owner'$old$,
 $new$NOT private.rabota_can('business.history') OR NOT private.rabota_can('business.'||p_section)$new$);
SELECT pg_temp.rabota_guard('public.rabota_business_settings_save_v1(text,int,jsonb,uuid,int)',
 $old$actor IS NULL OR private.rabota_my_role() IS DISTINCT FROM 'owner'$old$,
 $new$private.rabota_staff_order_or_push_actor() IS NULL OR NOT private.rabota_can('business.'||p_section)
       OR NOT private.rabota_can(CASE WHEN p_restore_revision IS NULL THEN 'business.edit' ELSE 'business.restore' END)$new$);

-- Chats with a changed access revision disappear from an employee's data.
-- Historical owner conversations retain their original scope. Table checks
-- cover the raw PostgREST endpoints, not just the Vercel assistant.
ALTER TABLE public.rabota_ai_chats ADD COLUMN access_revision integer;
CREATE FUNCTION private.rabota_current_access_revision() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
RETURN (SELECT staff_revision FROM public.rabota_members WHERE user_id=auth.uid()
        AND role=private.rabota_access_actor());
REVOKE ALL ON FUNCTION private.rabota_current_access_revision() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_current_access_revision() TO authenticated;
ALTER TABLE public.rabota_ai_chats ALTER COLUMN access_revision SET DEFAULT private.rabota_current_access_revision();
REVOKE TRUNCATE,REFERENCES,TRIGGER ON public.rabota_ai_chats,public.rabota_ai_messages FROM authenticated,anon;
ALTER POLICY rabota_staff_session_scope ON public.rabota_ai_chats
 USING (owner_id=(SELECT auth.uid()) AND (SELECT private.rabota_can('ai.enabled'))
   AND ((SELECT private.rabota_my_role())='owner' OR access_revision=(SELECT private.rabota_current_access_revision())))
 WITH CHECK (owner_id=(SELECT auth.uid()) AND (SELECT private.rabota_can('ai.chat'))
   AND ((SELECT private.rabota_my_role())='owner' OR access_revision=(SELECT private.rabota_current_access_revision())));
ALTER POLICY rabota_staff_session_scope ON public.rabota_ai_messages
 USING (owner_id=(SELECT auth.uid()) AND chat_id IN (SELECT id FROM public.rabota_ai_chats))
 WITH CHECK (owner_id=(SELECT auth.uid()) AND (SELECT private.rabota_can('ai.chat'))
   AND chat_id IN (SELECT id FROM public.rabota_ai_chats));
CREATE POLICY rabota_personal_chat_read ON public.rabota_ai_chats FOR SELECT TO authenticated
 USING (owner_id=(SELECT auth.uid()));
CREATE POLICY rabota_personal_chat_write ON public.rabota_ai_chats FOR ALL TO authenticated
 USING (owner_id=(SELECT auth.uid()) AND (SELECT private.rabota_can('ai.chat')))
 WITH CHECK (owner_id=(SELECT auth.uid()) AND (SELECT private.rabota_can('ai.chat')));
CREATE POLICY rabota_personal_message_read ON public.rabota_ai_messages FOR SELECT TO authenticated
 USING (owner_id=(SELECT auth.uid()));
CREATE POLICY rabota_personal_message_write ON public.rabota_ai_messages FOR INSERT TO authenticated
 WITH CHECK (owner_id=(SELECT auth.uid()) AND (SELECT private.rabota_can('ai.chat')));

-- A delegated chat receives action switches only. Owner instructions and
-- historical versions remain private.
SELECT pg_temp.rabota_guard('public.rabota_ai_settings_snapshot(boolean)',
  $old$IF private.rabota_my_role() IS DISTINCT FROM 'owner' THEN$old$,
  $new$IF private.rabota_can('ai.chat') AND private.rabota_access_actor()<>'owner'
     AND p_include_history IS FALSE THEN
    SELECT * INTO current_settings FROM private.rabota_ai_settings ORDER BY revision DESC LIMIT 1;
    RETURN jsonb_build_object('revision',coalesce(current_settings.revision,0),'instructions','',
      'allow_create',coalesce(current_settings.allow_create,true) AND private.rabota_can('ai.create'),
      'allow_move',coalesce(current_settings.allow_move,true) AND private.rabota_can('ai.reschedule'));
  END IF;
  IF private.rabota_my_role() IS DISTINCT FROM 'owner' THEN$new$);

-- The shell uses the guarded prepare v3 -> v2 and confirm v2 path. Retire
-- earlier name-only implementations with no session or current-rights check.
REVOKE EXECUTE ON FUNCTION public.rabota_ai_prepare_order(text,text,text,text,text,text,text,numeric,text,text),
  public.rabota_ai_confirm_order(uuid) FROM PUBLIC,anon,authenticated;
SELECT pg_temp.rabota_guard('public.rabota_ai_prepare_order_v3(text,text,text,text,text,text,text,numeric,text,text,int,int,numeric)',
  $old$v_owner IS NULL OR (SELECT private.rabota_my_role()) IS DISTINCT FROM 'owner'$old$,
  $new$private.rabota_staff_order_or_push_actor() IS NULL OR NOT private.rabota_can('ai.chat')$new$);
DO $ai$
DECLARE sig regprocedure:='public.rabota_ai_prepare_order_v2(text,text,text,text,text,text,text,numeric,text,text,int,int)';
BEGIN
 PERFORM pg_temp.rabota_guard(sig,
  $old$if v_user is null or not exists(
  select 1 from public.rabota_members m where m.user_id=v_user and m.role='owner' and m.active
 ) then$old$,
  $new$if private.rabota_staff_order_or_push_actor() IS NULL
    OR NOT private.rabota_can(CASE WHEN v_action='move' THEN 'ai.reschedule' ELSE 'ai.create' END)
    THEN$new$);
 PERFORM pg_temp.rabota_guard(sig,
  $old$from public.rabota_orders o where lower($old$,
  $new$from public.rabota_orders o where private.rabota_order_allowed('orders.full',o.id) AND lower($new$,2);
 PERFORM pg_temp.rabota_guard(sig,
  $old$select o.name||' ('||to_char(o.appointment_time,'HH24:MI')||')' into v_conflict$old$,
  $replace$select CASE WHEN private.rabota_order_allowed('orders.full',o.id) THEN o.name ELSE 'Визит' END
      ||' ('||to_char(o.appointment_time,'HH24:MI')||')' into v_conflict$replace$);
END $ai$;
DO $ai$
DECLARE sig regprocedure:='public.rabota_ai_confirm_order_v2(uuid,boolean)';
BEGIN
 PERFORM pg_temp.rabota_guard(sig,
  $old$if v_user is null or not exists(
  select 1 from public.rabota_members m where m.user_id=v_user and m.role='owner' and m.active
 ) then$old$,
  $new$if private.rabota_staff_order_or_push_actor() IS NULL OR NOT private.rabota_can('ai.confirm')
     OR (p_allow_tight_schedule AND private.rabota_access_actor()<>'owner') THEN$new$);
 PERFORM pg_temp.rabota_guard(sig,
  $old$if d.state='applied' then$old$,
  $new$if NOT private.rabota_can(CASE WHEN d.action='move' THEN 'ai.reschedule' ELSE 'ai.create' END)
       OR (d.action='move' AND NOT private.rabota_order_allowed('orders.reschedule',d.target_order_id))
       OR (d.state='applied' AND NOT private.rabota_order_allowed('orders.full',d.result_order_id)) THEN
     RAISE EXCEPTION 'Нет доступа к этому действию' USING ERRCODE='42501';
   END IF;
   if d.state='applied' then$new$);
 PERFORM pg_temp.rabota_guard(sig,
  $old$select o.name into other_name$old$,
  $new$select CASE WHEN private.rabota_order_allowed('orders.full',o.id) THEN o.name ELSE 'Визит' END into other_name$new$);
 PERFORM pg_temp.rabota_guard(sig,
  $old$select o.name||' ('$old$,
  $new$select CASE WHEN private.rabota_order_allowed('orders.full',o.id) THEN o.name ELSE 'Визит' END||' ('$new$);
 PERFORM pg_temp.rabota_guard(sig,
  $old$update public.rabota_ai_order_drafts set state='applied'$old$,
  $new$if not private.rabota_order_allowed('orders.full',result_id) then
    raise exception 'Изменение вышло за разрешённую область' using errcode='42501';
   end if;
   update public.rabota_ai_order_drafts set state='applied'$new$);
END $ai$;

-- Same-transaction AI creation applies its agreed travel price once.
SELECT pg_temp.rabota_guard('private.rabota_ai_apply_order_travel()',
  $old$OR (SELECT private.rabota_my_role()) IS DISTINCT FROM 'owner' THEN$old$,
  $new$OR NOT private.rabota_can('ai.confirm') OR NOT private.rabota_can('ai.create') THEN$new$);
SELECT pg_temp.rabota_guard('private.rabota_authorize_order_write()',
  $old$IF ((to_jsonb(NEW)-changed) IS DISTINCT FROM (to_jsonb(OLD)-changed)$old$,
  $new$IF TG_OP='UPDATE' AND pg_trigger_depth()>1 AND OLD.created_by=auth.uid()
         AND OLD.created_at=transaction_timestamp() AND OLD.travel_amount=0
         AND rights->'ai.create'='true'::jsonb AND rights->'ai.confirm'='true'::jsonb THEN
      changed:=array_append(changed,'travel_amount');
    END IF;
    IF ((to_jsonb(NEW)-changed) IS DISTINCT FROM (to_jsonb(OLD)-changed)$new$);



-- A stale client can no longer overwrite a personalized profile using the
-- previous visibility-only editor. The original owner lifecycle remains intact.
SELECT pg_temp.rabota_guard('private.rabota_staff_update(uuid,text,integer,uuid,text,text,text,text[],text[])',
  $old$WHEN 'permissions' THEN$old$,
  $new$WHEN 'permissions' THEN
      IF EXISTS(SELECT FROM private.rabota_access_overrides WHERE user_id=p_user_id) THEN
        RAISE EXCEPTION 'Обновите CRM и используйте персональные права' USING ERRCODE='40001';
      END IF;$new$);
SELECT pg_temp.rabota_guard('private.rabota_staff_check_push_write()',
  $old$private.rabota_staff_order_or_push_actor() IS DISTINCT FROM 'master' THEN$old$,
  $new$private.rabota_staff_order_or_push_actor() IS DISTINCT FROM 'master'
       OR NOT private.rabota_can('settings.notifications') OR NOT private.rabota_can('orders.full') THEN$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_push_device(text,jsonb)',
  $old$IF actor IS NULL OR private.rabota_my_role() IS NULL OR$old$,
  $new$IF actor IS NULL OR private.rabota_access_actor() IS NULL OR
     (p_action='enable' AND NOT private.rabota_can('settings.notifications')) OR$new$);



-- Session checks on legacy RPCs which previously used a bare auth.uid().
SELECT pg_temp.rabota_guard('public.rabota_delete_order(uuid)',
  $old$IF auth.uid() IS NULL OR NOT EXISTS ($old$,
  $new$IF private.rabota_staff_order_or_push_actor() IS DISTINCT FROM 'owner' OR NOT EXISTS ($new$);
SELECT pg_temp.rabota_guard('private.rabota_staff_accept_invite(text)',
  $old$IF v_actor IS NULL THEN$old$,
  $new$IF v_actor IS NULL OR NOT private.rabota_staff_session_valid(NULL) THEN$new$);
SELECT pg_temp.rabota_guard('private.rabota_staff_request_access()',
  $old$SELECT lower(btrim(u.email)) INTO v_email$old$,
  $new$IF NOT private.rabota_staff_session_valid(NULL) THEN
    RAISE EXCEPTION 'Войдите в CRM повторно' USING ERRCODE='42501';
  END IF;
  SELECT lower(btrim(u.email)) INTO v_email$new$);

-- Check the actual recipient on old Web Push paths too. The assignment
-- queue carries no new event for employees without this order or notifications.
SELECT pg_temp.rabota_guard('private.rabota_record_assigned_notification()',
 $old$insert into public.rabota_order_notifications$old$,
 $new$if not private.rabota_can_for(new.assigned_user_id,'settings.notifications')
       or not private.rabota_can_for(new.assigned_user_id,'orders.full')
       or (private.rabota_rights_for(new.assigned_user_id)->>'orders.scope'='own'
           and new.created_by is distinct from new.assigned_user_id) then return new; end if;
    insert into public.rabota_order_notifications$new$);
CREATE POLICY rabota_personal_push_scope ON public.rabota_push_subscriptions AS RESTRICTIVE
 FOR SELECT TO authenticated USING (
    (SELECT private.rabota_can('settings.notifications')) AND (SELECT private.rabota_can('orders.full'))
 );
SELECT pg_temp.rabota_guard('private.rabota_prospect_delivery(uuid,text,uuid,text,integer)',
 $old$ELSIF private.rabota_prospect_access(contact.created_by) IS NOT TRUE THEN$old$,
 $new$ELSIF private.rabota_prospect_access(contact.created_by) IS NOT TRUE
     OR NOT private.rabota_can_for(contact.created_by,'settings.notifications')
     OR (private.rabota_rights_for(contact.created_by)->>'prospects.scope'='own' AND NOT EXISTS(
          SELECT FROM private.rabota_prospects p WHERE p.id=contact.prospect_id AND p.created_by=contact.created_by
        )) THEN$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_delivery(uuid,text,uuid,text,integer)',
 $old$WHERE d.user_id=contact.created_by AND$old$,
 $new$WHERE d.user_id=contact.created_by AND (s.not_after IS NULL OR s.not_after>statement_timestamp()) AND$new$);

-- A proposed assignment must also be authorized at preview time. A permitted
-- reschedule can leave an existing assignee unchanged.
SELECT pg_temp.rabota_guard('public.rabota_ai_prepare_order_v2(text,text,text,text,text,text,text,numeric,text,text,int,int)',
 $old$where m.active and m.role='master' and lower(btrim(m.master_name))=lower(btrim(v_master))$old$,
 $new$where m.active and m.role='master' and lower(btrim(m.master_name))=lower(btrim(v_master))
   and (private.rabota_can('orders.assign') or (v_action='create' and m.user_id=v_user)
        or (v_action='move' and m.user_id=v_old.assigned_user_id))$new$);



-- In a non-detailed report preserve relationships and counts using per-read
-- identifiers. No client, order, staff or inquiry identifier is reusable.
SELECT pg_temp.rabota_guard('private.rabota_prospect_report()',
 $old$SELECT i.id,i.prospect_id,i.source,i.created_at,i.created_by,i.is_repeat,i.status,i.mode,$old$,
 $new$SELECT i.id,
             CASE WHEN show_details THEN i.id ELSE gen_random_uuid() END AS report_id,
             CASE WHEN show_details THEN i.prospect_id::text ELSE dense_rank() OVER (ORDER BY i.prospect_id)::text END AS prospect_id,
             i.source,i.created_at,CASE WHEN show_details THEN i.created_by END AS created_by,i.is_repeat,i.status,i.mode,$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_report()',
 $old$jsonb_agg(i ORDER BY i.created_at DESC,i.id)$old$,
 $new$jsonb_agg((to_jsonb(i)-'report_id')||jsonb_build_object('id',i.report_id) ORDER BY i.created_at DESC,i.id)$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_report()',
 $old$'id',e.id::text,'inquiry_id',e.inquiry_id,'created_at',e.created_at,'actor_id',e.actor_id$old$,
 $new$'id',CASE WHEN show_details THEN e.id::text ELSE gen_random_uuid()::text END,
          'inquiry_id',i.report_id,'created_at',e.created_at,'actor_id',CASE WHEN show_details THEN e.actor_id END$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_report()',
 $old$'inquiry_id',l.inquiry_id,'created_by',l.created_by$old$,
 $new$'inquiry_id',i.report_id,'created_by',CASE WHEN show_details THEN l.created_by END$new$);
SELECT pg_temp.rabota_guard('private.rabota_prospect_report()',
 $old$ON r.order_id=l.order_id AND o.status='Выполнен' AND f.order_id IS NULL$old$,
 $new$ON r.order_id=l.order_id AND o.status='Выполнен' AND f.order_id IS NULL
        WHERE is_owner OR private.rabota_order_allowed('orders.full',l.order_id)$new$);


DROP FUNCTION pg_temp.rabota_guard(regprocedure,text,text,int);
NOTIFY pgrst,'reload schema';
COMMIT;
