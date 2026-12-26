const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../src/lib/data/index.ts'), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const actor = { id: 'member-a', groupId: 'group-a', role: 'member' };

function repositoryFactory(client) {
  const module = { exports: {} };
  const mocks = {
    '@/lib/data/local-storage-repository': { createLocalStorageRepository: (user) => ({ mode: 'local', user }) },
    '@/lib/data/supabase-repository': { createSupabaseRepository: (connection, user) => ({ mode: 'cloud', connection, user }) },
    '@/lib/supabase/client': { getSupabaseBrowserClient: () => client }
  };
  new Function('require', 'module', 'exports', code)((name) => {
    assert.ok(mocks[name], `Unexpected dependency: ${name}`);
    return mocks[name];
  }, module, module.exports);
  return module.exports.createFinanceRepository;
}

test('repository requires a session and never substitutes an administrator', () => {
  assert.throws(() => repositoryFactory(null)(null), /sessão expirou/);
});

test('cloud configuration failure cannot silently create local records', () => {
  const previous = process.env.NEXT_PUBLIC_DATA_SOURCE;
  try {
    process.env.NEXT_PUBLIC_DATA_SOURCE = 'supabase';
    assert.throws(() => repositoryFactory(null)(actor), /não está configurada/);
    const client = {};
    assert.deepEqual(repositoryFactory(client)(actor), { mode: 'cloud', connection: client, user: actor });
    process.env.NEXT_PUBLIC_DATA_SOURCE = 'local';
    assert.deepEqual(repositoryFactory(client)(actor), { mode: 'local', user: actor });
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_DATA_SOURCE;
    else process.env.NEXT_PUBLIC_DATA_SOURCE = previous;
  }
});
