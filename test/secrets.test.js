// Security step 4: finding keys and tokens in text. Every fake key here is built from pieces, so no scanner
// (GitHub push protection included) mistakes this file for a real leak.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../lib/security/secrets.js');

const j = (...p) => p.join('');
const FAKE = {
  aws: j('AKIA', 'Z7Q2', 'MXL4', 'P9RT', 'BC3F'),
  github: j('gh', 'p_', 'R8sT2vX9qL4mN7bK1cD5fG3hJ6kP0wY2zA8e'),
  githubPat: j('github', '_pat_', '11ABCDEFG0', 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUV_wx'),
  slack: j('xo', 'xb-', '2849302', '-', '1948372', '-', 'aZ8kQ2mX9pL4nR7t'),
  stripe: j('sk', '_live_', '51HqZ8kQ2mX9pL4nR7tYv3B'),
  google: j('AI', 'za', 'SyB7kQ2mX9pL4nR7tYv3BwC8dE1fG5hJ6kL'),
  openai: j('sk', '-proj-', 'Q2mX9pL4nR7tYv3BwC8dE1fG5hJ6kL0'),
  anthropic: j('sk', '-ant-', 'api03-Q2mX9pL4nR7tYv3BwC8dE1fG5hJ6kL0aB'),
};

test('finds each kind of key, masked, with its line', () => {
  const text = Object.entries(FAKE).map(([k, v]) => `${k.toUpperCase()}_KEY=${v}`).join('\n');
  const f = S.findSecrets(text);
  assert.deepEqual(f.map((x) => x.rule), ['aws', 'github', 'github', 'slack', 'stripe', 'google', 'openai', 'anthropic']);
  assert.deepEqual(f.map((x) => x.line), [1, 2, 3, 4, 5, 6, 7, 8]);
  for (const x of f) {
    assert.ok(!Object.values(FAKE).some((v) => x.masked.includes(v)), 'never the whole key');
    assert.match(x.masked, /^.{4}….{4}$/);
    assert.ok(x.name && (x.rotate === null || /^https:\/\//.test(x.rotate)));
  }
});

test('finds private key blocks', () => {
  const f = S.findSecrets(`x\n${j('-----BEGIN ', 'OPENSSH PRIVATE KEY-----')}\nb3BlbnNzaA\n`);
  assert.deepEqual([f[0].rule, f[0].line], ['private-key', 2]);
  assert.equal(S.findSecrets(j('-----BEGIN ', 'PUBLIC KEY-----')).length, 0);
});

test('placeholders and look-alikes are not keys', () => {
  for (const t of [j('AKIA', 'IOSFODNN7', 'EXAMPLE'), j('AKIA', 'XXXXXXXXXXXXXXXX'), j('sk', '_live_', 'your_key_here_xxxxxxxxxx'), j('gh', 'p_', 'x'.repeat(36)),
    'sk-ant-<your-key-here>-xxxxxxxxxxxxxxxx', 'integrity sha512-abcdefghijklmnop', 'task-1234567890abcdefghij', 'sk_test_51HqZ8kQ2mX9pL4nR7tYv3B'])
    assert.deepEqual(S.findSecrets(`KEY=${t}`), [], t);
});

test('.env file names', () => {
  for (const n of ['.env', '.env.local', '.env.production', '.env.development.local']) assert.equal(S.isEnvFile(n), true, n);
  for (const n of ['.env.example', '.env.sample', '.env.template', '.env.dist', 'env.js', '.envrc', '.environment']) assert.equal(S.isEnvFile(n), false, n);
});

test('who else can read a file', () => {
  assert.equal(S.othersCanRead(0o100600), false);
  assert.equal(S.othersCanRead(0o100400), false);
  assert.equal(S.othersCanRead(0o100644), true);
  assert.equal(S.othersCanRead(0o100640), true);
  assert.equal(S.othersCanRead(0o040755), true);
  assert.equal(S.othersCanRead(0o040700), false);
});

test('a long line of look-alike text is judged quickly', () => {
  for (const t of ['AKIA'.repeat(50000), 'sk-'.repeat(60000), 'ghp_'.repeat(50000), 'x'.repeat(300000)]) {
    const s = Date.now(); S.findSecrets(t); assert.ok(Date.now() - s < 200, `${t.slice(0, 8)} took ${Date.now() - s} ms`);
  }
});
