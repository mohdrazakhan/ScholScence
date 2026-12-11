const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const Module = require('node:module');
const path = require('node:path');
const file = path.resolve(__dirname, '../src/app/core/utils/school-profile.ts');
const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const loaded = new Module(file, module);
loaded._compile(compiled.outputText, file);
const { normalizeSchoolProfile, persistSchoolProfile } = loaded.exports;

(async () => {
  const profile = normalizeSchoolProfile({ id: 'school-a', name: 'Saved school', code: 'A', logo_url: 'saved.png',
    metadata: { name: 'Stale metadata', logoUrl: 'stale.png', principalName: 'Principal' },
    address_line2: JSON.stringify({ logo_url: 'legacy.png', id: 'school-b' }) });
  assert.equal(profile.id, 'school-a');
  assert.equal(profile.name, 'Saved school');
  assert.equal(profile.logoUrl, 'saved.png');
  assert.equal(profile.principalName, 'Principal');
  assert.equal(normalizeSchoolProfile({ logo_url: null, metadata: { logoUrl: 'old.png' } }).logoUrl, null);

  let updates = 0;
  const mock = (rpcResult, fallbackResult) => ({
    rpc: async () => rpcResult,
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: { id: 'school-a', logo_url: 'old.png' } }) }) }),
      update: (payload) => {
        updates++;
        assert.equal(Object.prototype.hasOwnProperty.call(payload, 'metadata'), false);
        return { eq: () => ({ select: () => ({ single: async () => fallbackResult }) }) };
      },
    }),
  });
  const saved = { id: 'school-a', name: 'Saved school', logo_url: 'saved.png' };
  const result = await persistSchoolProfile(mock({ data: { success: true, school: saved } }), 'school-a', {}, {});
  assert.equal(result.logoUrl, 'saved.png');
  assert.equal(updates, 0, 'Successful RPC must not be followed by a second write');
  await assert.rejects(persistSchoolProfile(mock({ error: { code: '42501', message: 'Denied' } }), 'school-a', {}, {}));
  assert.equal(updates, 0, 'Authorization failure must not trigger fallback');
  await assert.rejects(persistSchoolProfile(mock({ data: { success: false } }), 'school-a', {}, {}));
  await assert.rejects(persistSchoolProfile(mock({ data: { success: true, school: { id: 'school-b' } } }), 'school-a', {}, {}));
  const fallback = await persistSchoolProfile(mock({ error: { code: 'PGRST202' } }, { data: saved }), 'school-a', {}, { logo_url: 'saved.png', metadata: {} });
  assert.equal(fallback.logo_url, 'saved.png');
  assert.equal(fallback.missingProfileFields, true);
  await assert.rejects(persistSchoolProfile(mock({ error: { code: 'PGRST202' } }, { error: { message: 'Update failed' } }), 'school-a', {}, {}));
  await assert.rejects(persistSchoolProfile(mock({ error: { code: '42883' } }, { data: null }), 'school-a', {}, {}));
  await assert.rejects(persistSchoolProfile({ rpc: async () => { throw new Error('Offline'); } }, 'school-a', {}, {}));
  console.log('School profile regression checks passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
