SELECT test_check((SELECT count(*)=1 FROM rabota_members WHERE role='owner' AND active),'single owner');
SELECT test_check((SELECT count(*)=1 FROM private.rabota_staff_audit WHERE action='activated'),'single event');
SELECT test_check((SELECT invite_hash IS NULL AND expires_at IS NULL AND revision=6 FROM private.rabota_company),'consumed');
SET ROLE anon;
SELECT set_config('request.headers',jsonb_build_object('x-rabota-control',repeat('a',64))::text,false);
SELECT test_error($q$SELECT rabota_company_admin_v1('https://a.example.test','invite',6,'b1000000-0000-4000-8000-000000000008',
  'Юг','worker@example.test',repeat('2',64))$q$,'PT409');
SELECT test_error($q$SELECT rabota_company_admin_v1('https://a.example.test','revoke',6,'b1000000-0000-4000-8000-000000000008',
  null,null,null)$q$,'PT409');
SELECT test_check((rabota_company_admin_v1('https://a.example.test','rename',6,'b1000000-0000-4000-8000-000000000009',
  'Север 2',null,null)->>'status')='active','rename');
SET ROLE authenticated;
SET request.jwt.claim.iss='https://aaaaaaaaaaaaaaaaaaaa.supabase.co/auth/v1';
SET request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
SET request.jwt.claim.session_id='00000000-0000-4000-8000-000000000001';
SELECT test_error($q$SELECT rabota_company_claim_v1(repeat('5',64))$q$,'22023');
SELECT rabota_staff_invite('a1000000-0000-4000-8000-000000000009',encode(sha256(convert_to(repeat('f',64),'UTF8')),'hex'),
    'Мастер','+79990000001','worker@example.test','master',ARRAY[]::text[],ARRAY[]::text[]);
SET request.jwt.claim.sub='00000000-0000-4000-8000-000000000002';
SET request.jwt.claim.session_id='00000000-0000-4000-8000-000000000002';
SELECT test_check(rabota_staff_accept_invite(repeat('f',64))->>'role'='master','new master');
SELECT test_error($q$SELECT rabota_staff_list(0,200)$q$,'42501');
RESET ROLE;
SELECT test_check((SELECT count(*)=2 FROM public.rabota_members WHERE active),'own team');
INSERT INTO public.rabota_orders(name) VALUES ('Тест компании А');
