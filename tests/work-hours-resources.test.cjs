const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const moduleUnderTest={exports:{}};
const source=fs.readFileSync(path.join(__dirname,'../src/lib/work-hours-resources.ts'),'utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
new Function('module','exports',code)(moduleUnderTest,moduleUnderTest.exports);
const {loadWorkHoursResources}=moduleUnderTest.exports;
const entries=[{id:'original-work',appUserId:'worker-a',groupId:'group-a',workDate:'2026-12-01',clockInTime:'09:00',clockOutTime:'17:00',intervalMinutes:60,notes:'Registro original'}];

test('the exact employer column failure from production cannot hide successfully loaded hours',async()=>{
  const visible={};const failures=[];
  await loadWorkHoursResources({entries:async()=>entries,employers:async()=>{throw new Error('column employers.user_id does not exist');},payments:async()=>[]},{entries:rows=>{visible.entries=rows;},employers:rows=>{visible.employers=rows;},payments:rows=>{visible.payments=rows;},error:(resource)=>failures.push(resource)});
  assert.deepEqual(visible.entries,entries);assert.equal(visible.entries[0].id,'original-work');assert.deepEqual(failures,['employers']);
});

test('time records are delivered before an optional payment module finishes responding',async()=>{
  let releasePayments,deliverEntries;const entriesReady=new Promise(resolve=>{deliverEntries=resolve;});const delayedPayments=new Promise(resolve=>{releasePayments=resolve;});
  let visible;let completed=false;
  const pending=loadWorkHoursResources({entries:async()=>entries,employers:async()=>[],payments:()=>delayedPayments},{entries:rows=>{visible=rows;deliverEntries();},employers:()=>{},payments:()=>{},error:()=>{}}).then(()=>{completed=true;});
  await entriesReady;assert.equal(visible,entries);assert.equal(completed,false);
  releasePayments([]);await pending;
});

test('a failed hours read is reported as failure rather than a successful empty calendar',async()=>{
  let deliveries=0;const failures=[];
  await loadWorkHoursResources({entries:async()=>{throw new Error('connection failed');},employers:async()=>[],payments:async()=>[]},{entries:()=>{deliveries++;},employers:()=>{},payments:()=>{},error:resource=>failures.push(resource)});
  assert.equal(deliveries,0);assert.deepEqual(failures,['entries']);
});

test('optional failures preserve ownership, dates, times and notes without resetting the source',async()=>{
  const before=JSON.stringify(entries);let visible;
  await loadWorkHoursResources({entries:async()=>entries,employers:async()=>[],payments:()=>{throw new Error('optional module unavailable');}},{entries:rows=>{visible=rows;},employers:()=>{},payments:()=>{},error:()=>{}});
  assert.equal(JSON.stringify(entries),before);assert.equal(JSON.stringify(visible),before);
});
