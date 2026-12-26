const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const cache=new Map();
function load(file) {
  if(cache.has(file))return cache.get(file);
  const module={exports:{}};
  const code=ts.transpileModule(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  new Function('require','module','exports',code)((name)=>name.startsWith('@/')?load(`src/${name.slice(2)}.ts`):require(name),module,module.exports);
  cache.set(file,module.exports);return module.exports;
}
const users=load('src/lib/users.ts');
const confirmation=load('src/lib/finance-confirmations.ts');
const finance=load('src/lib/finance.ts');
const {createLocalStorageRepository}=load('src/lib/data/local-storage-repository.ts');
const {createSupabaseRepository}=load('src/lib/data/supabase-repository.ts');
const {createMockSnapshot}=load('src/lib/mock-data.ts');
const alice=users.findAppUserById('eduarda-bonalume'),master=users.findAppUserById('master-user');
const draft=(extra={})=>({walletUserId:alice.id,walletUserName:alice.name,type:'income',description:'Pagamento confirmado manualmente',amount:500,currency:'EUR',category:'Salário',date:'2026-12-01',...extra});
let storage;
function setup() {
  process.env.NEXT_PUBLIC_DATA_SOURCE='local';process.env.NEXT_PUBLIC_AUTH_PROVIDER='local';
  storage=new Map();global.window={localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)}};
  const snapshot=createMockSnapshot(alice);snapshot.transactions=[];snapshot.auditEntries=[];
  storage.set(`financeos:snapshot:${alice.groupId}`,JSON.stringify(snapshot));
  return createLocalStorageRepository(alice);
}
const balance=async(repo)=>finance.getBalanceByCurrency(confirmation.getConfirmedTransactions((await repo.load()).transactions)).EUR;

test('new income and spending stay out of dashboard totals until the wallet owner confirms',async()=>{
  const repo=setup();const income=(await repo.addTransaction(draft())).transaction;
  const expense=(await repo.addTransaction(draft({type:'expense',amount:20,category:'Alimentação'}))).transaction;
  assert.equal(await balance(repo),0);assert.equal(confirmation.getPendingTransactions((await repo.load()).transactions,alice.id,alice.groupId).length,2);
  await repo.decideTransaction(income.id,1,'confirmed');assert.equal(await balance(repo),500);
  await repo.decideTransaction(expense.id,1,'confirmed');assert.equal(await balance(repo),480);
});

test('master and another group cannot approve someone else’s wallet',async()=>{
  const repo=setup();const item=(await repo.addTransaction(draft())).transaction;
  await assert.rejects(createLocalStorageRepository(master).decideTransaction(item.id,1,'confirmed'),/dono da carteira/);
  await assert.rejects(createLocalStorageRepository(users.findAppUserById('pedro-cabral-roscao')).decideTransaction(item.id,1,'confirmed'),/dono da carteira/);
  assert.equal(await balance(repo),0);
});

test('editing a confirmed item revokes that approval and stale screens cannot confirm the new value',async()=>{
  const repo=setup();const item=(await repo.addTransaction(draft())).transaction;
  await repo.decideTransaction(item.id,1,'confirmed');assert.equal(await balance(repo),500);
  const updated=(await repo.updateTransaction(item.id,draft({amount:700}))).transaction;
  assert.equal(updated.confirmationRevision,2);assert.equal(await balance(repo),0);
  await assert.rejects(repo.decideTransaction(item.id,1,'confirmed'),/mudou/);
  await repo.decideTransaction(item.id,2,'confirmed');assert.equal(await balance(repo),700);
  assert.equal((await repo.load()).confirmationHistory.length,2);
});

test('retries are idempotent and conflicting decisions require explicit reopening',async()=>{
  const repo=setup();const item=(await repo.addTransaction(draft())).transaction;
  await Promise.all([repo.decideTransaction(item.id,1,'confirmed'),repo.decideTransaction(item.id,1,'confirmed')]);
  assert.equal((await repo.load()).confirmationHistory.length,1);
  await assert.rejects(repo.decideTransaction(item.id,1,'rejected'),/já foi revisado/);
  const reopened=await repo.reopenTransaction(item.id,1);assert.equal(reopened.confirmationRevision,2);assert.equal(await balance(repo),0);
  await repo.decideTransaction(item.id,2,'rejected');assert.equal(await balance(repo),0);assert.equal((await repo.load()).confirmationHistory.length,2);
});

test('legacy records are preserved and remain pending without an invented approval',async()=>{
  const repo=setup();const snapshot=createMockSnapshot(alice);storage.set(`financeos:snapshot:${alice.groupId}`,JSON.stringify(snapshot));
  const loaded=await repo.load();assert.equal(loaded.transactions.length,snapshot.transactions.length);assert.equal(await balance(repo),0);
  assert.ok(loaded.transactions.every(item=>confirmation.getConfirmationStatus(item)==='pending'));
});

test('a failed persistence cannot confirm a transaction or append its history',async()=>{
  const repo=setup();const item=(await repo.addTransaction(draft())).transaction;
  const before=storage.get(`financeos:snapshot:${alice.groupId}`);
  window.localStorage.setItem=()=>{throw new Error('quota');};
  await assert.rejects(repo.decideTransaction(item.id,1,'confirmed'),/quota/);
  assert.equal(storage.get(`financeos:snapshot:${alice.groupId}`),before);assert.equal(await balance(repo),0);
});

test('partial receipts are split by recipient and allocation, never duplicated by payment total',async()=>{
  const repo=setup();
  storage.set(`financeos:ledger:${alice.groupId}`,JSON.stringify({payments:[{id:'p1',groupId:alice.groupId,amount:100,currency:'EUR',receivedAt:'2026-12-01'}],paymentItems:[{paymentId:'p1',receivableId:'r1',appliedAmount:40},{paymentId:'p1',receivableId:'r2',appliedAmount:60}],receivables:[{id:'r1',appUserId:alice.id,groupId:alice.groupId,currency:'EUR',workOrService:'Parte A'},{id:'r2',appUserId:master.id,groupId:alice.groupId,currency:'EUR',workOrService:'Parte B'}]}));
  const first=await repo.load();assert.equal(first.transactions.length,2);assert.equal(first.transactions.reduce((sum,row)=>sum+row.amount,0),100);assert.equal(await balance(repo),0);
  const own=confirmation.getPendingTransactions(first.transactions,alice.id,alice.groupId);assert.equal(own.length,1);assert.equal(own[0].amount,40);
  await repo.decideTransaction(own[0].id,1,'confirmed');assert.equal(await balance(repo),40);
  assert.equal((await repo.load()).transactions.length,2);
  await assert.rejects(repo.updateTransaction(own[0].id,draft()),/não pode ser editado/);
  await assert.rejects(repo.deleteTransaction(own[0].id),/sem excluir/);
});

test('work payments create a pending receipt for the worker and keep the original ledger unchanged',async()=>{
  const repo=setup();const ledger={payments:[{id:'wp-1',workerId:alice.id,groupId:alice.groupId,amount:140,currency:'EUR',paidOn:'2026-12-01',method:'Transferência',entrySnapshot:{workDate:'2026-11-30'}}]};
  const raw=JSON.stringify(ledger);storage.set(`euroap:work-management:${alice.groupId}`,raw);
  const first=await repo.load();assert.equal(first.transactions.length,1);assert.equal(first.transactions[0].originKind,'work_payment');assert.equal(await balance(repo),0);
  await repo.decideTransaction(first.transactions[0].id,1,'confirmed');assert.equal(await balance(repo),140);assert.equal(storage.get(`euroap:work-management:${alice.groupId}`),raw);
  assert.equal((await repo.load()).transactions.length,1);
});

test('recurring expenses also need confirmation',async()=>{
  const repo=setup();await repo.addRecurringExpense({walletUserId:alice.id,description:'Internet',amount:50,currency:'EUR',category:'Casa',paymentMethod:'Transferência',dueDay:5,startDate:'2026-01-01',status:'active',autoGenerate:true});
  const rows=await repo.ensureRecurringExpensesForMonth('2026-12');assert.equal(rows.length,1);assert.equal(await balance(repo),0);
  await repo.decideTransaction(rows[0].id,1,'confirmed');assert.equal(await balance(repo),-50);
});

test('malformed local data is not replaced with demo records',async()=>{
  const repo=setup();const key=`financeos:snapshot:${alice.groupId}`;storage.set(key,'{broken');
  await assert.rejects(repo.load(),/preservados/);assert.equal(storage.get(key),'{broken');
});

test('cloud decisions call the guarded RPC without accepting a caller-supplied owner or role',async()=>{
  const calls=[];const row={id:'11111111-1111-4111-8111-111111111111',user_id:'auth-a',group_id:alice.groupId,wallet_user_id:alice.id,wallet_user_name:alice.name,type:'income',description:'Recebimento',amount:40,currency:'EUR',category:'Cliente',date:'2026-12-01',created_by_user_id:alice.id,created_by_name:alice.name,updated_by_user_id:alice.id,updated_by_name:alice.name,created_at:'2026-12-01',updated_at:'2026-12-01',confirmation_revision:2,confirmation_status:'confirmed'};
  const repo=createSupabaseRepository({rpc:async(name,args)=>{calls.push({name,args});return{data:row,error:null};}},alice);
  const result=await repo.decideTransaction(row.id,2,'confirmed');assert.equal(result.confirmationStatus,'confirmed');
  assert.deepEqual(calls[0],{name:'decide_finance_transaction',args:{p_id:row.id,p_revision:2,p_decision:'confirmed'}});
});

test('only the current cloud revision is counted; a legacy approval field cannot bypass the decision table',async()=>{
  const row={id:'11111111-1111-4111-8111-111111111111',user_id:'auth-a',group_id:alice.groupId,wallet_user_id:alice.id,wallet_user_name:alice.name,type:'income',description:'Recebimento',amount:40,currency:'EUR',category:'Cliente',date:'2026-12-01',created_by_user_id:alice.id,created_by_name:alice.name,updated_by_user_id:alice.id,updated_by_name:alice.name,created_at:'2026-12-01',updated_at:'2026-12-01',confirmation_revision:2,confirmation_status:'confirmed'};
  const profile={id:'auth-a',app_user_id:alice.id,email:alice.email,name:alice.name,role:alice.role,group_id:alice.groupId,group_name:alice.groupName,default_currency:'EUR',theme:'dark',created_at:'2026-01-01'};
  const decisions=[{transaction_id:row.id,confirmation_revision:1,decision:'confirmed',decided_at:'2026-12-01',actor_app_user_id:alice.id}];
  const client={auth:{getUser:async()=>({data:{user:{id:'auth-a'}},error:null})},from(table){
    if(table==='profiles')return{select:()=>({eq:()=>({maybeSingle:async()=>({data:profile,error:null})})})};
    const builder={select(){return this;},eq(){return this;},in(){return this;},order(){return this;},range:async(start,end)=>({data:(table==='transactions'?[row]:decisions).slice(start,end+1),error:null})};return builder;
  }};
  const repo=createSupabaseRepository(client,alice);
  assert.equal(confirmation.getConfirmedTransactions(await repo.listTransactions()).length,0);
  decisions.push({...decisions[0],confirmation_revision:2});
  assert.equal(confirmation.getConfirmedTransactions(await repo.listTransactions()).length,1);
});

test('invalid amounts and malformed receipt allocations cannot contaminate dashboard totals',async()=>{
  const repo=setup();const bad=(await repo.addTransaction(draft({amount:NaN}))).transaction;
  await assert.rejects(repo.decideTransaction(bad.id,1,'confirmed'),/valor/);
  assert.equal(await balance(repo),0);
  const snapshot=createMockSnapshot(alice);snapshot.transactions=[];
  const raw={payments:[{id:'p1',amount:100,groupId:alice.groupId,currency:'EUR',receivedAt:'2026-12-01'}],paymentItems:[{paymentId:'p1',receivableId:'r1',appliedAmount:100}],receivables:[{id:'r1',groupId:alice.groupId,appUserId:alice.id,currency:'USD',workOrService:'Test'}]};
  assert.equal(confirmation.importLocalReceiptTransactions(snapshot,[alice],key=>key.startsWith('financeos:ledger:')?JSON.stringify(raw):null).length,0);
});

test('the cloud demo reset cannot erase transactions or create artificial confirmation requests',async()=>{
  const repo=createSupabaseRepository({from(){throw new Error('must not touch database');}},alice);
  await assert.rejects(repo.resetDemoData(),/somente no modo local/);
});

test('the SQL records a revision-specific owner decision, does not update balances by default, and keeps notifications private',()=>{
  const sql=fs.readFileSync(path.join(__dirname,'../supabase/finance_confirmations.sql'),'utf8');
  assert.match(sql,/item.wallet_user_id is distinct from actor.app_user_id/);
  assert.match(sql,/p_revision is distinct from item.confirmation_revision/);
  assert.match(sql,/new.confirmation_revision:=old.confirmation_revision\+1/);
  assert.match(sql,/primary key\(transaction_id,confirmation_revision\)/);
  assert.match(sql,/revoke all on public.finance_confirmations from public,anon,authenticated/);
  assert.match(sql,/select \* into item from public.transactions where id=p_id for update/);
  assert.match(sql,/after insert on public.payment_items/);
  assert.match(sql,/after insert on public.work_hour_payments/);
  assert.doesNotMatch(sql,/update public.transactions set .*confirmed/);
  assert.match(sql,/revoke all on function public.queue_finance_receipt.*from public,anon,authenticated/);
});
