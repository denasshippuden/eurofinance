const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');

test('PostgreSQL: roles, explicit assignments, revocation, audit and preservation of hours', async () => {
  const db = new PGlite({ extensions: { pgcrypto } });
  const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const admin=id(1), manager=id(2), worker=id(3), unassigned=id(4), outsider=id(5);
  async function as(user, sql, params=[]) {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
    await db.exec('set role authenticated');
    return db.query(sql, params);
  }
  try {
    await db.exec(`create role anon; create role authenticated; create role supabase_admin;
      create schema auth;
      -- Minimal Supabase Storage schema; storage HTTP uploads are tested separately.
      create schema storage;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
      create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $$;
      alter table storage.objects enable row level security;
      create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}',raw_app_meta_data jsonb default '{}');
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      grant usage on schema public,auth to anon,authenticated;`);
    for (const file of ['schema.sql','time_entries.sql']) await db.exec(fs.readFileSync(path.join(__dirname,'../supabase',file),'utf8'));
    await db.exec('grant all on all tables in schema public to authenticated;');
    const installation=fs.readFileSync(path.join(__dirname,'../supabase/activate_administration.sql'),'utf8');
    await db.exec(installation);
    assert.equal((await db.query("select public,file_size_limit from storage.buckets where id='refund-photos'")).rows[0].public,false);
    assert.equal((await db.query("select to_regprocedure('public.record_receivable_payment(jsonb,jsonb)') is not null as installed")).rows[0].installed,true);
    for (const [n,role,group] of [[1,'master','group-a'],[2,'manager','group-a'],[3,'member','group-a'],[4,'member','group-a'],[5,'member','group-b']]) {
      await db.query('insert into auth.users(id,email,raw_app_meta_data) values($1,$2,$3)',[id(n),`test${n}@example.test`,{financeos:{app_user_id:`test-${n}`,group_id:group,role}}]);
    }
    for (const [n,group] of [[3,'group-a'],[4,'group-a'],[5,'group-b']]) await db.query(`insert into public.time_entries(id,auth_user_id,app_user_id,group_id,user_name,work_date,clock_in_at,clock_in_time,clock_out_at,clock_out_time,hourly_rate)
      values($1,$2,$3,$4,'Synthetic','2026-01-02','2026-01-02T08:00:00Z','09:00','2026-01-02T16:00:00Z','17:00',20)`,[`entry-${n}`,id(n),`test-${n}`,group]);
    const original=(await db.query('select id,auth_user_id,app_user_id,group_id,clock_in_time,clock_out_time from public.time_entries order by id')).rows;
    // Applying the complete upgrade twice must preserve existing hours and IDs.
    await db.exec(installation);
    await as(worker,`insert into public.refunds(id,group_id,created_by_user_id,created_by_name,owner_name,description,amount,currency)
      values('refund-test','group-a','test-3','Worker','Worker','Synthetic refund',10,'EUR')`);
    assert.equal((await as(worker,"select id from public.refunds where id='refund-test'")).rows.length,1);
    assert.equal((await as(outsider,"select id from public.refunds where id='refund-test'")).rows.length,0);
    await db.exec('reset role');
    await db.query(`insert into public.transactions(user_id,group_id,wallet_user_id,wallet_user_name,type,description,amount,currency,category,date)
      values($1,'group-a','test-3','Worker','expense','Personal example',10,'EUR','Other','2026-01-02')`,[worker]);
    assert.equal((await as(worker,'select * from public.transactions')).rows.length,1);
    assert.equal((await as(manager,'select * from public.transactions')).rows.length,0);
    assert.equal((await as(unassigned,'select * from public.transactions')).rows.length,0);
    assert.equal((await as(admin,'select public.admin_list_users(null,200) as users')).rows[0].users.length,5);
    const first=(await as(admin,'select public.admin_list_users(null,2) as users')).rows[0].users;
    const next=(await as(admin,'select public.admin_list_users($1,200) as users',[first[1].id])).rows[0].users;
    assert.equal(new Set([...first,...next].map(p=>p.id)).size,5);
    await assert.rejects(as(manager,'select public.admin_list_users()'),/exclusivo/);
    await assert.rejects(as(worker,'select public.admin_set_user_role($1,$2,$3)',[worker,'master','Auto promote']),/exclusivo/);
    await assert.rejects(as(worker,"update public.profiles set role='master' where id=$1",[worker]),/permission denied/);
    assert.equal((await as(manager,'select * from public.time_entries')).rows.length,0);
    assert.equal((await as(worker,'select * from public.time_entries')).rows.length,1);
    assert.equal((await as(admin,'select * from public.time_entries')).rows.length,3);
    await assert.rejects(as(manager,'select public.assign_work_manager($1,$2,true,true,false)',[manager,worker]),/Somente/);
    await assert.rejects(as(admin,'select public.assign_work_manager($1,$2,true,true,false)',[manager,outsider]),/Vínculo inválido/);
    await as(admin,'select public.assign_work_manager($1,$2,false,false,false)',[manager,worker]);
    assert.deepEqual((await as(manager,'select id from public.time_entries')).rows.map(r=>r.id),['entry-3']);
    const roster=(await as(manager,'select public.work_management_roster() as people')).rows[0].people;
    assert.deepEqual(new Set(roster.map(p=>p.id)),new Set([manager,worker]));
    assert.equal((await as(manager,"select public.can_access_worker_hours($1,'group-a','adjust') as allowed",[worker])).rows[0].allowed,false);
    assert.equal((await as(manager,"select public.can_access_worker_hours($1,'group-a','pay') as allowed",[worker])).rows[0].allowed,false);
    await assert.rejects(as(manager,"select public.adjust_managed_work_entry('entry-3',now(),'08:00','17:00',0,'hourly',20,'Unauthorized adjustment')"),/Sem permissão/);
    await assert.rejects(as(manager,'delete from public.work_manager_assignments'),/permission denied/);
    await assert.rejects(as(manager,"insert into public.work_hour_audit(group_id,worker_id,actor_id,action) values('group-a',$1,$2,'update')",[worker,manager]),/permission denied/);
    await as(admin,'select public.assign_work_manager($1,$2,true,true,false)',[manager,worker]);
    const version=(await as(manager,"select updated_at from public.time_entries where id='entry-3'")).rows[0].updated_at;
    await as(manager,"select public.adjust_managed_work_entry('entry-3',$1,'08:00','17:00',0,'hourly',20,'Correction approved with employee')",[version]);
    assert.equal((await as(worker,"select clock_in_time from public.time_entries where id='entry-3'")).rows[0].clock_in_time,'08:00');
    const audit=(await as(manager,"select * from public.work_hour_audit where action='update'")).rows;
    assert.equal(audit.length,1); assert.equal(audit[0].actor_id,manager); assert.equal(audit[0].before_data.clock_in_time,'09:00');
    const adjustedVersion=(await as(manager,"select updated_at from public.time_entries where id='entry-3'")).rows[0].updated_at;
    await as(manager,"select public.record_work_hour_payment($1,'entry-3',$2,180,'EUR','2026-01-02','Transfer','Synthetic receipt')",[id(99),adjustedVersion]);
    const receipt=(await as(worker,"select * from public.transactions where origin_kind='work_payment'")).rows;
    assert.equal(receipt.length,1); assert.equal(Number(receipt[0].amount),180);
    assert.equal((await as(worker,'select * from public.finance_confirmations where transaction_id=$1',[receipt[0].id])).rows.length,0);
    await assert.rejects(as(manager,"select public.decide_finance_transaction($1,1,'confirmed')",[receipt[0].id]));
    await as(worker,"select public.decide_finance_transaction($1,1,'confirmed')",[receipt[0].id]);
    assert.equal((await as(worker,'select * from public.finance_confirmations where transaction_id=$1',[receipt[0].id])).rows[0].decision,'confirmed');
    await assert.rejects(as(worker,"update public.time_entries set clock_in_time='07:00' where id='entry-3'"),/pagas/);
    await as(admin,'select public.assign_work_manager($1,$2,true,true,true)',[manager,worker]);
    assert.equal((await as(manager,'select * from public.time_entries')).rows.length,0);
    // Same subject claim, no token refresh: revocation is enforced from current rows.
    await assert.rejects(as(manager,"select public.adjust_managed_work_entry('entry-3',now(),'08:00','17:00',0,'hourly',20,'After revoked assignment')"),/Sem permissão/);
    await as(admin,'select public.assign_work_manager($1,$2,true,true,false)',[manager,worker]);
    await as(admin,'select public.admin_set_user_role($1,$2,$3)',[manager,'member','Manager access removed']);
    assert.equal((await as(manager,'select * from public.time_entries')).rows.length,0);
    assert.equal((await as(manager,'select * from public.work_manager_assignments')).rows.length,0);
    await assert.rejects(as(manager,'select public.admin_user_audit()'),/exclusivo/);
    await assert.rejects(as(admin,'select public.admin_set_user_role($1,$2,$3)',[admin,'member','Remove own administrator']),/próprio/);
    await as(admin,'select public.admin_set_user_role($1,$2,$3)',[outsider,'master','Additional platform administrator']);
    assert.equal((await as(outsider,'select public.admin_list_users() as users')).rows[0].users.length,5);
    const administrativeAudit=(await as(admin,'select public.admin_user_audit() as audit')).rows[0].audit;
    assert.equal(administrativeAudit.filter(r=>r.action==='role_changed').length,2);
    await assert.rejects(as(admin,'delete from public.platform_user_audit'),/permission denied/);
    await assert.rejects(as(admin,'select public.set_work_manager_role($1,$2)',[worker,'manager']),/permission denied/);
    await db.exec('reset role');
    const final=(await db.query('select id,auth_user_id,app_user_id,group_id,clock_in_time,clock_out_time from public.time_entries order by id')).rows;
    assert.equal(final.length,original.length);
    for (const row of final) { const before=original.find(p=>p.id===row.id); for(const key of ['auth_user_id','app_user_id','group_id']) assert.equal(row[key],before[key]); }
    await db.exec("set role anon");
    await assert.rejects(db.query('select public.admin_list_users()'),/permission denied/);
  } finally { await db.close(); }
});
