const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const sql = fs.readFileSync(path.join(root, 'supabase/identity_permissions.sql'), 'utf8');
const code = sql.replace(/--[^\n]*/g, '');
const list = code.match(/application_tables constant text\[\] := array\[([\s\S]*?)\]/)[1];
const tables = [...list.matchAll(/'([^']+)'/g)].map(m => m[1]);

test('explicit FinanceOS inventory covers repository tables without schema-wide revokes', () => {
  const declared = new Set();
  for (const file of fs.readdirSync(path.join(root, 'supabase')).filter(f => f.endsWith('.sql'))) {
    const source = fs.readFileSync(path.join(root, 'supabase', file), 'utf8');
    for (const match of source.matchAll(/create table if not exists public\.(\w+)/gi)) declared.add(match[1]);
  }
  assert.deepEqual([...tables].sort(), [...declared].sort());
  assert.doesNotMatch(code, /on all tables in schema/i);
  assert.equal((code.match(/c\.relname = any\(application_tables\)/g) || []).length, 2);
});

test('only postgres defaults are changed; internal defaults remain visible and separate', () => {
  const mutations = [...code.matchAll(/alter default privileges for role (\w+)[\s\S]*?;/gi)];
  assert.equal(mutations.length, 2);
  assert.ok(mutations.every(m => m[1] === 'postgres'));
  assert.match(mutations[0][0], /in schema public\s+revoke truncate, maintain on tables from public, anon, authenticated/i);
  assert.match(code, /owner_role\.rolname <> 'supabase_admin'/);
  assert.match(code, /d\.defaclrole = 'supabase_admin'::regrole/);
  assert.match(code, /raise warning 'INTERNAL DEFAULT EXCEPTION:/);
  assert.doesNotMatch(code, /alter\s+.*?owner to|grant\s+supabase_admin\s+to/i);
});

test('maintenance is revoked and checked for effective ACLs, memberships and defaults', () => {
  assert.match(code, /revoke truncate, maintain on public\.%I from public, anon, authenticated/);
  assert.match(code, /has_table_privilege\(candidate\.oid, c\.oid, 'TRUNCATE,MAINTAIN'\)/);
  assert.match(code, /candidate\.rolname = 'pg_maintain'/);
  assert.match(code, /pg_has_role\(client\.oid, reachable\.oid, 'MEMBER'\)/);
  assert.match(code, /acl\.privilege_type in \('TRUNCATE', 'MAINTAIN'\)/);
  assert.match(code, /raise exception 'Unsafe effective privileges on FinanceOS objects/);
});

test('profile preferences and administrative provisioning contract are preserved', () => {
  assert.match(code, /grant update \(name, default_currency, theme\) on public\.profiles to authenticated/);
  assert.match(code, /a\.attname not in \('name', 'default_currency', 'theme'\)/);
  assert.match(code, /revoke insert \(%1\$s\), update \(%1\$s\), references \(%1\$s\) on public\.profiles from authenticated/);
  assert.match(code, /new\.raw_app_meta_data->'financeos'/);
  assert.doesNotMatch(code, /raw_user_meta_data/);
  assert.match(code, /security definer\s+set search_path = pg_catalog, pg_temp/i);
  assert.doesNotMatch(code, /update public\.profiles|delete from public\.profiles/i);
  assert.match(code, /begin;[\s\S]*notify pgrst, 'reload schema';\s*commit;/i);
});
