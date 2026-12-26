const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const cache = new Map();
let client;
function load(file) {
  if(cache.has(file)) return cache.get(file);
  const module = {exports:{}};
  const code=ts.transpileModule(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  new Function('require','module','exports',code)((name) => {
    if(name==='@/lib/supabase/client') return {getSupabaseBrowserClient:() => client};
    if(name.startsWith('@/')) return load(`src/${name.slice(2)}.ts`);
    return require(name);
  },module,module.exports);
  cache.set(file,module.exports);return module.exports;
}
const work=load('src/lib/work-management.ts');
const administration=load('src/lib/user-administration.ts');
const roles=load('src/lib/roles.ts');
const hours=load('src/lib/work-hours.ts');
const userModule=load('src/lib/users.ts');
const profile=(id) => {const person=userModule.findAppUserById(id);return {...person,id:person.id,appUserId:person.id,defaultCurrency:'EUR',theme:'dark'};};
const master=profile('master-user'),manager=profile('manager-demo'),worker=profile('eduarda-bonalume');
const person=(p) => ({id:p.id,appUserId:p.appUserId,groupId:p.groupId,name:p.name,role:p.role});
const assignment={managerId:manager.id,workerId:worker.id,groupId:master.groupId,canAdjust:true,canPay:true};
const entry=(extra={}) => ({id:'work-1',appUserId:worker.id,groupId:worker.groupId,userName:worker.name,workDate:'2026-01-02',clockInAt:'2026-01-02T08:00:00Z',clockInTime:'09:00',clockOutAt:'2026-01-02T16:00:00Z',clockOutTime:'17:00',intervalMinutes:60,paymentType:'hourly',hourlyRate:20,entrySource:'manual',closedAutomatically:false,createdAt:'2026-01-02T16:00:00Z',updatedAt:'2026-01-02T16:00:00Z',...extra});
const adjustment={clockIn:'08:00',clockOut:'17:00',interval:60,paymentType:'hourly',rate:20,reason:'Entrada corrigida com o usuário'};
const payment={requestId:'request-one',amount:140,currency:'EUR',paidOn:'2026-01-03',method:'Transferência',reference:'comprovante-1'};
let storage;
function setup(rows=[entry()]) {
  process.env.NEXT_PUBLIC_DATA_SOURCE='local';client=null;
  storage=new Map([[`financeos:work-hours:${worker.id}`,JSON.stringify(rows)]]);
  global.window={localStorage:{getItem:(key) => storage.get(key)??null,setItem:(key,value) => storage.set(key,value)}};
}
async function assigned() {setup();await work.assignWorkManager(master,assignment);return (await work.loadWorkWorkspace(manager,'2026-01')).entries[0];}

test('manager scope uses explicit IDs, same group, and independent permissions',() => {
  assert.equal(work.canManageWorker(manager,person(worker),[],'view'),false);
  assert.equal(work.canManageWorker(manager,person(worker),[assignment],'view'),true);
  assert.equal(work.canManageWorker(manager,person(worker),[{...assignment,canAdjust:false}],'adjust'),false);
  assert.equal(work.canManageWorker(manager,person(worker),[{...assignment,canPay:false}],'pay'),false);
  assert.equal(work.canManageWorker(manager,{...person(worker),groupId:'group-b'},[assignment],'view'),false);
  assert.equal(work.canManageWorker(manager,person(manager),[assignment],'pay'),false);
  assert.equal(work.canManageWorker(worker,person(manager),[assignment],'adjust'),false);
});

test('only master assigns managers and a revoked link immediately removes read and write access',async() => {
  const current=await assigned();
  await assert.rejects(work.assignWorkManager(manager,assignment),/não autorizado/);
  await assert.rejects(work.assignWorkManager(master,{...assignment,workerId:'pedro-cabral-roscao'}),/do grupo/);
  await work.assignWorkManager(master,assignment,true);
  assert.equal((await work.loadWorkWorkspace(manager,'2026-01')).entries.length,0);
  await assert.rejects(work.adjustManagedWorkEntry(manager,current,adjustment),/permissão/);
  await assert.rejects(work.recordWorkHourPayment(manager,current,payment),/permissão/);
});

test('adjustments preserve owner, correct Belgian timestamps, and record before/after plus reason',async() => {
  const current=await assigned();
  await work.adjustManagedWorkEntry(manager,current,adjustment);
  const workspace=await work.loadWorkWorkspace(manager,'2026-01');
  const changed=workspace.entries[0];
  assert.equal(changed.ownerId,worker.id);assert.equal(changed.appUserId,worker.id);assert.equal(changed.groupId,worker.groupId);
  assert.equal(changed.clockInTime,'08:00');assert.equal(changed.clockInAt,'2026-01-02T07:00:00.000Z');
  const audit=workspace.audit.find((a) => a.action==='update');
  assert.equal(audit.actorId,manager.id);assert.equal(audit.beforeData.clockInTime,'09:00');assert.equal(audit.afterData.clockInTime,'08:00');assert.equal(audit.reason,adjustment.reason);
  assert.equal(work.loadOwnLocalWorkEntries(worker)[0].clockInTime,'08:00');
  await assert.rejects(work.adjustManagedWorkEntry(manager,current,adjustment),/mudaram/);
});

test('invalid times, excessive breaks, missing reasons and fractional cent rates are rejected',() => {
  for(const changed of [{clockIn:'25:00'},{clockOut:'08:00'},{interval:-1},{interval:540},{interval:1.5},{rate:NaN},{rate:-1},{rate:12.345},{reason:'x'}]) {
    assert.throws(() => work.validateWorkAdjustment({...adjustment,...changed}));
  }
});

test('external payment is atomic, idempotent and cannot pay or edit the same hours twice',async() => {
  const current=await assigned();
  await work.recordWorkHourPayment(manager,current,payment);
  await work.recordWorkHourPayment(manager,current,payment);
  const workspace=await work.loadWorkWorkspace(manager,'2026-01');
  assert.equal(workspace.payments.length,1);assert.equal(workspace.payments[0].amount,140);assert.equal(workspace.payments[0].workerId,worker.id);
  assert.equal(workspace.payments[0].entrySnapshot.clockInTime,'09:00');
  assert.equal((await work.loadOwnWorkPayments(worker)).length,1);
  await assert.rejects(work.recordWorkHourPayment(manager,current,{...payment,requestId:'second'}),/já foram pagas/);
  await assert.rejects(work.recordWorkHourPayment(manager,current,{...payment,reference:'different'}),/já utilizado/);
  await assert.rejects(work.adjustManagedWorkEntry(manager,current,adjustment),/já pagas/);
  assert.throws(() => work.saveOwnLocalWorkEntries(worker,[]),/já pagas/);
  assert.throws(() => work.saveOwnLocalWorkEntries(worker,[entry({clockInTime:'08:00'})]),/já pagas/);
});

test('storage failure cannot persist a payment or its audit partially',async() => {
  const current=await assigned();const before=storage.get('euroap:work-management:group-a');
  window.localStorage.setItem=() => {throw new Error('quota exceeded');};
  await assert.rejects(work.recordWorkHourPayment(manager,current,payment),/quota/);
  assert.equal(storage.get('euroap:work-management:group-a'),before);
  assert.equal((await work.loadOwnWorkPayments(worker)).length,0);
});

test('read-only managers cannot adjust or record payments; stale owner screens cannot overwrite changes',async() => {
  const current=await assigned();
  await work.assignWorkManager(master,{...assignment,canAdjust:false,canPay:false});
  await assert.rejects(work.adjustManagedWorkEntry(manager,current,adjustment),/permissão/);
  await assert.rejects(work.recordWorkHourPayment(manager,current,payment),/permissão/);
  await work.assignWorkManager(master,assignment);
  const before=work.loadOwnLocalWorkEntries(worker);
  await work.adjustManagedWorkEntry(manager,current,adjustment);
  assert.throws(() => work.saveOwnLocalWorkEntries(worker,[entry()],before),/alteradas/);
});

test('legacy import does not resurrect deleted entries or mix another group',async() => {
  setup([entry(),entry({id:'wrong-group',groupId:'group-b'})]);
  assert.equal(work.loadOwnLocalWorkEntries(worker).length,1);
  work.saveOwnLocalWorkEntries(worker,[],[entry()]);
  assert.equal(work.loadOwnLocalWorkEntries(worker).length,0);
  assert.equal((await work.loadWorkWorkspace(master,'2026-01')).entries.length,0);
});

test('payment requires the exact agreed total and a valid non-future date; open entries are not payable',async() => {
  const current=await assigned();
  for(const changes of [{amount:1},{currency:'GBP'},{paidOn:'2026-02-30'},{paidOn:'2099-01-01'},{reference:''}]) {
    await assert.rejects(work.recordWorkHourPayment(manager,current,{...payment,...changes}));
  }
  assert.equal(work.getWorkEntryAmount(entry({clockOutTime:undefined})),0);
  assert.equal(work.getWorkEntryAmount(entry({hourlyRate:undefined})),0);
  assert.equal(work.getWorkEntryAmount(entry({paymentType:'daily',dailyRate:85})),85);
  assert.equal(work.getWorkEntryAmount(entry({clockInTime:'09:00',clockOutTime:'09:03',intervalMinutes:0,hourlyRate:20.1})),1.01);
});

test('Belgian manual timestamps handle winter, summer and nonexistent DST times',() => {
  assert.equal(hours.getBelgiumTimestamp('2026-01-02','09:00'),'2026-01-02T08:00:00.000Z');
  assert.equal(hours.getBelgiumTimestamp('2026-07-02','09:00'),'2026-07-02T07:00:00.000Z');
  assert.throws(() => hours.getBelgiumTimestamp('2026-03-29','02:30'),/não existe/);
  assert.throws(() => hours.getBelgiumTimestamp('2026-02-30','09:00'),/inválido/);
});

test('cloud adjustment and payment use guarded RPCs with version and idempotency keys',async() => {
  setup();process.env.NEXT_PUBLIC_DATA_SOURCE='supabase';const calls=[];
  client={rpc:async(name,args) => {calls.push({name,args});return {error:null};}};
  const current={...entry(),ownerId:worker.id};
  await work.adjustManagedWorkEntry(manager,current,adjustment);
  await work.recordWorkHourPayment(manager,current,payment);
  assert.deepEqual(calls.map((c) => c.name),['adjust_managed_work_entry','record_work_hour_payment']);
  assert.equal(calls[0].args.p_expected_updated_at,current.updatedAt);assert.equal(calls[1].args.p_request_id,payment.requestId);assert.equal(calls[1].args.p_expected_amount,140);
  assert.equal('p_actor' in calls[1].args,false);
  process.env.NEXT_PUBLIC_DATA_SOURCE='local';
});

test('database migration contains server-side scope, immutable payments and restricted mutation paths',() => {
  const sql=fs.readFileSync(path.join(__dirname,'../supabase/work_management.sql'),'utf8');
  assert.match(sql,/actor\.id = auth\.uid\(\) and actor\.group_id = p_group/);
  assert.match(sql,/a\.manager_id = actor\.id and a\.worker_id = worker\.id and a\.group_id = p_group/);
  assert.match(sql,/as restrictive for select to authenticated/);
  assert.match(sql,/work_entry_id text not null unique references public\.time_entries/);
  assert.match(sql,/request_id uuid not null unique/);
  assert.match(sql,/entry\.updated_at is distinct from p_expected_updated_at/);
  assert.match(sql,/select \* into entry from public\.time_entries where id=p_id for update/);
  assert.match(sql,/pg_advisory_xact_lock/);
  assert.match(sql,/revoke all on public\.work_manager_assignments, public\.work_hour_payments, public\.work_hour_audit from public, anon, authenticated/);
  assert.match(sql,/Horas já pagas não podem ser alteradas ou excluídas/);
  assert.match(sql,/Authorization fields in profiles are still client-writable/);
});

test('missing team management setup is distinguished from access failures and cannot block the personal clock',async()=>{
  setup();process.env.NEXT_PUBLIC_DATA_SOURCE='supabase';
  try {
    client={rpc:async()=>({data:null,error:{code:'PGRST202'}})};
    await assert.rejects(work.loadWorkWorkspace(manager,'2026-01'),error=>error instanceof work.WorkManagementSetupError);
    client={rpc:async()=>({data:null,error:{code:'42501'}})};
    await assert.rejects(work.loadWorkWorkspace(manager,'2026-01'),error=>!(error instanceof work.WorkManagementSetupError));
  }finally{process.env.NEXT_PUBLIC_DATA_SOURCE='local';}
});

test('three display roles preserve stored identities and administration rejects non-ADM before a request',async()=>{
  setup(); process.env.NEXT_PUBLIC_DATA_SOURCE='supabase'; let requests=0;
  client={rpc:async()=>{requests++;return {data:[],error:null};}};
  try {
    assert.deepEqual(roles.roleLabels,{member:'User',master:'ADM',manager:'Gestor'});
    await assert.rejects(administration.loadUserAdministration(manager),/exclusivo/);
    await assert.rejects(administration.changeUserRole(worker,worker.id,'master','A valid reason'),/exclusivo/);
    assert.equal(requests,0);
    await assert.rejects(administration.changeUserRole(master,master.id,'member','A valid reason'),/outra conta/);
    await assert.rejects(administration.changeUserRole(master,worker.id,'owner','A valid reason'),/cargo válido/);
    await assert.rejects(administration.changeUserRole(master,worker.id,'manager','x'),/motivo/);
    assert.equal(requests,0);
  }finally{process.env.NEXT_PUBLIC_DATA_SOURCE='local';}
});

test('user role mutation sends a reason and target UUID but never a caller-provided actor',async()=>{
  setup(); process.env.NEXT_PUBLIC_DATA_SOURCE='supabase'; const calls=[];
  client={rpc:async(name,args)=>{calls.push({name,args});return {data:null,error:null};}};
  try {
    await administration.changeUserRole(master,worker.id,'manager','  Team responsibility  ');
    assert.deepEqual(calls,[{name:'admin_set_user_role',args:{p_user:worker.id,p_role:'manager',p_reason:'Team responsibility'}}]);
    assert.equal(work.canManageWorker(master,{...person(worker),groupId:'group-b'},[],'view'),true);
    assert.equal(work.canManageWorker(manager,{...person(worker),groupId:'group-b'},[assignment],'view'),false);
  }finally{process.env.NEXT_PUBLIC_DATA_SOURCE='local';}
});

test('administration setup errors do not hide permission denial as a setup warning',async()=>{
  setup(); process.env.NEXT_PUBLIC_DATA_SOURCE='supabase';
  try {
    client={rpc:async()=>({data:null,error:{code:'PGRST202'}})};
    await assert.rejects(administration.loadUserAdministration(master),error=>error instanceof administration.UserAdministrationSetupError);
    client={rpc:async()=>({data:null,error:{code:'42501'}})};
    await assert.rejects(administration.loadUserAdministration(master),error=>!(error instanceof administration.UserAdministrationSetupError));
  }finally{process.env.NEXT_PUBLIC_DATA_SOURCE='local';}
});
