const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const cache = new Map();
let client;
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => {
    if (name.endsWith('supabase/client')) return { getSupabaseBrowserClient: () => client };
    if (name === '@/lib/employers') return load('src/lib/employers.ts');
    if (name === '@/lib/finance-confirmations') return load('src/lib/finance-confirmations.ts');
    return require(name);
  };
  new Function('require', 'module', 'exports', code)(localRequire, module, module.exports);
  cache.set(file, module.exports);
  return module.exports;
}
const finance = load('src/lib/employers.ts');
const data = load('src/lib/employer-data.ts');
const refunds = load('src/lib/refunds.ts');
const profile = { id: 'auth-a', appUserId: 'user-a', groupId: 'group-a', name: 'Pessoa A', defaultCurrency: 'EUR' };
const title = (id, extra = {}) => ({ id, appUserId: 'user-a', groupId: 'group-a', employerId: 'employer-a', payerName: 'Patrão', workOrService: id, amount: 80, currency: 'EUR', dueDate: '2026-08-01', status: 'open', createdAt: '2026-07-01T00:00:00Z', updatedAt: '2026-07-01T00:00:00Z', ...extra });
let storage;
function setup(items = []) {
  storage = new Map([[data.getReceivablesStorageKey(profile.appUserId), JSON.stringify(items)]]);
  global.window = { localStorage: { get length() { return storage.size; }, key: (index) => [...storage.keys()][index] ?? null, getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) } };
  client = undefined;
}

test('legacy received titles have zero balance even when received_amount was never populated', () => {
  assert.equal(finance.getReceivableBalance(title('a', { status: 'received', receivedAmount: 0 })), 0);
  assert.equal(finance.getReceivedAmount(title('a', { status: 'received' })), 80);
  assert.equal(finance.getReceivableBalance(title('a', { amount: 0.3, receivedAmount: 0.1 })), 0.2);
});

test('receipt history counts allocations once and keeps partial receipts in their actual months', () => {
  const item = title('a', { receivedAmount: 50, receivedAt: '2026-09-01' });
  const payments = [{ id: 'p1', amount: 30, receivedAt: '2026-08-01' }, { id: 'p2', amount: 20, receivedAt: '2026-09-01' }];
  const allocations = [{ paymentId: 'p1', receivableId: 'a', appliedAmount: 30 }, { paymentId: 'p2', receivableId: 'a', appliedAmount: 20 }];
  const events = finance.getReceiptEvents([item], payments, allocations);
  assert.equal(events.reduce((sum, row) => sum + row.amount, 0), 50);
  assert.deepEqual(events.map((row) => [row.amount, row.date]), [[30, '2026-08-01'], [20, '2026-09-01']]);
  assert.equal(finance.getReceiptEvents([title('legacy', { status: 'received' })], [], [])[0].date, '');
});

test('a partial settlement pays oldest titles first and commits the ledger together', async () => {
  const oldest = title('a'); const newer = title('b', { dueDate: '2026-08-02' });
  setup([oldest, newer]);
  await data.settleReceivables(profile, false, [newer, oldest], 100, '2026-10-26', 'Transferência');
  const items = await data.loadReceivables(profile, false);
  assert.equal(items.find((row) => row.id === 'a').status, 'received');
  assert.equal(items.find((row) => row.id === 'b').receivedAmount, 20);
  assert.equal(finance.getReceivableBalance(items.find((row) => row.id === 'b')), 60);
  const ledger = await data.loadPayments(profile, false);
  assert.equal(ledger.payments[0].amount, 100);
  assert.equal(ledger.payments[0].currency, 'EUR');
  assert.equal(ledger.paymentItems.reduce((sum, row) => sum + row.appliedAmount, 0), 100);
  await assert.rejects(data.settleReceivables(profile, false, [oldest], 80, '2026-10-26', ''), /saldo mudou/);
  assert.equal((await data.loadPayments(profile, false)).payments.length, 1);
});

test('mixed currencies, employers, duplicate IDs and overpayments cannot create a payment', async () => {
  setup([title('a')]);
  for (const targets of [[title('a'), title('b', { currency: 'BRL' })], [title('a'), title('b', { employerId: 'other' })], [title('a'), title('a')]]) {
    await assert.rejects(data.settleReceivables(profile, false, targets, 10, '2026-10-26', ''));
  }
  await assert.rejects(data.settleReceivables(profile, false, [title('a')], 81, '2026-10-26', ''));
  await assert.rejects(data.settleReceivables(profile, false, [title('a')], 0.001, '2026-10-26', ''));
  assert.equal((await data.loadPayments(profile, false)).payments.length, 0);
});

test('storage failure leaves both payment history and title balances unchanged', async () => {
  setup([title('a')]);
  window.localStorage.setItem = () => { throw new Error('quota'); };
  await assert.rejects(data.settleReceivables(profile, false, [title('a')], 50, '2026-10-26', ''), /quota/);
  assert.equal(finance.getReceivableBalance((await data.loadReceivables(profile, false))[0]), 80);
  assert.equal((await data.loadPayments(profile, false)).payments.length, 0);
});

test('cloud settlement uses one RPC with the title currency, not the profile currency', async () => {
  setup(); let called;
  client = { rpc: async (name, args) => { called = { name, args }; return { error: null }; } };
  await data.settleReceivables(profile, true, [title('a', { currency: 'BRL' })], 20, '2026-10-26', '');
  assert.equal(called.name, 'record_receivable_payment');
  assert.equal(called.args.p_payment.currency, 'BRL');
  assert.equal(called.args.p_items[0].expected_received_amount, 0);
  client.rpc = async () => ({ error: { message: 'Saldo mudou' } });
  await assert.rejects(data.settleReceivables(profile, true, [title('a')], 20, '2026-10-26', ''), /Saldo mudou/);
});

test('editing a group title preserves its original owner', () => {
  const item = data.toReceivable({ id: 'a', auth_user_id: 'other-owner', amount: 80, status: 'open', received_amount: 0 });
  assert.equal(data.toReceivableRow(item, profile.id).auth_user_id, 'other-owner');
});

test('legacy refunds retain their records and gain a history without inventing an amount', () => {
  setup();
  const key = refunds.getRefundStorageKey(profile.groupId);
  storage.set(key, JSON.stringify([{ id: 'old', status: 'pending', createdByName: 'Pessoa A', updatedAt: '2026-01-01', photos: [] }]));
  const items = refunds.readLocalRefunds(profile);
  assert.equal(items[0].amount, undefined);
  assert.equal(items[0].history.length, 1);
  const original = storage.get(key);
  assert.equal(JSON.parse(original)[0].currency, undefined);
  storage.set(key, 'invalid json');
  assert.throws(() => refunds.readLocalRefunds(profile), /preservados/);
  assert.equal(storage.get(key), 'invalid json');
});

test('a locally created employer is available in the group receivables form', async () => {
  setup();
  await data.persistEmployer(profile, false, { id: 'employer-a', name: 'Patrão', groupId: profile.groupId });
  assert.equal((await data.loadEmployers(profile, false, 'group'))[0].id, 'employer-a');
});

test('local migration preserves another group member and does not resurrect a deleted title', async () => {
  setup([title('a')]);
  await data.persistReceivable(profile, false, title('b'));
  const other = { ...profile, id: 'auth-b', appUserId: 'user-b' };
  storage.set(data.getReceivablesStorageKey(other.appUserId), JSON.stringify([title('c', { appUserId: 'user-b' })]));
  await data.persistReceivable(other, false, title('d', { appUserId: 'user-b' }));
  assert.deepEqual((await data.loadReceivables(other, false)).map((item) => item.id).sort(), ['a', 'b', 'c', 'd']);
  await data.deleteReceivable(profile, false, title('a'));
  assert.deepEqual((await data.loadReceivables(profile, false)).map((item) => item.id).sort(), ['b', 'c', 'd']);
});

test('a stale delete cannot remove a title that has since received a payment', async () => {
  setup([title('a')]);
  await data.settleReceivables(profile, false, [title('a')], 10, '2026-10-26', '');
  await assert.rejects(data.deleteReceivable(profile, false, title('a')), /preservados/);
  assert.equal((await data.loadReceivables(profile, false)).length, 1);
});

test('refund photos are uploaded privately and base64 is absent from database metadata', async () => {
  setup(); let row; let uploaded;
  client = {
    storage: { from: (bucket) => {
      assert.equal(bucket, 'refund-photos');
      return { upload: async (name, blob, options) => { uploaded = name; assert.equal(options.upsert, false); assert.equal(blob.type, 'image/png'); return { error: null }; } };
    } },
    from: () => ({ insert: async (value) => { row = value; return { error: null }; } })
  };
  const item = { id: 'refund-a', groupId: profile.groupId, createdByUserId: profile.appUserId, createdByName: profile.name, ownerName: 'Responsável', description: 'Material', amount: 25, currency: 'EUR', status: 'pending', history: [], createdAt: '2026-10-26', updatedAt: '2026-10-26', photos: [{ id: 'photo-a', name: 'comprovante.png', type: 'image/png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=', size: 8, createdAt: '2026-10-26' }] };
  await refunds.saveRefund(profile, true, item);
  assert.ok(uploaded.startsWith('group-a/refund-a/'));
  assert.equal(row.photos[0].storagePath, uploaded);
  assert.equal(row.photos[0].dataUrl, undefined);
});

test('repeating a local refund import preserves the newer remote status', async () => {
  setup(); let inserts = 0;
  storage.set(refunds.getRefundStorageKey(profile.groupId), JSON.stringify([{ id: 'old', status: 'pending', createdByName: profile.name, updatedAt: '2026-01-01', photos: [] }]));
  const rows = [{ id: 'old', group_id: profile.groupId, status: 'resolved', currency: 'EUR', amount: 25, received_at: '2026-10-26', photos: [], history: [], updated_at: '2026-10-26' }];
  client = { from: () => ({ select: () => ({ eq: () => ({ order: async () => ({ data: rows, error: null }) }) }), insert: async () => { inserts++; return { error: null }; } }) };
  const result = await refunds.importLocalRefunds(profile);
  assert.equal(inserts, 0);
  assert.equal(result[0].status, 'resolved');
  assert.ok(storage.has(refunds.getRefundStorageKey(profile.groupId)));
});

test('marking a refund received cannot silently replace its expected value', async () => {
  setup();
  const previous = { id: 'refund-a', groupId: profile.groupId, amount: 25, currency: 'EUR', status: 'sent', photos: [], history: [], updatedAt: '2026-10-26' };
  await assert.rejects(refunds.saveRefund(profile, false, { ...previous, status: 'resolved', amount: 10 }, previous), /corresponder/);
  await assert.rejects(refunds.saveRefund(profile, false, { ...previous, status: 'resolved', currency: 'BRL' }, previous), /corresponder/);
});

const { loadSupabaseAuthUser } = load('src/lib/supabase/profile.ts');

function profileLookup(result) {
  return {
    from(table) {
      assert.equal(table, 'profiles');
      return { select: () => ({
        eq(column, id) {
          assert.equal(column, 'id');
          assert.equal(id, 'auth-a');
          return { maybeSingle: async () => result };
        }
      }) };
    }
  };
}

test('Supabase identity uses the persisted profile, even with elevated user metadata', async () => {
  const lookup = profileLookup({ data: {
    app_user_id: 'user-a', name: 'Pessoa A', group_id: 'group-a', group_name: 'Grupo A', role: 'member'
  } });
  const sessionUser = {
    id: 'auth-a', email: 'person@example.test',
    user_metadata: { app_user_id: 'other', group_id: 'group-b', role: 'master' }
  };
  assert.deepEqual(await loadSupabaseAuthUser(lookup, sessionUser), {
    id: 'user-a', email: 'person@example.test', name: 'Pessoa A',
    groupId: 'group-a', groupName: 'Grupo A', role: 'member'
  });
});

test('Supabase identity requires a provisioned profile and propagates lookup failures', async () => {
  const sessionUser = { id: 'auth-a', email: 'person@example.test' };
  assert.equal(await loadSupabaseAuthUser(profileLookup({ data: null }), sessionUser), null);
  assert.equal(await loadSupabaseAuthUser(profileLookup({
    data: { app_user_id: 'user-a', group_id: 'group-a', role: 'unexpected' }
  }), sessionUser), null);
  await assert.rejects(
    loadSupabaseAuthUser(profileLookup({ error: new Error('lookup failed') }), sessionUser),
    /lookup failed/
  );
});

test('manager identity is accepted only from the persisted provisioned profile', async () => {
  const result = await loadSupabaseAuthUser(profileLookup({data:{app_user_id:'manager-a',name:'Gerente',group_id:'group-a',group_name:'Grupo A',role:'manager'}}),{id:'auth-a',email:'manager@example.test'});
  assert.equal(result.role,'manager');
  assert.equal(result.id,'manager-a');
});

test('shared employer reads and writes match the deployed group schema without a fabricated user_id column', async () => {
  setup();const filters=[];let saved;
  const query={select(){return this;},eq(key,value){filters.push([key,value]);return this;},order:async()=>({data:[{id:'employer-a',group_id:profile.groupId,name:'Patrão',default_daily_rate:80}],error:null}),delete(){return this;},upsert:async(row)=>{saved=row;return{error:null};},then(resolve,reject){return Promise.resolve({error:null}).then(resolve,reject);}};
  client={from:(table)=>{assert.equal(table,'employers');return query;},auth:{getUser:async()=>({data:{user:{id:profile.id}},error:null})}};
  assert.equal((await data.loadEmployers(profile,true))[0].id,'employer-a');
  await data.persistEmployer(profile,true,{id:'employer-a',groupId:profile.groupId,name:'Patrão',normalizedName:'patrão',defaultDailyRate:80,paymentType:'daily',active:true});
  await data.deleteEmployer(profile,true,'employer-a');
  assert.ok(filters.some(([key,value])=>key==='group_id'&&value===profile.groupId));
  assert.equal(filters.some(([key])=>key==='user_id'),false);assert.equal('user_id' in saved,false);
});

test('an explicitly requested private employer scope never widens to group data after an error', async () => {
  setup();let requests=0;const filters=[];
  client={from:()=>{requests++;return{select(){return this;},eq(key,value){filters.push([key,value]);return this;},order:async()=>({data:null,error:{code:'42703',message:'column employers.user_id does not exist'}})}}};
  await assert.rejects(data.loadEmployers(profile,true,'user'),/user_id/);
  assert.equal(requests,1);assert.ok(filters.some(([key,value])=>key==='user_id'&&value===profile.id));
});

test('employer payment history shows only allocations for the selected owner without changing ledger amounts', () => {
  const ledger={payments:[{id:'p1',amount:100}],paymentItems:[{paymentId:'p1',receivableId:'mine',appliedAmount:25},{paymentId:'p1',receivableId:'other',appliedAmount:75}]};
  const scoped=data.paymentsForReceivables(ledger,[{id:'mine'}]);
  assert.equal(scoped.payments[0].amount,25);assert.equal(scoped.paymentItems.length,1);assert.equal(ledger.payments[0].amount,100);
});
