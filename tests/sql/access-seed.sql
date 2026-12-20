-- Disposable, empty schema only. Owner 1, canonical master 2, managers 3 and 4, helper 5, second master 6.
DO $$ BEGIN IF EXISTS(SELECT FROM public.rabota_members) OR EXISTS(SELECT FROM auth.users) THEN RAISE EXCEPTION 'Expected an empty, isolated PostgreSQL fixture'; END IF; END $$;
INSERT INTO auth.users(id) SELECT ('00000000-0000-4000-8000-00000000000'||n)::uuid FROM generate_series(1,6) n;
INSERT INTO auth.sessions(id,user_id) SELECT id,id FROM auth.users;
INSERT INTO public.rabota_members(user_id,role,full_name,master_name,activated_at)
SELECT id, CASE right(id::text,1) WHEN '1' THEN 'owner' WHEN '2' THEN 'master' WHEN '5' THEN 'helper' WHEN '6' THEN 'master' ELSE 'manager' END,
       'QA '||right(id::text,1),CASE WHEN right(id::text,1) IN ('2','6') THEN 'QA '||right(id::text,1) ELSE '' END,now()
FROM auth.users;
INSERT INTO private.rabota_payroll_policy_v3(master_user_id,activated_at,approved_by,backup_reference)
 VALUES('00000000-0000-4000-8000-000000000002',now()-interval '30 days','00000000-0000-4000-8000-000000000001','QA');
