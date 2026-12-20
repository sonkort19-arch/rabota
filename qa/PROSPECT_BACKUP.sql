-- Execute as the database administrator before deploying the first migration.
-- A separate protected relation, intentionally not exposed via PostgREST.
-- Never overwrite the original snapshot with a later run.
BEGIN ISOLATION LEVEL REPEATABLE READ;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
CREATE TABLE private.rabota_prospect_backup_20261220 (
  relation_name text PRIMARY KEY,
  captured_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  records jsonb NOT NULL,
  CHECK (jsonb_typeof(records)='array')
);
ALTER TABLE private.rabota_prospect_backup_20261220 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_prospect_backup_20261220 FROM PUBLIC,anon,authenticated,service_role;
DO $$
DECLARE
  relation regclass;
  copy jsonb;
  restored bigint;
BEGIN
  IF has_table_privilege('authenticated','private.rabota_prospect_backup_20261220','SELECT')
     OR has_table_privilege('anon','private.rabota_prospect_backup_20261220','SELECT')
     OR has_table_privilege('service_role','private.rabota_prospect_backup_20261220','SELECT') THEN
    RAISE EXCEPTION 'Unexpected backup grants';
  END IF;
  FOREACH relation IN ARRAY ARRAY[
    'public.rabota_orders'::regclass,'public.rabota_leads'::regclass,
    'public.rabota_module_visibility'::regclass,'public.rabota_finance_operations'::regclass,
    'public.rabota_cashbook_entries'::regclass,'public.rabota_cash_collections'::regclass,
    'public.rabota_cash_transfer_events'::regclass,'private.rabota_payroll_earnings_v3'::regclass,
    'private.rabota_payroll_refunds_v3'::regclass,'private.rabota_payroll_travel_events'::regclass,
    'private.rabota_manager_events'::regclass,'private.rabota_manager_months'::regclass
  ] LOOP
    EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(t)),''[]'') FROM %s t',relation) INTO copy;
    INSERT INTO private.rabota_prospect_backup_20261220(relation_name,records)
      SELECT n.nspname||'.'||c.relname,copy FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE c.oid=relation;
    -- Test type restoration without replaying any trigger or mutating a live row.
    EXECUTE format('SELECT count(*) FROM (SELECT to_jsonb(t) FROM %1$s t EXCEPT ALL
      SELECT to_jsonb(b) FROM jsonb_populate_recordset(NULL::%1$s,$1) b) delta',relation)
      USING copy INTO restored;
    IF restored<>0 THEN RAISE EXCEPTION 'Incomplete snapshot of %',relation; END IF;
  END LOOP;
END $$;
INSERT INTO private.rabota_prospect_backup_20261220(relation_name,records)
SELECT 'metadata.functions',jsonb_agg(pg_get_functiondef(oid)) FROM pg_proc
 WHERE oid IN ('private.rabota_authorize_order_lead_link()'::regprocedure,
               'private.rabota_staff_allowed_modules(text,boolean)'::regprocedure)
UNION ALL SELECT 'metadata.policies',jsonb_agg(to_jsonb(p)) FROM pg_policies p
 WHERE schemaname='public' AND tablename IN ('rabota_leads','rabota_module_visibility')
UNION ALL SELECT 'metadata.constraints',jsonb_agg(jsonb_build_array(conname,pg_get_constraintdef(oid)))
 FROM pg_constraint WHERE conrelid='public.rabota_module_visibility'::regclass
UNION ALL SELECT 'metadata.grants',jsonb_agg(to_jsonb(p)) FROM information_schema.column_privileges p
 WHERE p.table_schema='public' AND p.table_name='rabota_leads' AND grantee IN ('anon','authenticated')
UNION ALL SELECT 'metadata.triggers',jsonb_agg(pg_get_triggerdef(oid)) FROM pg_trigger
 WHERE tgrelid='public.rabota_orders'::regclass AND tgname IN
 ('rabota_authorize_order_lead_link','rabota_link_new_order_to_lead_trigger');
COMMIT;
