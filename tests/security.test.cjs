const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const cache=new Map();
const authId='11111111-1111-4111-8111-111111111111';
const otherId='22222222-2222-4222-8222-222222222222';
let profile,events,signIns,authFailure,profileFailure,budgetAllowed,selectedOwner;
const tokens={access_token:'valid-token',refresh_token:'FAKE_REFRESH_NOT_FOR_LOGS'};

function clientMock() {
  return {
    auth:{
      getUser:async(token)=>token==='valid-token'?{data:{user:{id:authId,email:'fixture@example.test'}},error:null}:{data:{user:null},error:{message:'invalid'}},
      signInWithPassword:async()=>{signIns++;return authFailure?{data:{},error:{message:'FAKE_INTERNAL_ERROR'}}:{data:{user:{id:authId,email:'fixture@example.test'},session:tokens},error:null};},
      signOut:async()=>({error:null})
    },
    rpc:async(name)=>({data:name==='consume_security_budget'?budgetAllowed:{events:1,budgets:1},error:null}),
    from(table) {
      if(table==='profiles')return{select:()=>({eq:()=>({maybeSingle:async()=>({data:profileFailure?null:profile,error:null})})})};
      assert.equal(table,'security_events');
      const builder={
        owner:null,
        insert:async(row)=>{events.push({...row,id:`event-${events.length}`,occurred_at:new Date().toISOString()});return{error:null};},
        select(){return this;},gte(){return this;},order(){return this;},limit(){return this;},
        eq(column,value){assert.equal(column,'auth_user_id');selectedOwner=value;this.owner=value;return this;},
        then(resolve,reject){return Promise.resolve({data:events.filter((row)=>!this.owner||row.auth_user_id===this.owner),error:null}).then(resolve,reject);}
      };return builder;
    }
  };
}
function load(file) {
  if(cache.has(file))return cache.get(file);
  const module={exports:{}};
  const source=fs.readFileSync(path.join(__dirname,'..',file),'utf8');
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true}}).outputText;
  new Function('require','module','exports',code)((name)=>{
    if(name==='@supabase/supabase-js')return{createClient:clientMock};
    if(name.startsWith('@/'))return load(`src/${name.slice(2)}.ts`);
    return require(name);
  },module,module.exports);cache.set(file,module.exports);return module.exports;
}
const security=load('src/lib/server/security.ts');
const login=load('src/app/api/auth/login/route.ts');
const history=load('src/app/api/security-events/route.ts');
const retention=load('src/app/api/internal/security-retention/route.ts');
function setup() {
  process.env.NEXT_PUBLIC_AUTH_PROVIDER='supabase';process.env.NEXT_PUBLIC_SUPABASE_URL='https://fixture.supabase.co';process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY='FAKE_ANON';
  process.env.SECURITY_AUDIT_ENABLED='true';process.env.SUPABASE_SERVICE_ROLE_KEY='FAKE_SERVER_KEY';process.env.VERCEL='1';
  delete process.env.SECURITY_ADMIN_USER_IDS;delete process.env.SUPABASE_AUTH_IP_FORWARDING;delete process.env.CRON_SECRET;
  profile={app_user_id:'wallet-a',name:'Fixture',group_id:'group-a',group_name:'Grupo A',role:'member'};
  events=[];signIns=0;authFailure=false;profileFailure=false;budgetAllowed=true;selectedOwner=null;
}
function request(route='/api/auth/login',body={email:'fixture@example.test',password:'FAKE_PASSWORD_NOT_FOR_LOGS'},extra={}) {
  return new Request(`https://app.example.test${route}`,{method:'POST',headers:{Origin:'https://app.example.test','Content-Type':'application/json','x-vercel-forwarded-for':'203.0.113.42',...extra},body:JSON.stringify(body)});
}
const actor=()=>({authId,profile:{id:profile.app_user_id,name:profile.name,email:'fixture@example.test',groupId:profile.group_id,groupName:profile.group_name,role:profile.role}});

test('security records exclude passwords, bearer tokens, cookies, email, query strings and raw user agents',()=>{
  setup();
  const req=request('/api/auth/login?token=FAKE_QUERY',undefined,{Cookie:'session=FAKE_COOKIE',Authorization:'Bearer FAKE_BEARER','User-Agent':'Chrome/999 Windows FAKE_UA_SECRET'});
  const event=security.buildSecurityEvent(req,actor(),'login_success','success','/api/auth/login');
  assert.equal(event.auth_user_id,authId);assert.equal(event.ip_address,'203.0.113.42');assert.equal(event.browser,'Chrome');assert.equal(event.operating_system,'Windows');
  assert.equal(event.path,'/api/auth/login');
  assert.doesNotMatch(JSON.stringify(event),/FAKE_|fixture@example|password|authorization|cookie|refresh_token|access_token/i);
  const second=security.buildSecurityEvent(req,actor(),'ai_completed','success','/api/ai-investments');
  assert.equal(event.request_id,second.request_id);
});

test('IP is accepted only from configured Vercel ingress and must be a single valid IP',()=>{
  setup();
  assert.equal(security.trustedClientIp(request()),'203.0.113.42');
  assert.equal(security.trustedClientIp(request(undefined,undefined,{'x-vercel-forwarded-for':'203.0.113.42, 127.0.0.1'})),null);
  assert.equal(security.trustedClientIp(request(undefined,undefined,{'x-vercel-forwarded-for':'not-an-ip','x-forwarded-for':'203.0.113.43'})),null);
  process.env.VERCEL='0';assert.equal(security.trustedClientIp(request()),null);
});

test('credentials are used only for authentication and successful login logs have server-verified identity',async()=>{
  setup();const response=await login.POST(request());assert.equal(response.status,200);
  const body=await response.json();assert.equal(body.session.access_token,'valid-token');assert.equal(body.user.id,'wallet-a');
  assert.equal(events[0].event_type,'login_success');assert.equal(events[0].auth_user_id,authId);
  assert.doesNotMatch(JSON.stringify(events),/FAKE_PASSWORD|FAKE_REFRESH|valid-token|fixture@example/);
  assert.match(response.headers.get('cache-control'),/no-store/);
});

test('invalid credentials and unprovisioned profiles cannot establish an application session',async()=>{
  setup();authFailure=true;
  const rejected=await login.POST(request());assert.equal(rejected.status,401);assert.equal(events[0].auth_user_id,null);
  assert.doesNotMatch(JSON.stringify(await rejected.json()),/FAKE_INTERNAL_ERROR/);
  setup();profileFailure=true;
  const missing=await login.POST(request());assert.equal(missing.status,403);assert.equal(events[0].event_type,'login_failure');
});

test('cross-origin login, extra metadata and oversized bodies are rejected',async()=>{
  setup();assert.equal((await login.POST(request(undefined,undefined,{Origin:'https://other.example.test'}))).status,403);assert.equal(signIns,0);
  assert.equal((await login.POST(request(undefined,{email:'fixture@example.test',password:'secret123',role:'master'}))).status,400);
  assert.equal((await login.POST(request(undefined,{email:'fixture@example.test',password:'x'.repeat(10000)}))).status,413);
  assert.equal(signIns,0);
});

test('rate limit blocks authentication before contacting the auth provider',async()=>{
  setup();budgetAllowed=false;assert.equal((await login.POST(request())).status,429);assert.equal(signIns,0);
  assert.equal(security.consumeLocalBudget('fixture-limit',2,1000),true);assert.equal(security.consumeLocalBudget('fixture-limit',2,1000),true);assert.equal(security.consumeLocalBudget('fixture-limit',2,1000),false);assert.equal(security.consumeLocalBudget('fixture-limit',2,61000),true);
});

test('session verification ignores cookies and user metadata; platform access requires an explicit Auth UUID and master role',async()=>{
  setup();
  assert.equal(await security.verifyRequestActor(new Request('https://app.example.test',{headers:{Cookie:'financeos_session=active;financeos_session_user=admin'}})),null);
  const verified=await security.verifyRequestActor(new Request('https://app.example.test',{headers:{Authorization:'Bearer valid-token'}}));
  assert.equal(verified.profile.role,'member');
  process.env.SECURITY_ADMIN_USER_IDS=authId;assert.equal(security.isPlatformSecurityAdmin(verified),false);
  verified.profile.role='master';assert.equal(security.isPlatformSecurityAdmin(verified),true);
  process.env.SECURITY_ADMIN_USER_IDS='wallet-a';assert.equal(security.isPlatformSecurityAdmin(verified),false);
});

test('users can read only their own history, including when a platform scope is requested manually',async()=>{
  setup();events=[{id:'one',auth_user_id:authId},{id:'two',auth_user_id:otherId}];
  const mine=await history.GET(new Request('https://app.example.test/api/security-events',{headers:{Authorization:'Bearer valid-token'}}));
  assert.equal(mine.status,200);assert.equal(selectedOwner,authId);assert.equal((await mine.json()).events.length,1);
  const other=await history.GET(new Request('https://app.example.test/api/security-events?scope=platform',{headers:{Authorization:'Bearer valid-token'}}));assert.equal(other.status,403);
  assert.equal((await history.GET(new Request('https://app.example.test/api/security-events'))).status,401);
});

test('platform operator must be allowlisted; disabled audit is explicitly shown as unconfigured',async()=>{
  setup();profile.role='master';process.env.SECURITY_ADMIN_USER_IDS=authId;events=[{id:'one',auth_user_id:authId},{id:'two',auth_user_id:otherId}];
  const response=await history.GET(new Request('https://app.example.test/api/security-events?scope=platform',{headers:{Authorization:'Bearer valid-token'}}));
  assert.equal(response.status,200);assert.equal((await response.json()).events.length,2);
  process.env.SECURITY_AUDIT_ENABLED='false';
  const disabled=await history.GET(new Request('https://app.example.test/api/security-events',{headers:{Authorization:'Bearer valid-token'}}));assert.equal((await disabled.json()).configured,false);
});

test('logout endpoint cannot create an arbitrary event or choose another actor',async()=>{
  setup();const response=await history.POST(request('/api/security-events',{event_type:'login_success',auth_user_id:otherId,token:'FAKE_TOKEN'},{Authorization:'Bearer valid-token'}));
  assert.equal(response.status,204);assert.equal(events[0].event_type,'logout_requested');assert.equal(events[0].source,'client_reported');assert.equal(events[0].auth_user_id,authId);assert.doesNotMatch(JSON.stringify(events),/FAKE_TOKEN/);
});

test('retention endpoint requires the configured secret, not a user session',async()=>{
  setup();process.env.CRON_SECRET='x'.repeat(40);
  assert.equal((await retention.GET(new Request('https://app.example.test/api/internal/security-retention',{headers:{Authorization:'Bearer valid-token'}}))).status,401);
  assert.equal((await retention.GET(new Request('https://app.example.test/api/internal/security-retention',{headers:{Authorization:`Bearer ${process.env.CRON_SECRET}`}}))).status,200);
});

test('production AI endpoint cannot authenticate through forged demonstration cookies',async()=>{
  setup();const previous=process.env.NODE_ENV;process.env.NODE_ENV='production';process.env.NEXT_PUBLIC_AUTH_PROVIDER='local';
  try{
    const ai=load('src/app/api/ai-investments/route.ts');
    const {NextRequest}=require('next/server');
    const req=new NextRequest('https://app.example.test/api/ai-investments',{method:'POST',headers:{Cookie:'financeos_session=active; financeos_session_user=admin%40financeos.local','Content-Type':'application/json'},body:'{}'});
    assert.equal((await ai.POST(req)).status,401);
  }finally{if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous;}
});

test('database audit is private and append-only to the application, with bounded retention',()=>{
  const sql=fs.readFileSync(path.join(__dirname,'../supabase/security_audit.sql'),'utf8');
  assert.match(sql,/enable row level security/);
  assert.match(sql,/revoke all on public.security_events,public.security_rate_limits from public,anon,authenticated,service_role/);
  assert.match(sql,/grant select,insert on public.security_events to service_role/);
  assert.match(sql,/occurred_at<now\(\)-interval '30 days'/);
  assert.match(sql,/revoke all on function public.purge_expired_security_events\(\) from public,anon,authenticated/);
  assert.doesNotMatch(sql,/create policy|grant .*to authenticated/i);
});

test('response headers prevent embedding and API caching without breaking Next inline scripts',async()=>{
  const config=(await import('../next.config.mjs')).default;const headers=await config.headers();
  assert.equal(config.poweredByHeader,false);
  const all=headers.find((item)=>item.source==='/:path*').headers;
  assert.ok(all.some((item)=>item.key==='X-Frame-Options'&&item.value==='DENY'));
  assert.ok(all.some((item)=>item.key==='Content-Security-Policy'&&item.value.includes("frame-ancestors 'none'")));
  assert.ok(headers.find((item)=>item.source==='/api/:path*').headers.some((item)=>item.value.includes('no-store')));
});
