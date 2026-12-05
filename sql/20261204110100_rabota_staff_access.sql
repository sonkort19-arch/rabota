-- Apply after the staff lifecycle migration and the current CRM RLS policies.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- The accounting cutover retired these write paths. In particular, the old
-- partial handoff RPC checked only the membership row, independently of Auth
-- sessions. Reject an outdated ledger schema before applying access changes.
DO $preflight$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM unnest(ARRAY[
      'public.rabota_cash_distribute(uuid)',
      'public.rabota_cash_submit(uuid)',
      'public.rabota_cash_confirm(uuid)',
      'public.rabota_cash_submit_amount(numeric,uuid,uuid)',
      'public.rabota_cash_confirm_amount(uuid,numeric,numeric)'
    ]) AS legacy(signature)
    WHERE to_regprocedure(legacy.signature) IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Обнаружены устаревшие функции записи передач наличных. Проверьте переход на действующий учёт'
      USING ERRCODE = '55000';
  END IF;
END;
$preflight$;

-- Keep authorization local to this CRM, which shares GoTrue with other apps.
ALTER TABLE public.rabota_members ADD COLUMN staff_sessions_revoked_at timestamptz;
UPDATE public.rabota_members SET staff_sessions_revoked_at = clock_timestamp()
WHERE blocked_at IS NOT NULL OR archived_at IS NOT NULL;

CREATE FUNCTION private.rabota_staff_session_valid(p_revoked_at timestamptz)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = ''
RETURN p_revoked_at IS NULL OR EXISTS (
  SELECT 1 FROM auth.sessions AS session
  WHERE session.id = CASE
    WHEN (SELECT auth.jwt() ->> 'session_id') ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    THEN (SELECT auth.jwt() ->> 'session_id')::uuid
  END
    AND session.user_id = (SELECT auth.uid())
    AND session.created_at > p_revoked_at
);

CREATE OR REPLACE FUNCTION private.rabota_my_role()
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT member.role
  FROM public.rabota_members AS member
  WHERE member.user_id = (SELECT auth.uid()) AND member.active
    AND member.blocked_at IS NULL AND member.archived_at IS NULL
    AND private.rabota_staff_session_valid(member.staff_sessions_revoked_at)
$function$;

CREATE FUNCTION private.rabota_staff_stamp_revocation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  NEW.staff_sessions_revoked_at := OLD.staff_sessions_revoked_at;
  IF OLD.active AND NOT NEW.active THEN
    NEW.staff_sessions_revoked_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER rabota_staff_stamp_revocation
  BEFORE UPDATE ON public.rabota_members
  FOR EACH ROW EXECUTE FUNCTION private.rabota_staff_stamp_revocation();

CREATE FUNCTION private.rabota_staff_disable_subscriptions()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  UPDATE public.rabota_push_subscriptions
  SET active = false, updated_at = clock_timestamp()
  WHERE user_id = NEW.user_id AND active;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER rabota_staff_disable_subscriptions
  AFTER UPDATE ON public.rabota_members
  FOR EACH ROW
  WHEN (OLD.active AND OLD.role = 'master' AND (NOT NEW.active OR NEW.role <> 'master'))
  EXECUTE FUNCTION private.rabota_staff_disable_subscriptions();

-- Serialize writes authorized by an employee with changes to that employee.
-- A refresh of a pre-block Auth session retains its original session ID.
CREATE FUNCTION private.rabota_staff_order_or_push_actor()
RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT member.role
  FROM public.rabota_members AS member
  WHERE member.user_id = (SELECT auth.uid()) AND member.active
    AND member.blocked_at IS NULL AND member.archived_at IS NULL
    AND private.rabota_staff_session_valid(member.staff_sessions_revoked_at)
  FOR SHARE OF member
$function$;

CREATE FUNCTION private.rabota_staff_check_push_write()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  -- A lifecycle transaction may deactivate another user's subscription.
  -- The service worker also marks expired subscriptions inactive.
  IF TG_OP = 'UPDATE' AND NEW.active IS FALSE AND NEW.user_id = OLD.user_id
     AND NEW.endpoint = OLD.endpoint AND NEW.subscription = OLD.subscription THEN
    RETURN NEW;
  END IF;
  IF auth.uid() IS NOT NULL OR current_setting('role', true) IN ('anon', 'authenticated') THEN
    IF private.rabota_staff_order_or_push_actor() IS DISTINCT FROM 'master' THEN
      RAISE EXCEPTION 'Доступ к уведомлениям закрыт' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER rabota_staff_check_push_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.rabota_push_subscriptions
  FOR EACH ROW EXECUTE FUNCTION private.rabota_staff_check_push_write();

-- Extend the existing name-to-membership link. Existing assignments are kept
-- during subsequent editing, including when a master is blocked or changes role.
CREATE OR REPLACE FUNCTION private.rabota_link_master()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  actor_role text;
  requested_id uuid := NEW.assigned_user_id;
  requested_name text := lower(btrim(coalesce(NEW.master, '')));
BEGIN
  IF auth.uid() IS NOT NULL OR current_setting('role', true) IN ('anon', 'authenticated') THEN
    actor_role := private.rabota_staff_order_or_push_actor();
    IF actor_role IS NULL OR actor_role NOT IN ('owner', 'manager', 'master') THEN
      RAISE EXCEPTION 'Доступ к заказам закрыт' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.master IS NOT DISTINCT FROM OLD.master
      AND NEW.assigned_user_id IS NOT DISTINCT FROM OLD.assigned_user_id THEN
      RETURN NEW;
    END IF;
    IF NEW.master IS DISTINCT FROM OLD.master
      AND NEW.assigned_user_id IS NOT DISTINCT FROM OLD.assigned_user_id THEN
      requested_id := NULL; -- The order form sends only the changed master name.
    END IF;
  END IF;

  NEW.assigned_user_id := NULL;
  IF requested_name <> '' THEN
    -- Keep accepting arbitrary external names as unlinked assignments. A
    -- registered alias can only be used while its membership is assignable.
    BEGIN
      SELECT member.user_id INTO STRICT NEW.assigned_user_id
      FROM public.rabota_members AS member
      WHERE lower(btrim(member.master_name)) = requested_name
        AND member.role = 'master' AND member.active
        AND member.blocked_at IS NULL AND member.archived_at IS NULL
      FOR SHARE OF member;
    EXCEPTION
      WHEN no_data_found THEN NULL;
      WHEN too_many_rows THEN
        RAISE EXCEPTION 'Имя соответствует нескольким мастерам' USING ERRCODE = '23514';
    END;
    IF NEW.assigned_user_id IS NULL AND EXISTS (
      SELECT 1 FROM public.rabota_members AS member
      WHERE lower(btrim(member.master_name)) = requested_name
    ) THEN
      RAISE EXCEPTION 'Мастер недоступен для назначения' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF requested_id IS NOT NULL AND NEW.assigned_user_id IS DISTINCT FROM requested_id THEN
    RAISE EXCEPTION 'Мастер недоступен для назначения' USING ERRCODE = '23514';
  END IF;
  IF actor_role = 'master' AND NEW.assigned_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Заказ можно назначить только себе' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER rabota_link_master_trigger ON public.rabota_orders;
CREATE TRIGGER rabota_link_master_trigger
  BEFORE INSERT OR UPDATE ON public.rabota_orders
  FOR EACH ROW EXECUTE FUNCTION private.rabota_link_master();

CREATE FUNCTION private.rabota_staff_assignable_masters()
RETURNS TABLE (master_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  actor_role text := private.rabota_my_role();
BEGIN
  IF actor_role IS NULL OR actor_role NOT IN ('owner', 'manager') OR (
    actor_role = 'manager' AND EXISTS (
      SELECT 1 FROM public.rabota_module_visibility AS visibility
      WHERE visibility.user_id = auth.uid() AND 'orders' = ANY(visibility.hidden_modules)
    )
  ) THEN
    RAISE EXCEPTION 'Список мастеров недоступен' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT min(btrim(member.master_name))
    FROM public.rabota_members AS member
    WHERE member.active AND member.role = 'master' AND btrim(member.master_name) <> ''
      AND member.blocked_at IS NULL AND member.archived_at IS NULL
    GROUP BY lower(btrim(member.master_name)) HAVING count(*) = 1
    ORDER BY 1;
END;
$function$;

CREATE FUNCTION public.rabota_assignable_masters()
RETURNS TABLE (master_name text)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT master.master_name FROM private.rabota_staff_assignable_masters() AS master
$function$;

-- Keep all pre-existing permissive predicates. Restrictive policies are ANDed
-- with them, including older policies that validate identity but not status.
DO $policies$
DECLARE
  target record;
  predicate text;
  actor_role constant text := '(SELECT private.rabota_my_role())';
  actor_id constant text := '(SELECT auth.uid())';
  columns text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS relation
    WHERE relation.relnamespace = 'public'::regnamespace
      AND relation.relname LIKE 'rabota\_%'
      AND relation.relkind IN ('v', 'm')
      AND (has_any_column_privilege('authenticated', relation.oid, 'SELECT')
        OR has_any_column_privilege('anon', relation.oid, 'SELECT'))
      AND (relation.relkind = 'm'
        OR NOT coalesce(relation.reloptions @> ARRAY['security_invoker=true'], false))
  ) THEN
    RAISE EXCEPTION 'Проверьте доступ к представлениям CRM перед обновлением прав';
  END IF;
  FOR target IN
    SELECT relation.oid, relation.relname, relation.relrowsecurity
    FROM pg_catalog.pg_class AS relation
    WHERE relation.relnamespace = 'public'::regnamespace
      AND relation.relname LIKE 'rabota\_%'
      AND relation.relkind IN ('r', 'p')
  LOOP
    IF NOT target.relrowsecurity THEN
      RAISE EXCEPTION 'Для таблицы CRM % требуется политика RLS', target.relname;
    END IF;
    predicate := CASE target.relname
      WHEN 'rabota_members' THEN format('%1$s = ''owner'' OR (user_id = %2$s AND (NOT active OR %1$s IS NOT NULL))', actor_role, actor_id)
      WHEN 'rabota_orders' THEN format('%1$s IN (''owner'', ''manager'') OR (%1$s = ''master'' AND assigned_user_id = %2$s)', actor_role, actor_id)
      WHEN 'rabota_order_notifications' THEN format('%s = ''master'' AND recipient_id = %s', actor_role, actor_id)
      WHEN 'rabota_push_subscriptions' THEN format('%s = ''master'' AND user_id = %s', actor_role, actor_id)
      WHEN 'rabota_cash_collections' THEN format('%1$s = ''owner'' OR (%1$s = ''master'' AND master_user_id = %2$s)', actor_role, actor_id)
      WHEN 'rabota_cash_transfer_events' THEN format('%1$s = ''owner'' OR (%1$s = ''master'' AND master_user_id = %2$s)', actor_role, actor_id)
      WHEN 'rabota_finance_operations' THEN format('%1$s = ''owner'' OR (%1$s = ''master'' AND master_user_id = %2$s AND kind IN (''raul_payout'', ''timur_payout''))', actor_role, actor_id)
      WHEN 'rabota_cashbook_entries' THEN format('%s = ''owner''', actor_role)
      WHEN 'rabota_leads' THEN format('%s IN (''owner'', ''manager'')', actor_role)
      WHEN 'rabota_ai_chats' THEN format('%s = ''owner'' AND owner_id = %s', actor_role, actor_id)
      WHEN 'rabota_ai_messages' THEN format('%s = ''owner'' AND owner_id = %s', actor_role, actor_id)
      WHEN 'rabota_ai_order_drafts' THEN format('%s = ''owner'' AND owner_id = %s', actor_role, actor_id)
      WHEN 'rabota_growth_plan' THEN format('%s = ''owner'' AND owner_id = %s', actor_role, actor_id)
      ELSE format('%s IN (''owner'', ''manager'', ''master'')', actor_role)
    END;
    EXECUTE format('CREATE POLICY rabota_staff_session_scope ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (%s) WITH CHECK (%s)', target.relname, predicate, predicate);
    EXECUTE format('CREATE POLICY rabota_staff_no_anonymous ON public.%I AS RESTRICTIVE FOR ALL TO anon USING (false) WITH CHECK (false)', target.relname);

    IF target.relname IN ('rabota_members', 'rabota_module_visibility') THEN
      -- Column grants are independent of table grants.
      SELECT string_agg(quote_ident(attribute.attname), ', ' ORDER BY attribute.attnum) INTO columns
      FROM pg_catalog.pg_attribute AS attribute
      WHERE attribute.attrelid = target.oid AND attribute.attnum > 0 AND NOT attribute.attisdropped;
      EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.%I FROM PUBLIC, anon, authenticated', target.relname);
      EXECUTE format('REVOKE INSERT (%1$s), UPDATE (%1$s), REFERENCES (%1$s) ON public.%2$I FROM PUBLIC, anon, authenticated', columns, target.relname);
    END IF;
  END LOOP;
END;
$policies$;

REVOKE ALL ON FUNCTION private.rabota_staff_session_valid(timestamptz),
  private.rabota_staff_stamp_revocation(), private.rabota_staff_disable_subscriptions(),
  private.rabota_staff_order_or_push_actor(), private.rabota_staff_check_push_write(),
  private.rabota_link_master() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.rabota_staff_assignable_masters(),
  public.rabota_assignable_masters(), private.rabota_my_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.rabota_staff_assignable_masters(),
  public.rabota_assignable_masters(), private.rabota_my_role() TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
