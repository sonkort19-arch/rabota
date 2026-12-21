-- Synthetic login, request, partial issue, disagreement and correction.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $$
DECLARE r text;
BEGIN
  IF inet_server_addr() IS NOT NULL OR (SELECT count(*) FROM auth.users)<>6
    OR (SELECT count(*) FROM public.rabota_members WHERE full_name LIKE 'QA _')<>6
    OR EXISTS(SELECT FROM private.rabota_payment_opening)
    OR EXISTS(SELECT FROM private.rabota_earn_enrollment)
    OR EXISTS(SELECT FROM vault.decrypted_secrets) THEN RAISE EXCEPTION 'Isolated fixture required'; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    ASSERT NOT has_table_privilege(r,'private.rabota_earn_enrollment','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_table_privilege(r,'private.rabota_earn_requests','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_table_privilege(r,'private.rabota_earn_receipts','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_table_privilege(r,'private.rabota_earn_commands','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_function_privilege(r,'private.rabota_earn_issue()','EXECUTE');
    ASSERT NOT has_function_privilege(r,'private.rabota_earn_owners(text,uuid)','EXECUTE');
    ASSERT has_function_privilege(r,'public.rabota_earn_action_v1(uuid,text,uuid,jsonb)','EXECUTE')=(r='authenticated');
  END LOOP;
END $$;
CREATE FUNCTION pg_temp.employee(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid
$$;
CREATE FUNCTION pg_temp.login(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.employee(n),'session_id',pg_temp.employee(n))::text,true);
END $$;
CREATE FUNCTION pg_temp.step(action text, data jsonb, req uuid DEFAULT gen_random_uuid()) RETURNS jsonb
LANGUAGE sql AS $$ SELECT public.rabota_earn_action_v1(pg_temp.employee(3),action,req,data) $$;
CREATE FUNCTION pg_temp.denied(action text,data jsonb,code text,req uuid DEFAULT gen_random_uuid()) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.step(action,data,req);
  RAISE EXCEPTION 'Unexpected success %', action;
EXCEPTION WHEN OTHERS THEN IF SQLSTATE<>code THEN RAISE; END IF;
END $$;
CREATE FUNCTION pg_temp.keys(s jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id',s#>'{requests,0,id}','version',s#>'{requests,0,version}')
$$;
CREATE FUNCTION pg_temp.access(enabled boolean) RETURNS void LANGUAGE plpgsql AS $$
DECLARE profile jsonb;
BEGIN
 PERFORM pg_temp.login(1);
 profile:=public.rabota_access_v1(pg_temp.employee(3));
 PERFORM public.rabota_set_access_v1(pg_temp.employee(3),(profile->>'revision')::int,
   profile->'overrides'||jsonb_build_object('salary.enabled',enabled),gen_random_uuid());
END $$;

DO $$
DECLARE
  manager uuid:=pg_temp.employee(3); opened timestamptz;
BEGIN
  PERFORM pg_temp.login(1);
  PERFORM public.rabota_payment_action_v1('start',gen_random_uuid(),
   jsonb_build_object('cash',330000,'card',430000,'version',public.rabota_payments_v1()->>'version'));
  SELECT started_at INTO STRICT opened FROM private.rabota_payment_opening;
  PERFORM private.rabota_reconcile_opening(auth.uid(),manager,opened,(opened AT TIME ZONE 'Europe/Moscow')::date,
    0,0,0,'QA credit',(opened AT TIME ZONE 'Europe/Moscow')::date,153421);
  ASSERT public.rabota_earn_requests_v1(manager) @> '{"enabled":false}';
  INSERT INTO private.rabota_earn_enrollment(member_id,approved_by) VALUES(manager,auth.uid());
  ASSERT public.rabota_earn_requests_v1(manager) @> '{"enabled":true,"due":153421,"requests":[]}';
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE manager uuid:=pg_temp.employee(3); n int; s jsonb; k jsonb; req uuid:=gen_random_uuid();
  today date:=(clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date;
  movement uuid; original jsonb; old_issued jsonb;
BEGIN
  FOREACH n IN ARRAY ARRAY[2,4,5,6] LOOP
    PERFORM pg_temp.login(n);
    BEGIN
      PERFORM public.rabota_earn_requests_v1(manager);
      RAISE EXCEPTION 'Someone else saw the statement';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    PERFORM pg_temp.denied('request','{"amount":1}','42501');
  END LOOP;
  PERFORM pg_temp.login(3);
  PERFORM pg_temp.denied('request','{"amount":153422}','23514');
  PERFORM pg_temp.denied('request','{"amount":0}','23514');
  PERFORM pg_temp.denied('request','{"amount":1.5}','22023');
  PERFORM pg_temp.denied('request','{"amount":111,"member_id":null}','22023');
  PERFORM pg_temp.denied('issue','{"cash":100,"card":0}','42501');
  s:=pg_temp.step('request','{"amount":124000}',req);
  ASSERT s @> '{"ok":true,"due":153421,"requests":[{"amount":124000,"remaining":124000,"status":"requested","version":1}]}';
  ASSERT public.rabota_earn_requests_v1(manager,req)=s;
  ASSERT pg_temp.step('request','{"amount":124000}',req)=s;
  PERFORM pg_temp.denied('request','{"amount":124001}','23505',req);
  PERFORM pg_temp.denied('request','{"amount":124000}','PT409');
  original:=pg_temp.keys(s);
  PERFORM pg_temp.login(1);
  ASSERT public.rabota_earn_requests_v1(manager,req) @> '{"ok":false}';
  PERFORM pg_temp.denied('request','{"amount":1}','42501');
  PERFORM pg_temp.denied('reject',original||'{"reason":" "}','22023');
  PERFORM pg_temp.denied('issue',original||'{"cash":124001,"card":0}','PT409');
  PERFORM pg_temp.denied('issue','{"cash":1,"card":0}','PT409');
  BEGIN
    PERFORM public.rabota_manager_payroll_payout_v1(manager,1,'card','QA',gen_random_uuid());
    RAISE EXCEPTION 'Legacy RPC bypass';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  req:=gen_random_uuid();
  s:=pg_temp.step('issue',original||'{"cash":68403,"card":7909}',req);
  ASSERT s @> '{"ok":true,"due":77109,"requests":[{"remaining":47688,"version":2,"status":"issued",
    "payments":[{"amount":76312,"status":"issued","cash":68403,"card":7909}]}]}';
  ASSERT public.rabota_payments_v1() @> '{"card":422091,"cash":261597}';
  ASSERT pg_temp.step('issue',original||'{"cash":68403,"card":7909}',req)=s;
  PERFORM pg_temp.denied('issue',original||'{"cash":68404,"card":7909}','23505',req);
  PERFORM pg_temp.denied('issue',original||'{"cash":68403,"card":7909}','PT409');
  k:=pg_temp.keys(s);
  old_issued:=k;
  PERFORM pg_temp.denied('reject',k||'{"reason":"QA"}','PT409');
  PERFORM pg_temp.denied('confirm',k,'42501');
  movement:=(s#>>'{requests,0,payments,0,id}')::uuid;
  BEGIN
    PERFORM public.rabota_payment_action_v1('void',gen_random_uuid(),jsonb_build_object('id',movement,'reason','QA'));
    RAISE EXCEPTION 'Unilateral void';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM public.rabota_payment_action_v1('payout',gen_random_uuid(),
      jsonb_build_object('replace_id',movement,'reason','QA','member_id',manager,'cash',1,'card',0,'date',today));
    RAISE EXCEPTION 'Unilateral replace';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM pg_temp.login(3);
  s:=public.rabota_earn_requests_v1(manager);
  ASSERT NOT ((s#>'{requests,0,payments,0}') ?| ARRAY['cash','card','actor','finance_ids','note']);
  PERFORM pg_temp.denied('request','{"amount":1}','PT409');
  PERFORM pg_temp.denied('dispute',k||'{"actual":100,"comment":""}','22023');
  PERFORM pg_temp.denied('dispute',k||'{"actual":76312,"comment":"QA"}','23514');
  PERFORM pg_temp.denied('dispute',k||'{"actual":-1,"comment":"QA"}','23514');
  s:=pg_temp.step('dispute',k||'{"actual":71098,"comment":"QA shortage"}');
  ASSERT s @> '{"due":77109,"requests":[{"status":"disputed","version":3,"remaining":47688,
    "payments":[{"amount":76312,"status":"disputed","actual":71098,"comment":"QA shortage"}]}]}';
  PERFORM pg_temp.denied('confirm',k,'PT409');
  k:=pg_temp.keys(s);
  PERFORM pg_temp.denied('adjust',k,'42501');
  PERFORM pg_temp.login(1);
  ASSERT public.rabota_payments_v1() @> '{"card":422091,"cash":261597}';
  PERFORM pg_temp.denied('adjust',k,'22023');
  PERFORM pg_temp.denied('adjust',k||'{"cash":60000,"card":11098}','23514');
  PERFORM pg_temp.denied('adjust',k||'{"cash":63189,"card":7910}','23514');
  req:=gen_random_uuid();
  s:=pg_temp.step('adjust',k||'{"cash":63189,"card":7909}',req);
  ASSERT pg_temp.step('adjust',k||'{"cash":63189,"card":7909}',req)=s;
  ASSERT s @> '{"ok":true,"due":82323,"requests":[{"status":"partial","remaining":52902,"version":4,
    "payments":[{"amount":76312,"status":"adjusted","actual":71098,"actual_cash":63189,"actual_card":7909}]}]}';
  ASSERT public.rabota_payments_v1() @> '{"card":422091,"cash":266811}';
  PERFORM pg_temp.denied('adjust',k||'{"cash":63189,"card":7909}','PT409');
  s:=pg_temp.step('issue',pg_temp.keys(s)||'{"cash":0,"card":52902}');
  ASSERT s @> '{"due":29421,"requests":[{"remaining":0,"status":"issued","version":5}]}';
  PERFORM pg_temp.login(3);
  PERFORM pg_temp.denied('confirm',old_issued,'PT409');
  req:=gen_random_uuid();
  k:=pg_temp.keys(s);
  s:=pg_temp.step('confirm',k,req);
  ASSERT pg_temp.step('confirm',k,req)=s;
  ASSERT s @> '{"due":29421,"requests":[{"remaining":0,"status":"confirmed","version":6}]}';
  PERFORM pg_temp.denied('confirm',k,'PT409');
  PERFORM pg_temp.login(1);
  ASSERT public.rabota_payments_v1() @> '{"card":369189,"cash":266811}';
END $$;
RESET ROLE;

DO $$ BEGIN
  ASSERT (SELECT count(*)=1 FROM private.rabota_earn_requests);
  ASSERT (SELECT count(*)=2 FROM private.rabota_earn_receipts);
  ASSERT (SELECT count(*)=3 AND count(*) FILTER(WHERE voided_at IS NOT NULL)=1 FROM private.rabota_payment_actions);
  ASSERT (SELECT count(*)=3 AND sum(amount)=1240 FROM public.rabota_finance_operations
    WHERE kind='manager_payout' AND voided_at IS NULL);
  ASSERT (SELECT count(*)=6 AND bool_and(result IS NOT NULL) FROM private.rabota_earn_commands);
END $$;

-- A direct owner issue (including the old payments client) still creates a
-- two-party receipt. A smaller delivery restores only that method's delta.
SET LOCAL ROLE authenticated;
DO $$
DECLARE manager uuid:=pg_temp.employee(3); s jsonb; k jsonb; req uuid:=gen_random_uuid();
  today date:=(clock_timestamp() AT TIME ZONE 'Europe/Moscow')::date;
  original jsonb; data jsonb;
BEGIN
  PERFORM pg_temp.login(1);
  data:=jsonb_build_object('member_id',manager,'cash',0,'card',21943,'date',today);
  original:=public.rabota_payment_action_v1('payout',req,data);
  ASSERT public.rabota_payment_action_v1('payout',req,data)=original;
  ASSERT public.rabota_payments_v1() @> '{"card":347246,"cash":266811}';
  PERFORM pg_temp.login(3);
  s:=public.rabota_earn_requests_v1(manager);
  ASSERT s @> '{"due":7478,"requests":[{"amount":21943,"status":"issued","payments":[{"amount":21943,"status":"issued"}]}]}';
  ASSERT jsonb_array_length(s->'requests')=2;
  s:=pg_temp.step('dispute',pg_temp.keys(s)||'{"actual":19905,"comment":"QA card"}');
  PERFORM pg_temp.login(1);
  s:=pg_temp.step('adjust',pg_temp.keys(s));
  ASSERT s @> '{"due":9516,"requests":[{"remaining":2038,"status":"partial",
    "payments":[{"amount":21943,"actual":19905,"status":"adjusted","actual_cash":0,"actual_card":19905}]}]}';
  ASSERT public.rabota_payments_v1() @> '{"card":349284,"cash":266811}';
  s:=pg_temp.step('reject',pg_temp.keys(s)||'{"reason":"QA remaining"}');
  ASSERT s @> '{"due":9516,"requests":[{"remaining":2038,"status":"rejected","reason":"QA remaining"}]}';
  PERFORM pg_temp.denied('issue','{"cash":9517,"card":0}','23514');
  s:=pg_temp.step('issue','{"cash":6883,"card":0}');
  ASSERT s @> '{"due":2633,"requests":[{"status":"issued","amount":6883}]}';
  PERFORM pg_temp.login(3);
  s:=pg_temp.step('dispute',pg_temp.keys(s)||'{"actual":0,"comment":"QA none"}');
  PERFORM pg_temp.login(1);
  s:=pg_temp.step('adjust',pg_temp.keys(s));
  ASSERT s @> '{"due":9516,"requests":[{"remaining":6883,"status":"partial","payments":[{"actual":0,"status":"adjusted"}]}]}';
  ASSERT public.rabota_payments_v1() @> '{"card":349284,"cash":266811}';
  s:=pg_temp.step('issue',pg_temp.keys(s)||'{"cash":6883,"card":0}');
  PERFORM set_config('qa.open_receipt',pg_temp.keys(s)::text,true);
END $$;
RESET ROLE;

-- Revocation invalidates a sheet immediately and does not sign a receipt.
SELECT pg_temp.access(false);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM pg_temp.login(3);
  PERFORM pg_temp.denied('confirm',current_setting('qa.open_receipt')::jsonb,'42501');
  BEGIN
    PERFORM public.rabota_earn_requests_v1(pg_temp.employee(3));
    RAISE EXCEPTION 'Revoked session saw a receipt';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SELECT pg_temp.access(true);
DO $$
DECLARE s jsonb;
BEGIN
  PERFORM pg_temp.login(3);
  s:=pg_temp.step('confirm',current_setting('qa.open_receipt')::jsonb);
  ASSERT s @> '{"due":2633,"requests":[{"status":"confirmed","amount":6883}]}';
  ASSERT NOT EXISTS(SELECT FROM private.rabota_earn_receipts WHERE status IN ('issued','disputed'));
  ASSERT (SELECT count(*)=1 FROM private.rabota_wallet_notices WHERE recipient=pg_temp.employee(1)
    AND detail->>'event'='earn_request');
  ASSERT (SELECT count(*)=5 FROM private.rabota_wallet_notices WHERE recipient=pg_temp.employee(3)
    AND detail->>'event'='earn_issued');
  ASSERT (SELECT count(*)=3 FROM private.rabota_wallet_notices WHERE recipient=pg_temp.employee(1)
    AND detail->>'event'='earn_dispute');
  ASSERT (SELECT count(*)=3 FROM private.rabota_wallet_notices WHERE recipient=pg_temp.employee(3)
    AND detail->>'event'='earn_adjusted');
  ASSERT (SELECT count(*)=2 FROM private.rabota_wallet_notices WHERE recipient=pg_temp.employee(1)
    AND detail->>'event'='earn_confirmed');
  ASSERT (SELECT count(*)=1 FROM private.rabota_wallet_notices WHERE recipient=pg_temp.employee(3)
    AND detail->>'event'='earn_rejected');
  ASSERT NOT EXISTS(SELECT FROM private.rabota_wallet_notices WHERE detail->>'event' LIKE 'earn_%'
    AND detail-ARRAY['event','business_day','version']<>'{}'::jsonb);
  ASSERT private.rabota_payments_stock() @> '{"cash":259928,"card":349284,"salary_due":2633}';
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
