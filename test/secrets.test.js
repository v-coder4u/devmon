// Security step 4: finding keys and tokens in text. Every fake key here is built from pieces, so no scanner
// (GitHub push protection included) mistakes this file for a real leak.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../lib/security/secrets.js');

const j = (...p) => p.join('');
const FAKE = {
  aws: j('AKIA', 'Z7Q2', 'MXL4', 'P9RT', 'BC3F'),
  github: j('gh', 'p_', 'R8sT2vX9qL4mN7bK1cD5fG3hJ6kP0wY2zA8e'),
  githubPat: j('github', '_pat_', '11AQ7ZK3D0', 'Rt5Wq8Zp2Lm6Nx4Kv9Bc3Df7Gh1Jy5Ts0Ue8Ia2Ob6Pc4Hd9Fg3Ek7Mj1Nl5_Wx'),
  slack: j('xo', 'xb-', '2849302', '-', '1948372', '-', 'aZ8kQ2mX9pL4nR7t'),
  stripe: j('sk', '_live_', '51HqZ8kQ2mX9pL4nR7tYv3B'),
  google: j('AI', 'za', 'SyB7kQ2mX9pL4nR7tYv3BwC8dE1fG5hJ6kL'),
  openai: j('sk', '-proj-', 'Q2mX9pL4nR7tYv3BwC8dE1fG5hJ6kL0Zr4Ws8Ut2Vb6Nc1Md5'),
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
  const f = S.findSecrets(`x\n${j('-----BEGIN ', 'OPENSSH PRIVATE KEY-----')}\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\n`);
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

// ---------- from a read-only run on a real developer Mac ----------
test('real-world look-alikes are not keys', () => {
  for (const t of ['key sk-abcdef0123456789abcdefgh', '"#sk-container-id-1 label.sk-toggleable__label-arrow:before {\\n"', 'sk-1234567890abcdefghijklmnopqrstuvwxyz1234']) assert.deepEqual(S.findSecrets(t), [], t);
  assert.equal(S.findSecrets(j('sk-', 'Zr4Ws8Ut2Vb6Nc1Md5Q2mX9pL4nR7tYv3BwC8dE1fG5hJ')).length, 1, 'a legacy 48-character key still counts');
});

test('a private key counts only with its body, not the header on its own', () => {
  const H = j('-----BEGIN ', 'RSA PRIVATE KEY-----'), body = 'MIIEowIBAAKCAQEA7q1Lp0VxW3nZ8k2Qm4XyRt6Uv9Bc3Df5Gh8Jk1Lm2Np4Qr6St8Uv0Wx';
  assert.deepEqual(S.findSecrets(`.replace("${H}", "")\n.replace("-----END", "")`), []);
  assert.deepEqual(S.findSecrets(`Copy the output (including \`${H}\`) into the secret`), []);
  assert.equal(S.findSecrets(`${H}\n${body}\n`).length, 1, 'a .pem file');
  assert.equal(S.findSecrets(`  "private_key": "${H}\\n${body}\\n-----END",`).length, 1, 'a key inside JSON with \\n');
  assert.equal(S.findSecrets(`${H}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,AB12\n\n${body}\n`).length, 1, 'an encrypted PEM');
});

// ---------- final review ----------
test('review: many private-key headers on long lines are judged quickly', () => {
  const H = j('-----BEGIN ', 'PRIVATE KEY-----');
  for (const t of [H.repeat(36000), Array.from({ length: 5 }, () => H.repeat(7000)).join('\n')]) {
    const s = Date.now(); S.findSecrets(t); assert.ok(Date.now() - s < 300, `took ${Date.now() - s} ms`);
  }
});

// ---------- deferred review items ----------
test('minor: more key formats, and an AWS key right after an underscore', () => {
  const f = (t) => S.findSecrets(t).map((x) => x.rule);
  assert.deepEqual(f(`//registry.npmjs.org/:_authToken=${j('npm_', 'Q2mX9pL4nR7tYv3BwC8dE1fG5hJ6kL0Zr4Ws')}`), ['npm']);
  assert.deepEqual(f(`token: ${j('glpat-', 'Q2mX9pL4nR7tYv3BwC8d')}`), ['gitlab']);
  assert.deepEqual(f(`HF=${j('hf_', 'QmXpLnRtYvBwCdEfGhJkLzrWsUtVbNcMdQ')}`), ['huggingface']);
  assert.deepEqual(f(j('xo', 'xe-1-', 'My4yNzE4MTY1NjE5ODcz')), ['slack']);
  assert.deepEqual(f(`AWS_KEY_${j('AKIA', 'Z7Q2', 'MXL4', 'P9RT', 'BC3F')}`), ['aws']);
});
