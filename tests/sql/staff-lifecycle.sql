-- Disposable PostgreSQL fixture. Every identity and order is synthetic.
\set ON_ERROR_STOP on
\i tests/sql/paid-guard-fixture.sql
\i tests/sql/master-provisioning-fixture.sql
ALTER TABLE public.rabota_members ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
UPDATE public.rabota_members SET role='master' WHERE role='pending';
ALTER TABLE public.rabota_members ADD CHECK (role IN ('owner','manager','master'));
CREATE FUNCTION public.rabota_request_access() RETURNS boolean LANGUAGE sql AS 'SELECT false';
INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
  ('00000000-0000-4000-8000-000000000001','owner@example.test',now()),
  ('00000000-0000-4000-8000-000000000002','existing-manager@example.test',now()),
  ('00000000-0000-4000-8000-000000000003','existing-master@example.test',now()),
  ('00000000-0000-4000-8000-000000000009','invite-manager@example.test',now()),
  ('00000000-0000-4000-8000-000000000005','pending@staff.rabota.invalid',now()),
  ('00000000-0000-4000-8000-000000000007','pending2@staff.rabota.invalid',now()),
  ('00000000-0000-4000-8000-000000000010','invite-master@example.test',now()),
  ('00000000-0000-4000-8000-000000000011','unverified@example.test',NULL);
\i sql/20261203225100_rabota_module_visibility.sql
\i sql/20261203231548_rabota_optional_module_visibility.sql
\i sql/20261204110000_rabota_staff_lifecycle.sql

CREATE FUNCTION pg_temp.check_staff(condition boolean, failure text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF condition IS DISTINCT FROM true THEN RAISE EXCEPTION '%',failure; END IF;
END;
$$;
CREATE FUNCTION pg_temp.expect_staff_error(statement text, expected_state text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE statement;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE=expected_state THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'Expected database error %',expected_state;
END;
$$;

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000010',false);
-- Existing Auth account requests access before the owner creates an invitation.
SELECT pg_temp.check_staff(public.rabota_request_access(),'Existing account can request access');

SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
SELECT pg_temp.check_staff(
  (public.rabota_staff_detail('00000000-0000-4000-8000-000000000010')->'member'->>'status')='pending',
  'Pending Auth account appears in staff directory');
SELECT pg_temp.check_staff(
  (public.rabota_staff_invite('a1000000-0000-4000-8000-000000000001',encode(sha256(convert_to(repeat('a',64),'UTF8')),'hex'),
    'Тестовый менеджер','+79990000001','INVITE-MANAGER@example.test','manager',ARRAY['leads'],ARRAY[]::text[])->>'status')='invited',
  'Manager invitation was created');
SELECT pg_temp.check_staff(
  (public.rabota_staff_invite('a1000000-0000-4000-8000-000000000001',encode(sha256(convert_to(repeat('a',64),'UTF8')),'hex'),
    'Тестовый менеджер','+79990000001','invite-manager@example.test','manager',ARRAY['leads'],ARRAY[]::text[])->>'id')
    ='a1000000-0000-4000-8000-000000000001',
  'A retry is idempotent and uses the original invitation');
SELECT pg_temp.expect_staff_error($q$
  SELECT public.rabota_staff_invite('a1000000-0000-4000-8000-000000000001',encode(sha256(convert_to(repeat('b',64),'UTF8')),'hex'),
    'Тестовый менеджер','+79990000001','invite-manager@example.test','manager',ARRAY['leads'],ARRAY[]::text[])
$q$,'23505');
SELECT public.rabota_staff_invite('a1000000-0000-4000-8000-000000000002',encode(sha256(convert_to(repeat('b',64),'UTF8')),'hex'),
  'Тестовый мастер','+79990000002','invite-master@example.test','master',ARRAY['reports'],ARRAY[]::text[]);
SELECT pg_temp.expect_staff_error($q$
  SELECT public.rabota_staff_invite('a1000000-0000-4000-8000-000000000008',encode(sha256(convert_to(repeat('8',64),'UTF8')),'hex'),
    'Рауль','+79990000008','alias-conflict@example.test','master',ARRAY[]::text[],ARRAY[]::text[])
$q$,'23505');
SELECT pg_temp.expect_staff_error($q$
  SELECT public.rabota_staff_invite('a1000000-0000-4000-8000-000000000008',encode(sha256(convert_to(repeat('8',64),'UTF8')),'hex'),
    'Тестовый мастер','+79990000008','alias-reservation@example.test','master',ARRAY[]::text[],ARRAY[]::text[])
$q$,'23505');
SELECT pg_temp.expect_staff_error($q$
  SELECT public.rabota_staff_invite('a1000000-0000-4000-8000-000000000008',encode(sha256(convert_to(repeat('8',64),'UTF8')),'hex'),
    'Недопустимая роль','+79990000008','any@example.test','owner',ARRAY[]::text[],ARRAY[]::text[])
$q$,'22023');
SELECT pg_temp.expect_staff_error($q$
  SELECT public.rabota_staff_invite('a1000000-0000-4000-8000-000000000008',encode(sha256(convert_to(repeat('8',64),'UTF8')),'hex'),
    'Недопустимый модуль','+79990000008','any@example.test','manager',ARRAY['payments'],ARRAY[]::text[])
$q$,'22023');
SELECT public.rabota_staff_invite('a1000000-0000-4000-8000-000000000003',encode(sha256(convert_to(repeat('c',64),'UTF8')),'hex'),
  'Истёкшее приглашение','+79990000003','unverified@example.test','manager',ARRAY[]::text[],ARRAY[]::text[]);
SELECT public.rabota_staff_invite('a1000000-0000-4000-8000-000000000004',encode(sha256(convert_to(repeat('d',64),'UTF8')),'hex'),
  'Отозванное приглашение','+79990000004','will-confirm@example.test','manager',ARRAY[]::text[],ARRAY[]::text[]);
SELECT public.rabota_staff_revoke_invite('a1000000-0000-4000-8000-000000000004');
SELECT public.rabota_staff_revoke_invite('a1000000-0000-4000-8000-000000000004');
SELECT public.rabota_staff_invite('a1000000-0000-4000-8000-000000000005',encode(sha256(convert_to(repeat('e',64),'UTF8')),'hex'),
  'Повторное приглашение','+79990000004','will-confirm@example.test','manager',ARRAY[]::text[],ARRAY[]::text[],
  'a1000000-0000-4000-8000-000000000004');
SELECT pg_temp.check_staff(
  jsonb_array_length(public.rabota_staff_list(0,200))=10,
  'Directory has all workers, pending requests and current invitations');
SELECT pg_temp.check_staff(public.rabota_staff_list(0,200)::text NOT LIKE '%token_hash%', 'Directory never includes digest');

SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000011',false);
SELECT pg_temp.expect_staff_error($q$SELECT public.rabota_staff_accept_invite(repeat('c',64))$q$,'42501');
SELECT pg_temp.expect_staff_error($q$SELECT public.rabota_staff_accept_invite(repeat('a',64))$q$,'42501');

RESET ROLE;
UPDATE private.rabota_staff_invitations SET expires_at=now()-interval '1 second'
WHERE id='a1000000-0000-4000-8000-000000000003';
UPDATE auth.users SET email_confirmed_at=now() WHERE id='00000000-0000-4000-8000-000000000011';
INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
  ('00000000-0000-4000-8000-000000000012','will-confirm@example.test',now());
INSERT INTO public.rabota_finance_operations(kind,amount,master_user_id) VALUES
  ('raul_payout',1250,'00000000-0000-4000-8000-000000000003');
SET ROLE authenticated;
SELECT pg_temp.expect_staff_error($q$SELECT public.rabota_staff_accept_invite(repeat('c',64))$q$,'22023');
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000012',false);
SELECT pg_temp.expect_staff_error($q$SELECT public.rabota_staff_accept_invite(repeat('d',64))$q$,'22023');
SELECT pg_temp.check_staff(public.rabota_staff_accept_invite(repeat('e',64))->>'role'='manager','Replacement link works');

SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000009',false);
SELECT pg_temp.expect_staff_error($q$
  SELECT public.rabota_staff_accept_invite(encode(sha256(convert_to(repeat('a',64),'UTF8')),'hex'))
$q$,'22023');
SELECT pg_temp.check_staff(public.rabota_staff_accept_invite(repeat('a',64))->>'role'='manager','New manager assigned correct role');
SELECT pg_temp.expect_staff_error($q$SELECT public.rabota_staff_accept_invite(repeat('a',64))$q$,'22023');
SELECT pg_temp.expect_staff_error($q$SELECT public.rabota_staff_list()$q$,'42501');
SELECT pg_temp.expect_staff_error($q$
  SELECT public.rabota_staff_update('00000000-0000-4000-8000-000000000009','role',1,gen_random_uuid(),p_role=>'owner')
$q$,'42501');

SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000010',false);
SELECT pg_temp.check_staff(
  public.rabota_staff_accept_invite(repeat('b',64))->>'user_id'='00000000-0000-4000-8000-000000000010',
  'Activation links the original pending account');
SELECT pg_temp.check_staff(private.rabota_my_role()='master','Invited master is active');
SELECT pg_temp.check_staff(NOT EXISTS (
  SELECT FROM public.rabota_orders WHERE assigned_user_id<>'00000000-0000-4000-8000-000000000010'
),'New master cannot read other staff orders');

SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
SELECT pg_temp.check_staff(
  (public.rabota_staff_detail('00000000-0000-4000-8000-000000000009')->'member'->'hidden_modules')='["leads"]'::jsonb,
  'Invited visibility settings persisted');
SELECT pg_temp.check_staff(
  jsonb_array_length(public.rabota_staff_detail('00000000-0000-4000-8000-000000000012')->'audit')=5,
  'Member history links prior revoked and replacement invitations without secret data');
SELECT pg_temp.check_staff(
  public.rabota_staff_update('00000000-0000-4000-8000-000000000009','permissions',1,'a2000000-0000-4000-8000-000000000001',
    p_hidden_modules=>ARRAY['leads','orders'],p_shown_modules=>ARRAY[]::text[])->'member'->>'revision'='2',
  'Permission edits use the expected revision');
SELECT pg_temp.check_staff(
  public.rabota_staff_update('00000000-0000-4000-8000-000000000009','permissions',1,'a2000000-0000-4000-8000-000000000001',
    p_hidden_modules=>ARRAY['leads','orders'],p_shown_modules=>ARRAY[]::text[])->'member'->>'revision'='2',
  'Retry after an uncertain response does not write another change');
SELECT pg_temp.expect_staff_error($q$
  SELECT public.rabota_staff_update('00000000-0000-4000-8000-000000000009','role',1,gen_random_uuid(),p_role=>'master')
$q$,'40001');
SELECT pg_temp.check_staff(
  public.rabota_staff_update('00000000-0000-4000-8000-000000000009','role',2,gen_random_uuid(),p_role=>'master')
    ->'member'->'hidden_modules'='["orders"]'::jsonb,
  'Role change drops visibility overrides unavailable to the new role');
SELECT pg_temp.expect_staff_error($q$
  SELECT public.rabota_staff_update('00000000-0000-4000-8000-000000000001','block',1,gen_random_uuid())
$q$,'22023');
SELECT pg_temp.check_staff(
  public.rabota_staff_update('00000000-0000-4000-8000-000000000003','block',1,gen_random_uuid())->'stats'->>'open'='5',
  'Blocking reports open orders assigned to the employee');

SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',false);
SELECT pg_temp.check_staff(private.rabota_my_role() IS NULL AND NOT EXISTS (SELECT FROM public.rabota_orders),
  'An already authenticated employee loses the active role and order access');
SELECT pg_temp.expect_staff_error($q$SELECT public.rabota_request_access()$q$,'42501');

SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
SELECT pg_temp.expect_staff_error($q$
  SELECT public.rabota_approve_master('00000000-0000-4000-8000-000000000003','Разблокировка')
$q$,'22023');
SELECT pg_temp.check_staff(
  public.rabota_staff_update('00000000-0000-4000-8000-000000000003','restore',2,gen_random_uuid())->'member'->>'status'='active',
  'Owner restores the original employee');
SELECT pg_temp.check_staff(
  public.rabota_staff_update('00000000-0000-4000-8000-000000000003','profile',3,gen_random_uuid(),
    'Новое имя','+79990000005')->'member'->>'master_name'='Рауль',
  'Profile edits preserve the historical booking alias');
SELECT public.rabota_staff_update('00000000-0000-4000-8000-000000000007','archive',1,gen_random_uuid());
SELECT pg_temp.check_staff(
  public.rabota_staff_update('00000000-0000-4000-8000-000000000007','restore',2,gen_random_uuid())->'member'->>'status'='pending',
  'Restoring an unapproved archived request does not activate it');
SELECT pg_temp.check_staff(
  public.rabota_approve_master('00000000-0000-4000-8000-000000000005','Старый запрос'),
  'Legacy verified access request remains functional');
SELECT pg_temp.check_staff(
  public.rabota_provision_master('00000000-0000-4000-8000-000000000006','Новый мастер','fresh_master'),
  'Legacy verified staff account remains functional');
SELECT pg_temp.expect_staff_error($q$
  SELECT public.rabota_provision_master('00000000-0000-4000-8000-000000000008','Рауль','raul_new')
$q$,'23505');

RESET ROLE;
SELECT pg_temp.check_staff((
  SELECT count(*)=7 FROM public.rabota_orders WHERE assigned_user_id='00000000-0000-4000-8000-000000000003'
),'Original employee order IDs are preserved');
SELECT pg_temp.check_staff((
  SELECT sum(amount)=1250 FROM public.rabota_finance_operations WHERE master_user_id='00000000-0000-4000-8000-000000000003'
),'Financial history remains unchanged');
SELECT pg_temp.check_staff(NOT EXISTS (
  SELECT FROM private.rabota_staff_audit WHERE changes::text LIKE '%' || repeat('a',64) || '%'
),'Event metadata contains no credentials');

INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
  ('00000000-0000-4000-8000-000000000013','changing-address@example.test',now());
SET ROLE authenticated;
SELECT public.rabota_staff_invite('a1000000-0000-4000-8000-000000000009',encode(sha256(convert_to(repeat('f',64),'UTF8')),'hex'),
  'Смена адреса','+79990000006','changing-address@example.test','manager',ARRAY[]::text[],ARRAY[]::text[]);
RESET ROLE;
UPDATE auth.users SET email='new-address@example.test' WHERE id='00000000-0000-4000-8000-000000000013';
INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
  ('00000000-0000-4000-8000-000000000014','changing-address@example.test',now());
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.email','changing-address@example.test',false);
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000013',false);
SELECT pg_temp.expect_staff_error($q$SELECT public.rabota_staff_accept_invite(repeat('f',64))$q$,'42501');
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000014',false);
SELECT pg_temp.expect_staff_error($q$SELECT public.rabota_staff_accept_invite(repeat('f',64))$q$,'42501');
RESET ROLE;
SET ROLE anon;
SELECT pg_temp.expect_staff_error($q$SELECT public.rabota_staff_accept_invite(repeat('a',64))$q$,'42501');
RESET ROLE;
