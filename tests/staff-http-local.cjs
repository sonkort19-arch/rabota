'use strict';
const assert = require('node:assert/strict');
const {createHash, createHmac, randomBytes, randomUUID} = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const directory = process.env.RABOTA_STAFF_HTTP_DIRECTORY;
assert.match(directory, /^\/tmp\/rabota-staff-http\.[a-zA-Z0-9]+$/);
const authOrigin = 'http://127.0.0.1:54213';
const restOrigin = 'http://127.0.0.1:54214';
const smtpPort = 54215;
const dbPort = '54212';
const sql = (command) => {
  const result = spawnSync('psql', ['-XAtq','-v','ON_ERROR_STOP=1','-c',command], {
    env: {PATH:process.env.PATH, PGHOST:directory, PGPORT:dbPort, PGUSER:'postgres',
      PGDATABASE:'rabota_qa_rehearsal', PGPASSWORD:process.env.RABOTA_STAFF_HTTP_DB_PASSWORD}, encoding:'utf-8'
  });
  assert.equal(result.status,0,result.stderr);
  return result.stdout.trim();
};
const password = randomUUID();
const jwtSecret = process.env.RABOTA_STAFF_HTTP_JWT_SECRET;
assert.match(jwtSecret,/^[a-f0-9]{64}$/);
function adminToken() {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({alg:'HS256',typ:'JWT'});
  const claims = encode({role:'service_role',exp:Math.floor(Date.now()/1000)+120});
  return `${header}.${claims}.${createHmac('sha256',jwtSecret).update(`${header}.${claims}`).digest('base64url')}`;
}
const digest = value => createHash('sha256').update(value,'utf8').digest('hex');
async function request(origin, path, {token, method='GET', value, expected=200}={}) {
  const response = await fetch(origin+path, {method,redirect:'manual',signal:AbortSignal.timeout(6000),headers:{...(value?{'Content-Type':'application/json'}:{}),
    ...(token?{Authorization:'Bearer '+token}:{}),...(method==='PATCH'||method==='POST'?{Prefer:'return=representation'}:{})},
    body:value?JSON.stringify(value):undefined});
  const text = await response.text();
  let body;
  try {body=JSON.parse(text);} catch {body=null;}
  assert.ok([expected].flat().includes(response.status), `${method} ${path.split('?')[0]} returned ${response.status} (${body?.code||body?.error_code||'-'})`);
  return {body,location:response.headers.get('location')};
}
const auth = (path,options) => request(authOrigin,path,options);
const rest = async (path,options) => (await request(restOrigin,path,options)).body;
const call = (token,name,value,expected=200) => rest('/rpc/rabota_'+name,{token,method:'POST',value,expected});
const get = (token,name,expected=200) => rest('/'+name,{token,expected});
const orders = token => get(token,'rabota_orders?select=id,assigned_user_id&order=id');
const roster = token => get(token,'rpc/rabota_staff_list');
const detail = (token,uid) => get(token,'rpc/rabota_staff_detail?p_user_id='+uid);
async function login(email) {
  const {body} = await auth('/token?grant_type=password',{method:'POST',value:{email,password}});
  assert.equal(body.user.email,email);
  assert.ok(body.access_token);
  return body;
}
async function signup(email) {
  await auth('/signup',{method:'POST',value:{email,password,data:{role:'owner',full_name:'Meta cannot grant role'}}});
}
async function createConfirmedAccount(email) {
  const {body} = await auth('/admin/users', {token:adminToken(),method:'POST',
    value:{email,password,email_confirm:true,role:'authenticated'}});
  assert.match(body.id,/^[a-f0-9-]{36}$/);
  return body;
}
async function confirm(email) {
  const deadline=Date.now()+10000;
  do {
    const files=fs.readdirSync(directory).filter(name=>name.startsWith('message-'));
    for (const file of files) {
      const message=fs.readFileSync(path.join(directory,file),'utf8');
      if (!message.includes(email)) continue;
      const decoded=message.replace(/=\n/g,'').replace(/=3D/g,'=').replace(/&amp;/g,'&');
      const candidate = decoded.match(/http:\/\/127\.0\.0\.1:54213\/[^"\s<]+/g)?.find(url=>url.includes('token='));
      assert.ok(candidate,'local confirmation link missing');
      const link=new URL(candidate);
      const {location}=await auth(link.pathname+link.search,{expected:[302,303]});
      const result=new URL(location);
      assert.equal(result.origin,authOrigin);
      assert.ok(new URLSearchParams(result.hash.slice(1)).has('access_token'));
      return;
    }
    await new Promise(resolve=>setTimeout(resolve,70));
  } while (Date.now()<deadline);
  throw Error('local confirmation mail did not arrive');
}
const ownerEmail='staff-test-owner@rabota-qa.example';
const existingEmail='manager-candidate@rabota-qa.example';
const newEmail='master-candidate@rabota-qa.example';
function invitation(email,role,name) {
  const proof=digest(randomBytes(32).toString('hex'));
  return { proof, payload: {p_request_id:randomUUID(),p_token_hash:digest(proof),p_full_name:name,p_phone:'+79000000042',
    p_email:email,p_role:role,p_hidden_modules:[],p_shown_modules:[]} };
}
function fingerprint() {
  return sql(`SELECT md5(string_agg(v,'|' ORDER BY v)) FROM (
    SELECT to_jsonb(o)::text v FROM public.rabota_orders o WHERE id::text LIKE 'a0000000-%'
    UNION ALL SELECT to_jsonb(f)::text FROM public.rabota_finance_operations f
    UNION ALL SELECT to_jsonb(e)::text FROM private.rabota_payroll_earnings_v3 e
    UNION ALL SELECT to_jsonb(r)::text FROM private.rabota_payroll_refunds_v3 r
  ) history`);
}
async function ready(origin, pathname) {
  for (let attempt=0; attempt<100; attempt++) {
    try {
      if ((await fetch(origin+pathname,{signal:AbortSignal.timeout(500)})).ok) return;
    } catch { /* Wait for the loopback service. */ }
    await new Promise(resolve=>setTimeout(resolve,80));
  }
  throw Error('A loopback service did not start');
}

async function run() {
  await Promise.all([ready(authOrigin,'/health'),ready(restOrigin,'/')]);
  const ownerAccount=await createConfirmedAccount(ownerEmail);
  sql(`INSERT INTO public.rabota_members(user_id,role,active,email) VALUES ('${ownerAccount.id}','owner',true,'${ownerEmail}')`);
  const initialHistory=fingerprint();
  const owner=(await login(ownerEmail)).access_token;
  await signup(existingEmail);
  await auth('/token?grant_type=password',{method:'POST',value:{email:existingEmail,password},expected:400});
  await confirm(existingEmail);
  const existing=await login(existingEmail);
  assert.equal((await orders(existing.access_token)).length,0);
  assert.equal((await get(existing.access_token,'rabota_finance_operations?select=id')).length,0);
  await get(existing.access_token,'rpc/rabota_staff_list',403);
  // Create concurrently and simulate one UI retry, both receipts refer to the same invite.
  const m=invitation(existingEmail,'manager','Менеджер Приглашённый');
  const receipts=await Promise.all([call(owner,'staff_invite',m.payload),call(owner,'staff_invite',m.payload)]);
  assert.equal(receipts[0].id,receipts[1].id);
  assert.equal(receipts[0].status,'invited');
  assert.equal(JSON.stringify(receipts[0]).includes(m.proof),false);
  assert.equal(JSON.stringify(receipts[0]).includes(m.payload.p_token_hash),false);
  assert.ok((await roster(owner)).some(row=>row.id===m.payload.p_request_id));
  await call(owner,'staff_accept_invite',{p_token:m.proof},403);
  const attempts = await Promise.all([0,1].map(() => call(existing.access_token,'staff_accept_invite',{p_token:m.proof},[200,400])));
  const [manager] = attempts.filter(attempt=>attempt.active);
  assert.equal(attempts.filter(attempt=>attempt.code==='22023').length,1);
  assert.equal(manager.user_id,existing.user.id);
  assert.equal(manager.role,'manager');
  assert.equal(manager.active,true);
  await call(existing.access_token,'staff_accept_invite',{p_token:m.proof},400);
  assert.equal((await orders(existing.access_token)).length,9);
  assert.equal((await get(existing.access_token,'rabota_finance_operations?select=id')).length,0);
  const masterInvite=invitation(newEmail,'master','Мастер Приглашённый');
  await call(owner,'staff_invite',masterInvite.payload);
  await signup(newEmail);
  await confirm(newEmail);
  const newAccount=await login(newEmail);
  const acceptedMaster=await call(newAccount.access_token,'staff_accept_invite',{p_token:masterInvite.proof});
  assert.equal(acceptedMaster.user_id,newAccount.user.id);
  assert.equal(acceptedMaster.role,'master');
  assert.equal((await orders(newAccount.access_token)).length,0);
  assert.equal((await get(newAccount.access_token,'rabota_finance_operations?select=id')).length,0);
  assert.ok((await get(owner,'rpc/rabota_assignable_masters')).some(m=>m.master_name===acceptedMaster.master_name));
  const actorUpdate=async(token,uid,action,params={},expected=200)=>{
    const d=await detail(owner,uid);
    return call(token,'staff_update',{p_user_id:uid,p_action:action,p_revision:d.member.revision,p_request_id:randomUUID(),...params},expected);
  };
  const testOrder=randomUUID();
  await rest('/rabota_orders',{token:owner,method:'POST',expected:201,value:{
    id:testOrder,name:'Синтетическое назначение',master:acceptedMaster.master_name
  }});
  assert.deepEqual((await orders(newAccount.access_token)).map(order=>order.id),[testOrder]);
  await actorUpdate(newAccount.access_token,newAccount.user.id,'role',{p_role:'manager'},403);
  await actorUpdate(owner,newAccount.user.id,'block');
  assert.ok(!(await get(owner,'rpc/rabota_assignable_masters')).some(m=>m.master_name===acceptedMaster.master_name));
  assert.deepEqual(await orders(newAccount.access_token),[]);
  assert.deepEqual(await get(newAccount.access_token,'rabota_members?select=active'),[{active:false}]);
  await actorUpdate(owner,newAccount.user.id,'restore');
  assert.deepEqual(await orders(newAccount.access_token),[]);
  assert.deepEqual(await get(newAccount.access_token,'rabota_members?select=user_id'),[]);
  const renewed=(await auth('/token?grant_type=refresh_token',{method:'POST',value:{refresh_token:newAccount.refresh_token}})).body;
  assert.deepEqual(await orders(renewed.access_token),[]);
  const freshMaster=await login(newEmail);
  assert.deepEqual((await orders(freshMaster.access_token)).map(order=>order.id),[testOrder]);
  assert.ok((await detail(owner,newAccount.user.id)).audit.some(entry=>entry.action==='activated'));
  await actorUpdate(owner,existing.user.id,'permissions',{p_hidden_modules:['leads'],p_shown_modules:[]});
  assert.deepEqual(await get(existing.access_token,'rabota_leads?select=id'),[]);
  await actorUpdate(owner,existing.user.id,'role',{p_role:'master'});
  assert.deepEqual(await orders(existing.access_token),[]);
  await actorUpdate(owner,existing.user.id,'archive');
  assert.deepEqual(await get(existing.access_token,'rabota_members?select=active'),[{active:false}]);
  const inactiveInviteEmail='inactive-candidate@rabota-qa.example';
  await createConfirmedAccount(inactiveInviteEmail);
  const inactiveInviteAccount=await login(inactiveInviteEmail);
  const revoked=invitation(inactiveInviteEmail,'manager','Отозванное Приглашение');
  await call(owner,'staff_invite',revoked.payload);
  await call(owner,'staff_revoke_invite',{p_invite_id:revoked.payload.p_request_id});
  await call(inactiveInviteAccount.access_token,'staff_accept_invite',{p_token:revoked.proof},400);
  const expired=invitation(inactiveInviteEmail,'manager','Просроченное Приглашение');
  await call(owner,'staff_invite',expired.payload);
  sql(`UPDATE private.rabota_staff_invitations SET created_at=now()-interval '10 days',expires_at=now()-interval '1 day' WHERE id='${expired.payload.p_request_id}'`);
  await call(inactiveInviteAccount.access_token,'staff_accept_invite',{p_token:expired.proof},400);
  assert.deepEqual(await get(inactiveInviteAccount.access_token,'rabota_members?select=user_id'),[]);
  assert.equal(fingerprint(),initialHistory,'historic orders, ledgers and payroll changed');
  const historical=await get(owner,'rpc/rabota_staff_payroll_v1?p_member_id=a2000000-0000-4000-8000-000000000003&p_history=true');
  assert.equal(historical.terms.rate_percent,50);
  assert.equal(historical.terms.bonus,1500);
  console.log('PASS: real GoTrue email confirmation, existing-account binding, manager/master invitations, one-time acceptance, access scope, block/restore JWT fencing, staff audit, payroll terms and historical fingerprints');
}

function listenForMail() {
  let count = 0;
  const server = net.createServer(socket => {
    socket.setEncoding('utf8');
    socket.write('220 rabota-qa.example ESMTP\r\n');
    let content = '', mode = false, lines = '';
    socket.on('data', data => {
      lines += data;
      for (;;) {
        const end = lines.indexOf('\r\n');
        if (end < 0) break;
        const line = lines.slice(0, end);
        lines = lines.slice(end + 2);
        if (mode) {
          if (line === '.') {
            fs.writeFileSync(path.join(directory, `message-${++count}.eml`), content, {mode:0o600});
            mode = false;
            content = '';
            socket.write('250 queued\r\n');
          } else content += line + '\n';
        } else if (line === 'DATA') {
          mode = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (line === 'QUIT') socket.end('221 bye\r\n');
        else if (/^(EHLO|HELO) /i.test(line)) socket.write('250 rabota-qa.example\r\n');
        else socket.write('250 OK\r\n');
      }
    });
  });
  server.listen(smtpPort, '127.0.0.1');
}

if (process.argv[2]==='smtp') listenForMail();
else if (process.argv[2]==='fingerprint') console.log(fingerprint());
else if (process.argv[2]==='verify') run().catch(error=>{console.error(error.stack);process.exitCode=1;});
else throw Error('Start this scenario through tests/staff-http-local.sh');
