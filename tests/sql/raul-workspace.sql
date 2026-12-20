-- Only for the disposable six-user fixture, after the entire migration.
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$
DECLARE
  holder uuid:=private.rabota_wallet_master();
  rights jsonb;
  editor jsonb;
BEGIN
  ASSERT holder='00000000-0000-4000-8000-000000000002'::uuid;
  ASSERT (SELECT count(*)=1 FROM private.rabota_access_overrides);
  ASSERT (SELECT count(*)=1 FROM private.rabota_staff_audit WHERE action='permissions_changed'
    AND member_user_id=holder AND changes->>'source'='raul-workspace-v1');
  ASSERT NOT EXISTS(SELECT FROM public.rabota_members m WHERE m.user_id<>holder AND m.role<>'owner'
    AND private.rabota_can_for(m.user_id,'wallet.enabled'));
  ASSERT NOT EXISTS(SELECT FROM public.rabota_orders) AND NOT EXISTS(SELECT FROM private.rabota_wallet_journal)
    AND NOT EXISTS(SELECT FROM private.rabota_wallet_notices);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',holder,'session_id',holder)::text,true);
  rights:=public.rabota_access_v1()->'rights';
  ASSERT rights @> '{"orders.raul_workspace":true,"orders.scope":"assigned","orders.edit":true,
     "orders.create":true,"orders.reschedule":true,"orders.cancel":true,"orders.pay":true,
     "orders.confirm_helper":false,"orders.helper":false,"orders.assign":false,"orders.recipient":false,
     "wallet.enabled":true,"wallet.balance":true,"wallet.reconcile":true,"wallet.accruals":true,
     "wallet.correct":true,"wallet.profit":false,"wallet.receive":false,"wallet.correct_closed":false,
     "settings.notifications":true,"payments.enabled":false,"salary.enabled":false,
     "reminders.enabled":false,"reports.enabled":false}';
  ASSERT NOT public.rabota_payroll_snapshot_v3() ?| ARRAY['payouts','orders','accounting_receipts','due','wallet_totals'];
  ASSERT public.rabota_raul_archive_v1()->'orders'='[]'::jsonb;
  ASSERT public.rabota_raul_earnings_v1(date '2026-12-20',date '2027-01-01')->'orders'='[]'::jsonb;
  PERFORM set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000001","session_id":"00000000-0000-4000-8000-000000000001"}',true);
  editor:=public.rabota_access_v1(holder);
  ASSERT editor#>>'{audit,0,actor_name}'='Обновление CRM по решению владельца';
  PERFORM public.rabota_set_access_v1(holder,(editor->>'revision')::int,
    (editor->'overrides')||'{"wallet.accruals":false,"orders.edit":false,"wallet.reconcile":false}',gen_random_uuid());
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',holder,'session_id',holder)::text,true);
  ASSERT NOT private.rabota_can('orders.edit');
  ASSERT NOT private.rabota_can('wallet.reconcile');
  BEGIN
    PERFORM public.rabota_raul_earnings_v1(date '2026-12-20',date '2027-01-01');
    RAISE EXCEPTION 'Stale session read earnings after revocation';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;
