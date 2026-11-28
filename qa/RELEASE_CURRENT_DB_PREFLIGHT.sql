-- Read-only release evidence for the current CRM accounting and notifications.
-- Run as an authorized database operator. The report contains only structural
-- metadata and boolean checks. It does not certify actual bank/cash transfers.
-- The sample flags show when an integrity check evaluated a nonempty history.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

WITH notification_table AS (
  SELECT c.oid, c.relrowsecurity
  FROM pg_catalog.pg_class c
  WHERE c.oid = pg_catalog.to_regclass('public.rabota_order_notifications')
),
notification_policies AS (
  SELECT p.polname, p.polcmd, p.polpermissive, p.polroles,
    pg_catalog.pg_get_expr(p.polqual, p.polrelid) AS visible,
    pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) AS writable
  FROM pg_catalog.pg_policy p JOIN notification_table t ON t.oid = p.polrelid
),
notification_expressions(stage, predicate) AS (
  VALUES
    ('baseline', '(recipient_id = ( SELECT auth.uid() AS uid))'),
    ('active_master', '((recipient_id = ( SELECT auth.uid() AS uid)) AND (( SELECT private.rabota_my_role() AS rabota_my_role) = ''master''::text))')
),
notification_check AS (
  SELECT e.stage
  FROM notification_expressions e JOIN notification_policies p ON p.visible = e.predicate
  WHERE p.polpermissive AND p.polroles = ARRAY['authenticated'::regrole::oid]
    AND ((p.polname = 'rabota_order_notifications_self_read' AND p.polcmd = 'r' AND p.writable IS NULL)
      OR (p.polname = 'rabota_order_notifications_self_mark_read' AND p.polcmd = 'w' AND p.writable = e.predicate))
  GROUP BY e.stage
  HAVING count(*) = 2
),
rpc_signatures(signature) AS (
  VALUES
    ('private.rabota_my_role()'),
    ('public.rabota_record_order_payment(uuid,numeric,text)'),
    ('public.rabota_payroll_snapshot_v3()'),
    ('public.rabota_payroll_payout_v3(numeric,text,text,uuid,uuid)'),
    ('public.rabota_payroll_refund_v3(uuid,numeric,text,uuid)'),
    ('public.rabota_payroll_refund_v3(uuid,numeric,text,uuid,boolean)'),
    ('public.rabota_record_expense_v1(numeric,text,uuid)'),
    ('public.rabota_cashbook_record_v1(text,numeric,text,text,text,uuid)'),
    ('public.rabota_reschedule_order(uuid,uuid,timestamptz,date,time)'),
    ('public.rabota_order_reschedule_history(uuid)'),
    ('public.rabota_provision_master(uuid,text,text)')
),
rpc_catalog AS (
  SELECT r.signature, p.oid IS NOT NULL AS present, pg_catalog.md5(p.prosrc) AS source_md5,
    p.prosecdef AS security_definer, p.proconfig AS settings,
    pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_execute,
    pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_execute
  FROM rpc_signatures r
  LEFT JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure(r.signature)
),
order_trigger_check AS (
  SELECT count(*) = 3 AS enabled
  FROM pg_catalog.pg_trigger t
  WHERE t.tgrelid = pg_catalog.to_regclass('public.rabota_orders')
    AND NOT t.tgisinternal AND t.tgenabled IN ('O', 'A')
    AND t.tgname IN ('rabota_paid_order_guard_trigger',
      'rabota_capture_payroll_payment_v3', 'zz_rabota_orders_updated_at_revision')
),
policy AS MATERIALIZED (
  SELECT master_user_id, activated_at, backup_reference FROM private.rabota_payroll_policy_v3
),
receipts AS MATERIALIZED (
  SELECT order_id, amount FROM private.rabota_accounting_receipts_v1(NULL)
),
current_paid AS MATERIALIZED (
  SELECT o.id, o.payment_amount, o.payment_method, o.payment_received_by, o.paid_by,
    o.price, o.travel_amount, o.assigned_user_id
  FROM public.rabota_orders o CROSS JOIN policy p
  WHERE o.paid AND o.paid_at >= p.activated_at
),
finance_checks AS (
  SELECT
    (SELECT count(*) = 1 AND coalesce(bool_and(length(btrim(backup_reference)) > 0), false) FROM policy)
      AS payroll_configured_with_backup_reference,
    EXISTS (SELECT FROM current_paid) AS current_payment_history_exists,
    EXISTS (SELECT FROM current_paid o JOIN policy p ON o.assigned_user_id = p.master_user_id)
      AS current_master_payment_history_exists,
    EXISTS (SELECT FROM private.rabota_payroll_refunds_v3) AS refund_history_exists,
    EXISTS (SELECT FROM public.rabota_cash_collections) AS archived_cash_history_exists,
    NOT EXISTS (SELECT FROM receipts GROUP BY order_id HAVING count(*) > 1) AS one_receipt_per_order,
    NOT EXISTS (
      SELECT FROM current_paid o LEFT JOIN receipts r ON r.order_id = o.id
      WHERE o.payment_method IS NULL OR o.payment_method NOT IN ('cash', 'card')
        OR o.payment_received_by IS NULL OR o.payment_received_by NOT IN ('master', 'company')
        OR o.paid_by IS NULL OR o.payment_amount IS NULL
        OR o.payment_amount IS DISTINCT FROM o.price + o.travel_amount
        OR r.amount IS DISTINCT FROM o.payment_amount
    ) AS current_payment_metadata_and_receipts_reconcile,
    NOT EXISTS (
      SELECT FROM current_paid o JOIN policy p ON o.assigned_user_id = p.master_user_id
      LEFT JOIN private.rabota_payroll_earnings_v3 e ON e.order_id = o.id
      WHERE e.order_id IS NULL OR e.master_user_id IS DISTINCT FROM o.assigned_user_id
        OR (e.rule_version <> 'legacy_verified' AND e.earned_amount + e.company_share IS DISTINCT FROM e.paid_amount)
    ) AS current_master_accruals_reconcile,
    NOT EXISTS (
      SELECT FROM private.rabota_payroll_refunds_v3 r LEFT JOIN public.rabota_orders o ON o.id = r.order_id
      WHERE o.paid IS NOT TRUE OR o.status IS DISTINCT FROM 'Отменён'
        OR o.payment_amount IS DISTINCT FROM r.amount
    ) AS refund_ledger_matches_immutable_payments,
    NOT EXISTS (SELECT FROM public.rabota_finance_operations WHERE request_id IS NOT NULL GROUP BY request_id HAVING count(*) > 1)
      AND NOT EXISTS (SELECT FROM public.rabota_cashbook_entries GROUP BY request_id HAVING count(*) > 1)
      AND NOT EXISTS (SELECT FROM private.rabota_payroll_refunds_v3 GROUP BY request_id HAVING count(*) > 1)
      AS journal_ids_unique,
    NOT EXISTS (
      SELECT FROM public.rabota_cash_collections c
      WHERE c.gross IS DISTINCT FROM c.raul_amount + c.timur_amount + c.company_amount
    ) AS archived_cash_breakdown_reconciles,
    EXISTS (SELECT FROM private.rabota_payroll_cutover_holds_v3) AS opening_history_has_explicit_holds,
    EXISTS (SELECT FROM public.rabota_orders WHERE paid AND paid_at IS NULL) AS legacy_orders_without_paid_timestamp_exist,
    EXISTS (
      SELECT FROM policy p
      CROSS JOIN LATERAL private.rabota_payroll_totals_v3(p.master_user_id, p.activated_at) t
      WHERE t.earned - t.paid < 0
    ) AS negative_payroll_balance_flag
)
SELECT jsonb_build_object(
  'checked_at_utc', pg_catalog.now() AT TIME ZONE 'UTC',
  'postgres_version', pg_catalog.current_setting('server_version'),
  'notification_policy_state', CASE
    WHEN NOT EXISTS (SELECT FROM notification_table) THEN 'missing'
    WHEN (SELECT relrowsecurity FROM notification_table) AND (SELECT count(*) FROM notification_policies) = 2
      THEN coalesce((SELECT stage FROM notification_check), 'drift')
    ELSE 'drift'
  END,
  'critical_order_triggers_enabled', (SELECT enabled FROM order_trigger_check),
  'rpc_catalog', (SELECT jsonb_agg(to_jsonb(r) ORDER BY signature) FROM rpc_catalog r),
  'financial_checks', (SELECT to_jsonb(f) FROM finance_checks f)
) AS release_evidence;

ROLLBACK;
