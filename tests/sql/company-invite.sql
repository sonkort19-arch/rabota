SET ROLE anon;
SELECT test_error('SELECT * FROM private.rabota_company','42501');
SELECT test_error($q$SELECT rabota_company_admin_v1('https://a.example.test','read',null,null,null,null,null)$q$,'42501');
SELECT test_error($q$SELECT rabota_company_claim_v1(repeat('5',64))$q$,'42501');
SELECT set_config('request.headers',jsonb_build_object('x-rabota-control',repeat('b',64))::text,false);
SELECT test_error($q$SELECT rabota_company_admin_v1('https://a.example.test','read',null,null,null,null,null)$q$,'42501');
SELECT set_config('request.headers',jsonb_build_object('x-rabota-control',repeat('a',64))::text,false);
SELECT test_error($q$SELECT rabota_company_admin_v1('https://b.example.test','read',null,null,null,null,null)$q$,'42501');
SELECT test_check((rabota_company_admin_v1('https://a.example.test','read',null,null,null,null,null)->>'status')='free','free');
SELECT test_check((rabota_company_admin_v1('https://a.example.test','invite',0,'b1000000-0000-4000-8000-000000000001',
  'Север','OWNER@example.test',repeat('3',64))->>'revision')='1','pending');
SELECT test_check((rabota_company_admin_v1('https://a.example.test','invite',0,'b1000000-0000-4000-8000-000000000001',
  'Север','owner@example.test',repeat('3',64))->>'revision')='1','replay');
SELECT test_error($q$SELECT rabota_company_admin_v1('https://a.example.test','invite',0,'b1000000-0000-4000-8000-000000000001',
  'Юг','owner@example.test',repeat('3',64))$q$,'PT409');
SELECT test_error($q$SELECT rabota_company_admin_v1('https://a.example.test','revoke',0,'b1000000-0000-4000-8000-000000000002',
  null,null,null)$q$,'PT409');
SELECT test_check((rabota_company_admin_v1('https://a.example.test','revoke',1,'b1000000-0000-4000-8000-000000000002',
  null,null,null)->>'email') IS NULL,'revoked');
SELECT rabota_company_admin_v1('https://a.example.test','invite',2,'b1000000-0000-4000-8000-000000000003',
  'Север','owner@example.test',repeat('4',64));
RESET ROLE;
UPDATE private.rabota_company SET expires_at=now()-interval '1 second';
SET ROLE anon;
SELECT test_check((rabota_company_admin_v1('https://a.example.test','read',null,null,null,null,null)->>'status')='expired','expired');
SET ROLE authenticated;
SELECT test_error('SELECT * FROM private.rabota_company','42501');
SELECT test_error($q$SELECT rabota_company_admin_v1('https://a.example.test','read',null,null,null,null,null)$q$,'42501');
SET request.jwt.claim.iss='https://aaaaaaaaaaaaaaaaaaaa.supabase.co/auth/v1';
SET request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
SET request.jwt.claim.session_id='00000000-0000-4000-8000-000000000001';
SELECT test_error($q$SELECT rabota_company_claim_v1(repeat('4',64))$q$,'22023');
SET ROLE anon;
SELECT rabota_company_admin_v1('https://a.example.test','invite',3,'b1000000-0000-4000-8000-000000000004',
  'Север','owner@example.test',repeat('6',64));
SELECT rabota_company_admin_v1('https://a.example.test','invite',4,'b1000000-0000-4000-8000-000000000005',
  'Север','owner@example.test',repeat('5',64));
SET ROLE authenticated;
SELECT test_error($q$SELECT rabota_company_claim_v1(repeat('3',64))$q$,'22023');
SELECT test_error($q$SELECT rabota_company_claim_v1(repeat('6',64))$q$,'22023');
SELECT test_error($q$SELECT rabota_company_claim_v1(repeat('5',64))$q$,'42501');
SET request.jwt.claim.sub='00000000-0000-4000-8000-000000000002';
SET request.jwt.claim.session_id='00000000-0000-4000-8000-000000000002';
SELECT test_error($q$SELECT rabota_company_claim_v1(repeat('5',64))$q$,'42501');
SELECT test_error($q$SELECT rabota_request_access()$q$,'42501');
RESET ROLE;
UPDATE auth.users SET email_confirmed_at=now() WHERE email='owner@example.test';
SET ROLE authenticated;
SET request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
SELECT test_error($q$SELECT rabota_company_claim_v1(repeat('5',64))$q$,'42501');
SET request.jwt.claim.session_id='00000000-0000-4000-8000-000000000001';
SET request.jwt.claim.iss='https://bbbbbbbbbbbbbbbbbbbb.supabase.co/auth/v1';
SELECT test_error($q$SELECT rabota_company_claim_v1(repeat('5',64))$q$,'42501');
