-- Install only after onboarding and a verified backup of the empty project.
-- Set rabota.company_backup_reference in the deployer's PostgreSQL session.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';
LOCK TABLE private.rabota_company, public.rabota_members, public.rabota_orders
  IN SHARE ROW EXCLUSIVE MODE;

-- This is an initial binding, never a migration of a working cashbox.
CREATE FUNCTION private.rabota_company_wallet_empty() RETURNS boolean
LANGUAGE sql STABLE SET search_path=''
RETURN NOT EXISTS(SELECT FROM private.rabota_payroll_policy_v3)
  AND NOT EXISTS(SELECT FROM private.rabota_wallet_config)
  AND NOT EXISTS(SELECT FROM public.rabota_orders)
  AND NOT EXISTS(SELECT FROM public.rabota_finance_operations)
  AND NOT EXISTS(SELECT FROM public.rabota_cashbook_entries)
  AND NOT EXISTS(SELECT FROM public.rabota_cash_collections)
  AND NOT EXISTS(SELECT FROM private.rabota_payment_opening)
  AND NOT EXISTS(SELECT FROM private.rabota_payment_actions)
  AND NOT EXISTS(SELECT FROM private.rabota_wallet_journal)
  AND NOT EXISTS(SELECT FROM private.rabota_order_money_events)
  AND NOT EXISTS(SELECT FROM private.rabota_payroll_baseline)
  AND NOT EXISTS(SELECT FROM private.rabota_payroll_earnings_v3)
  AND (SELECT settings FROM private.rabota_business_settings_versions WHERE section='payroll'
        ORDER BY revision DESC LIMIT 1)='{"ratePercent":50,"bonus":1500}'::jsonb;
REVOKE ALL ON FUNCTION private.rabota_company_wallet_empty() FROM PUBLIC, anon, authenticated, service_role;

DO $check$
BEGIN
  IF current_user<>'postgres' OR EXISTS(SELECT FROM auth.users) OR EXISTS(SELECT FROM public.rabota_members)
    OR NOT EXISTS(SELECT FROM private.rabota_company WHERE singleton AND owner_id IS NULL
      AND revision=0 AND name IS NULL AND invite_hash IS NULL)
    OR private.rabota_company_wallet_empty() IS NOT TRUE THEN
    RAISE EXCEPTION 'Требуется новый пустой кабинет до приглашения владельца';
  END IF;
END $check$;
ALTER TABLE private.rabota_company ADD COLUMN company_backup_reference text
  CHECK (length(company_backup_reference) BETWEEN 1 AND 240
     AND company_backup_reference ~ '[^[:space:]]' AND company_backup_reference !~ '[[:cntrl:]]');
UPDATE private.rabota_company SET company_backup_reference=btrim(current_setting('rabota.company_backup_reference'));
ALTER TABLE private.rabota_company ALTER COLUMN company_backup_reference SET NOT NULL;
REVOKE ALL ON private.rabota_company FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.rabota_company_wallet_v1(p_master_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='5s' AS $wallet$
DECLARE
  actor uuid := auth.uid();
  backup text;
  result jsonb := jsonb_build_object('master_id',p_master_id);
BEGIN
  -- The owner may have changed their verified address after accepting.
  -- Serialize competing choices on the immutable company owner.
  SELECT c.company_backup_reference INTO backup FROM private.rabota_company c
    JOIN public.rabota_members o ON o.user_id=c.owner_id
    JOIN auth.users u ON u.id=c.owner_id
    WHERE c.singleton AND c.owner_id=actor AND c.activated_at IS NOT NULL
      AND (auth.jwt()->>'iss')=('https://'||c.project_ref||'.supabase.co/auth/v1')
      AND u.email_confirmed_at IS NOT NULL AND u.email IS NOT NULL
      AND o.role='owner' AND o.active AND o.archived_at IS NULL AND o.blocked_at IS NULL
      AND private.rabota_staff_session_valid(o.staff_sessions_revoked_at)
    FOR UPDATE OF c FOR SHARE OF o;
  IF NOT FOUND THEN RAISE EXCEPTION 'Только владелец компании может подключить кассу' USING ERRCODE='42501'; END IF;
  IF p_master_id IS NULL THEN RAISE EXCEPTION 'Выберите мастера' USING ERRCODE='22023'; END IF;

  -- A lost response can be replayed even if the team has already started work.
  IF EXISTS(SELECT FROM private.rabota_payroll_policy_v3 p JOIN private.rabota_wallet_config w
      ON p.master_user_id=w.master_id WHERE w.master_id=p_master_id
      AND p.approved_by=actor AND p.backup_reference=backup) THEN RETURN result; END IF;
  IF EXISTS(SELECT FROM private.rabota_wallet_config) THEN
    RAISE EXCEPTION 'Касса уже подключена к другому мастеру' USING ERRCODE='PT409';
  END IF;

  PERFORM FROM public.rabota_members WHERE user_id=p_master_id AND role='master'
    AND active AND archived_at IS NULL AND blocked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Выберите действующего мастера' USING ERRCODE='PT409'; END IF;
  LOCK TABLE public.rabota_orders, public.rabota_cashbook_entries, public.rabota_finance_operations,
    public.rabota_cash_collections, private.rabota_payment_opening, private.rabota_payment_actions,
    private.rabota_wallet_journal, private.rabota_order_money_events, private.rabota_payroll_baseline,
    private.rabota_payroll_earnings_v3, private.rabota_business_settings_versions,
    private.rabota_payroll_policy_v3, private.rabota_wallet_config IN SHARE ROW EXCLUSIVE MODE;
  IF private.rabota_company_wallet_empty() IS NOT TRUE THEN
    RAISE EXCEPTION 'Уже есть заказы, движения или изменённые условия. Требуется отдельная сверка' USING ERRCODE='PT409';
  END IF;
  INSERT INTO private.rabota_payroll_policy_v3(master_user_id,activated_at,approved_by,backup_reference,rate,bonus)
    VALUES(p_master_id,clock_timestamp(),actor,backup,0.5,1500);
  INSERT INTO private.rabota_wallet_config(master_id) VALUES(p_master_id);
  RETURN result;
END $wallet$;
CREATE FUNCTION public.rabota_company_wallet_v1(p_master_id uuid) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_company_wallet_v1(p_master_id);
REVOKE ALL ON FUNCTION private.rabota_company_wallet_v1(uuid), public.rabota_company_wallet_v1(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.rabota_company_wallet_v1(uuid), public.rabota_company_wallet_v1(uuid)
  TO authenticated;

-- Only installed on new companies. Check before any row trigger allocates
-- an order number or sends an assignment to an unconfigured team.
CREATE FUNCTION private.rabota_company_require_wallet() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $guard$
BEGIN
  IF NOT EXISTS(SELECT FROM private.rabota_wallet_config w JOIN private.rabota_payroll_policy_v3 p
      ON p.master_user_id=w.master_id) THEN
    RAISE EXCEPTION 'Сначала подключите кассу в настройках запуска компании' USING ERRCODE='PT409';
  END IF;
  RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION private.rabota_company_require_wallet() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER rabota_company_require_wallet BEFORE INSERT ON public.rabota_orders
  FOR EACH STATEMENT EXECUTE FUNCTION private.rabota_company_require_wallet();
-- Do not let an early expense or a change to the starting payroll terms
-- leave a company unable to complete the initial binding.
CREATE TRIGGER rabota_company_require_wallet BEFORE INSERT OR UPDATE ON private.rabota_business_settings_versions
  FOR EACH ROW WHEN (NEW.section='payroll') EXECUTE FUNCTION private.rabota_company_require_wallet();
DO $gates$
DECLARE ledger regclass;
BEGIN
  FOREACH ledger IN ARRAY ARRAY[
    'public.rabota_finance_operations'::regclass, 'public.rabota_cashbook_entries'::regclass,
    'public.rabota_cash_collections'::regclass, 'private.rabota_payment_opening'::regclass,
    'private.rabota_payment_actions'::regclass, 'private.rabota_wallet_journal'::regclass,
    'private.rabota_order_money_events'::regclass, 'private.rabota_payroll_baseline'::regclass,
    'private.rabota_payroll_earnings_v3'::regclass
  ] LOOP
    EXECUTE format('CREATE TRIGGER rabota_company_require_wallet BEFORE INSERT ON %s
      FOR EACH STATEMENT EXECUTE FUNCTION private.rabota_company_require_wallet()',ledger);
  END LOOP;
END $gates$;
NOTIFY pgrst,'reload schema';
COMMIT;
