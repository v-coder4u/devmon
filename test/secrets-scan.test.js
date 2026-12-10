// Security step 4 on the server: real git repos in a temp home. The developer's own git config is kept out
// (a global excludesfile could hide .env files), and nothing outside the temp home is read or changed.
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { loadServer, tempDir } = require('./helpers');

const server = loadServer('secretscan');
const home = process.env.DEVMON_SEC_HOME;
const j = (...p) => p.join('');
const AWS = j('AKIA', 'Z7Q2', 'MXL4', 'P9RT', 'BC3F');
const GH = j('gh', 'p_', 'R8sT2vX9qL4mN7bK1cD5fG3hJ6kP0wY2zA8e');
const PRIV = j('-----BEGIN ', 'OPENSSH PRIVATE KEY-----\nb3Blbg==\n-----END ', 'OPENSSH PRIVATE KEY-----\n');
const repo = path.join(home, 'code', 'app');
const outside = tempDir('secret-outside');

const put = (rel, body, mode, root = home) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); if (mode) fs.chmodSync(p, mode); return p; };
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'pipe' });
function setup() {
  fs.rmSync(home, { recursive: true, force: true }); fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(repo, { recursive: true }); git('init', '-q');
  put('code/app/config.js', `const region = 'eu';\nconst key = '${AWS}';\n`);
  put('code/app/.env.example', `AWS_KEY=${j('AKIA', 'IOSFODNN7', 'EXAMPLE')}\n`);
  put('code/app/package-lock.json', `{"integrity": "sha512-${'a'.repeat(80)}", "x": "${AWS}"}`);
  put('code/app/big.txt', `${AWS}\n${'x'.repeat(1.2 * 1024 * 1024)}`);
  put('code/app/logo.png', Buffer.concat([Buffer.from([0x89, 0x50, 0x00, 0x00]), Buffer.from(AWS)]));
  fs.writeFileSync(path.join(outside, 'k.txt'), AWS); fs.symlinkSync(path.join(outside, 'k.txt'), path.join(repo, 'link.txt'));
  put('code/app/.gitignore', '.env.local');
  put('code/app/.env.tracked', 'A=1\n'); // a .env file git tracks
  git('add', '-A');
  put('code/app/.env', `TOKEN=${GH}\n`, 0o644); // not ignored
  put('code/app/.env.local', 'B=2\n', 0o600); // ignored and private: fine
  put('.ssh/id_ed25519', PRIV, 0o644); fs.chmodSync(path.join(home, '.ssh'), 0o755);
  put('.ssh/id_ed25519.pub', 'ssh-ed25519 AAAA me', 0o644);
  put('.ssh/config', 'Host x\n', 0o644);
  put('.zsh_history', `: 1700000000:0;ls\n: 1700000001:0;export GITHUB_TOKEN=${GH}\n`, 0o600);
  put('Library/code/x/.env', `T=${GH}`); // Library is skipped
  server.clearSecrets();
}
const find = (v, type, end) => v.secrets.items.find((i) => i.type === type && (!end || i.file.endsWith(end)));

test('scan finds what the spec lists, and nothing it should skip', async () => {
  setup();
  const a = server.secretsScan(), b = server.secretsScan();
  assert.strictEqual(a, b, 'a scan already running is shared');
  const v = await a;
  const c = find(v, 'committed', 'config.js');
  assert.equal(c.level, 'high'); assert.equal(c.keys[0].line, 2); assert.equal(c.keys[0].masked, `${AWS.slice(0, 4)}…${AWS.slice(-4)}`);
  assert.match(c.keys[0].rotate, /^https:\/\/console\.aws/);
  assert.equal(v.secrets.items.filter((i) => i.type === 'committed').length, 1, 'not the example, lockfile, big file, binary or symlink');
  assert.equal(find(v, 'env-unignored', '/.env').level, 'medium');
  assert.equal(find(v, 'env-tracked', '/.env.tracked').level, 'medium');
  assert.match(find(v, 'env-tracked').command, /^git -C '.*\/code\/app' rm --cached -- '\.env\.tracked'$/);
  assert.ok(find(v, 'readable', '/code/app/.env'));
  assert.ok(!find(v, 'readable', '.env.local') && !find(v, 'env-unignored', '.env.local'));
  assert.ok(find(v, 'readable', '/.ssh/id_ed25519') && find(v, 'readable', '/.ssh'));
  assert.ok(!find(v, 'readable', '.pub') && !find(v, 'readable', '/.ssh/config'));
  assert.equal(find(v, 'history', '.zsh_history').keys.length, 1);
  assert.ok(!v.secrets.items.some((i) => i.file.includes('/Library/')));
  assert.equal(v.secrets.repos, 1);
  const json = JSON.stringify(v);
  assert.ok(!json.includes(AWS) && !json.includes(GH) && !json.includes('b3Blbg'), 'no whole secret in the answer');
});

test('Fix permissions makes a key private, and refuses a file that changed since the scan', async () => {
  setup();
  const v = await server.secretsScan();
  const key = find(v, 'readable', '/.ssh/id_ed25519');
  assert.equal((await server.fixSecret(key.id)).ok, true);
  assert.equal(fs.statSync(path.join(home, '.ssh/id_ed25519')).mode & 0o777, 0o600);
  assert.equal((await server.fixSecret(find(v, 'readable', '/.ssh').id)).ok, true);
  assert.equal(fs.statSync(path.join(home, '.ssh')).mode & 0o777, 0o700);
  const env = find(v, 'readable', '/code/app/.env');
  fs.chmodSync(path.join(repo, '.env'), 0o664);
  const r = await server.fixSecret(env.id);
  assert.equal(r.ok, false); assert.match(r.msg, /changed since/);
  assert.equal((await server.fixSecret('0'.repeat(40))).ok, false);
});

test('Add to .gitignore adds one line, once', async () => {
  setup();
  fs.writeFileSync(path.join(repo, '.gitignore'), '.env.local'); // no trailing newline
  const v = await server.secretsScan();
  const it = find(v, 'env-unignored', '/.env');
  assert.equal((await server.ignoreSecret(it.id)).ok, true);
  assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), '.env.local\n# added by DevMon\n/.env\n');
  await server.ignoreSecret(it.id);
  server.clearSecrets(); const v2 = await server.secretsScan();
  assert.ok(!find(v2, 'env-unignored', '/.env'), 'git now ignores it');
  assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8').match(/^\/\.env$/gm).length, 1);
});

test('Trust lasts until a new key shows up in the file', async (t) => {
  setup();
  let v = await server.secretsScan();
  assert.equal((await server.trustItem(find(v, 'committed').id)).ok, true);
  t.after(() => { server.getConfig().securityTrust = []; });
  server.clearSecrets(); v = await server.secretsScan();
  assert.equal(find(v, 'committed').trusted, true);
  fs.appendFileSync(path.join(repo, 'config.js'), `const gh = '${GH}';\n`);
  server.clearSecrets(); v = await server.secretsScan();
  assert.equal(find(v, 'committed').trusted, false);
});

test('a projects folder can be set, inside home only', async () => {
  setup();
  assert.match(server.saveSettings({ secretsRoot: '/etc' }).msg || '', /inside your home/);
  assert.equal(server.saveSettings({ secretsRoot: path.join(home, 'elsewhere') }).ok, false, 'must exist');
  fs.mkdirSync(path.join(home, 'elsewhere'));
  assert.equal(server.saveSettings({ secretsRoot: path.join(home, 'elsewhere') }).ok, true);
  try { const v = await server.secretsScan(); assert.equal(v.secrets.repos, 0); }
  finally { server.saveSettings({ secretsRoot: '' }); }
  assert.equal(server.settingsView().secretsRoot, '');
});

test('real-world: projects you never committed to, node_modules and Firebase config are skipped', async () => {
  setup();
  const vendor = path.join(home, 'code', 'vendor-sdk');
  fs.mkdirSync(vendor, { recursive: true });
  const g = (...a) => execFileSync('git', ['-C', vendor, ...a], { stdio: 'pipe' });
  g('init', '-q'); put('code/vendor-sdk/key.js', `const k = '${AWS}';\n`);
  g('add', '-A'); g('-c', 'user.name=Other', '-c', 'user.email=other@example.org', 'commit', '-qm', 'x');
  put('code/app/node_modules/pkg/README.md', `key ${AWS}\n`); git('add', '-f', 'node_modules/pkg/README.md');
  put('code/app/android/app/google-services.json', `{"current_key": "${j('AI', 'za', 'SyB7kQ2mX9pL4nR7tYv3BwC8dE1fG5hJ6kL')}"}`); git('add', '-A');
  server._secretHooks.myEmail = async () => 'me@example.org';
  try {
    const v = await server.secretsScan();
    assert.ok(!v.secrets.items.some((i) => i.file.includes('vendor-sdk')), "someone else's project");
    assert.ok(!v.secrets.items.some((i) => i.file.includes('node_modules') || i.file.endsWith('google-services.json')));
    assert.ok(find(v, 'committed', 'config.js'), 'your own project (no commits yet) is still checked');
    assert.equal(v.secrets.repos, 1); assert.equal(v.secrets.skipped, 1);
  } finally { server._secretHooks.myEmail = async () => ''; }
});

// ---------- final review ----------
test('review: a .gitignore that is a symlink is never written through', async () => {
  setup();
  const target = path.join(outside, 'zshrc'); fs.writeFileSync(target, 'export A=1\n');
  fs.rmSync(path.join(repo, '.gitignore')); fs.symlinkSync(target, path.join(repo, '.gitignore'));
  const v = await server.secretsScan();
  const r = await server.ignoreSecret(find(v, 'env-unignored', '/.env').id);
  assert.equal(r.ok, false); assert.match(r.msg, /link/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'export A=1\n');
});

test('review: odd folder names get a .gitignore line that really matches, or none', async () => {
  setup();
  put('code/app/a[1]/.env', 'X=1\n', 0o600);
  let v = await server.secretsScan();
  assert.equal((await server.ignoreSecret(find(v, 'env-unignored', 'a[1]/.env').id)).ok, true);
  server.clearSecrets(); v = await server.secretsScan();
  assert.ok(!find(v, 'env-unignored', 'a[1]/.env'), 'git now ignores it');
});

test('review: a pipe in ~/.ssh does not hang the scan', async () => {
  setup();
  execFileSync('mkfifo', [path.join(home, '.ssh', 'agent.fifo')]);
  // a blocked read would freeze this very process, so the scan runs in a child with a time limit
  const script = `require(${JSON.stringify(require.resolve('./helpers'))}).loadServer('fifo').secretsScan().then((v) => { console.log('done ' + v.secrets.items.length); process.exit(0); });`;
  const out = execFileSync(process.execPath, ['-e', script], { env: { ...process.env, DEVMON_SEC_HOME: home }, timeout: 8000, killSignal: 'SIGKILL', encoding: 'utf8' });
  assert.match(out, /^done \d+/m);
});

test('review: projects inside a home folder that is itself a git repo are still checked', async () => {
  setup();
  execFileSync('git', ['-C', home, 'init', '-q']);
  const v = await server.secretsScan();
  assert.ok(find(v, 'committed', 'code/app/config.js'));
  assert.equal(v.secrets.repos, 2);
});

test("review: a project you commit to with that project's own email counts as yours", async () => {
  setup();
  const work = path.join(home, 'code', 'work');
  const g = (...a) => execFileSync('git', ['-C', work, ...a], { stdio: 'pipe' });
  fs.mkdirSync(work, { recursive: true }); g('init', '-q'); g('config', 'user.email', 'me@work.example'); g('config', 'user.name', 'Me');
  put('code/work/k.js', `const k = '${AWS}';\n`); g('add', '-A'); g('commit', '-qm', 'x');
  server._secretHooks.myEmail = async () => 'me@home.example';
  try { const v = await server.secretsScan(); assert.ok(find(v, 'committed', 'code/work/k.js')); }
  finally { server._secretHooks.myEmail = async () => ''; }
});

test('review: without git, the card says projects were not checked', async () => {
  setup();
  server._secretHooks.hasGit = async () => false;
  try {
    const v = await server.secretsScan();
    assert.equal(v.secrets.repos, 0); assert.match(v.secrets.note, /git isn't installed/);
    assert.ok(find(v, 'readable', '/.ssh/id_ed25519'), 'key files are still checked');
  } finally { delete server._secretHooks.hasGit; }
});

// ---------- deferred review items ----------
test('minor: Make private refuses a folder swapped for a link since the scan', async () => {
  setup();
  const v = await server.secretsScan();
  const key = find(v, 'readable', '/.ssh/id_ed25519');
  const other = path.join(outside, 'sshcopy'); fs.rmSync(other, { recursive: true, force: true }); fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'id_ed25519'), 'x'); fs.chmodSync(path.join(other, 'id_ed25519'), 0o644);
  fs.renameSync(path.join(home, '.ssh'), path.join(home, '.ssh-old')); fs.symlinkSync(other, path.join(home, '.ssh'));
  const r = await server.fixSecret(key.id);
  assert.equal(r.ok, false); assert.match(r.msg, /changed since/);
  assert.equal(fs.statSync(path.join(other, 'id_ed25519')).mode & 0o777, 0o644);
});

test('minor: the projects folder is checked where it really points', () => {
  setup();
  fs.symlinkSync(outside, path.join(home, 'linked-out'));
  assert.equal(server.saveSettings({ secretsRoot: path.join(home, 'linked-out') }).ok, false);
});

test('minor: the git rm command ends options before the path', async () => {
  setup();
  const v = await server.secretsScan();
  assert.match(find(v, 'env-tracked').command, / rm --cached -- '\.env\.tracked'$/);
});

test('minor: a scan of big text files lets the server breathe by bytes read, not only every 200 files', async () => {
  setup();
  for (let i = 0; i < 10; i++) put(`code/app/data/f${i}.txt`, 'x'.repeat(1000 * 1000));
  git('add', '-A');
  let n = 0; server._secretHooks.breathe = () => { n++; return Promise.resolve(); };
  try { await server.secretsScan(); } finally { delete server._secretHooks.breathe; }
  assert.ok(n >= 1, `breathed ${n} times`);
});

// ---------- one row per file, and fixing them all at once ----------
test('Add all to .gitignore writes one block per project, once', async () => {
  setup();
  put('code/app/.env.staging', 'S=1\n', 0o600); git('add', '.env.staging');
  const v = await server.secretsScan();
  const ids = v.secrets.items.filter((i) => /^env-/.test(i.type)).map((i) => i.id);
  assert.ok(ids.length >= 3);
  const r = await server.ignoreSecrets(ids);
  assert.equal(r.ok, true, r.msg);
  const gi = fs.readFileSync(path.join(repo, '.gitignore'), 'utf8');
  assert.equal(gi.match(/# added by DevMon/g).length, 1, 'one comment for the whole block');
  for (const l of ['/.env', '/.env.tracked', '/.env.staging']) assert.equal(gi.split('\n').filter((x) => x === l).length, 1, l);
  await server.ignoreSecrets(ids);
  assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), gi, 'running it again changes nothing');
});

test('Make all private fixes every readable file in one go', async () => {
  setup();
  const v = await server.secretsScan();
  const ids = v.secrets.items.filter((i) => i.type === 'readable').map((i) => i.id);
  const r = await server.fixSecrets(ids);
  assert.equal(r.ok, true, r.msg); assert.match(r.msg, new RegExp(`${ids.length}`));
  for (const f of ['.ssh/id_ed25519', 'code/app/.env']) assert.equal(fs.statSync(path.join(home, f)).mode & 0o077, 0, f);
});

test('one untrack command per project, for all its tracked .env files', async () => {
  setup();
  put('code/app/.env.staging', 'S=1\n'); git('add', '.env.staging');
  const v = await server.secretsScan();
  assert.equal(v.secrets.untrack.length, 1);
  assert.match(v.secrets.untrack[0].command, /^git -C '.*\/code\/app' rm --cached -- '\.env\.staging' '\.env\.tracked'$/);
});
