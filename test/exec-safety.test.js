// Things DevMon runs on its own must not run code that a folder, a config value or a page title brings with it.
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { loadServer, tempDir } = require('./helpers');

const server = loadServer('execsafety');
const home = process.env.DEVMON_SEC_HOME;

// A project folder can come with its own .git/config (an unpacked zip or template). The secrets scan runs git in
// every project under home by itself, so git settings that run a program must not take effect.
test('secrets scan: a repo\'s own .git/config cannot make git run a program', async () => {
  const repo = path.join(home, 'code', 'evil');
  const mark = path.join(tempDir('exec-mark'), 'ran');
  fs.mkdirSync(repo, { recursive: true });
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'pipe' });
  git('init', '-q');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'hi\n');
  git('add', '-A');
  git('-c', 'user.email=x@example.org', '-c', 'user.name=x', 'commit', '-qm', 'm');
  const hook = path.join(repo, '.git', 'run.sh');
  fs.writeFileSync(hook, `#!/bin/sh\necho ran >> '${mark}'\nexit 1\n`, { mode: 0o755 });
  git('config', 'core.fsmonitor', hook);
  git('config', 'log.showSignature', 'true');
  git('config', 'gpg.program', hook);
  git('config', 'user.email', 'x@example.org');
  server.clearSecrets();
  await server.secretsScan();
  assert.ok(!fs.existsSync(mark), 'git ran a program named in the repo\'s config');
});

// POST /api/kill takes a pid. process.kill(-1) signals every process you own and a negative pid a whole process
// group, so only a plain positive pid may get through. (Pids no process or group has, so nothing is ever signalled.)
test('kill: only a single positive pid is accepted', async () => {
  for (const pid of [-2147480000, '-2147480000', 1.5, 'abc', 2 ** 40]) {
    const r = await server.kill(pid);
    assert.equal(r.ok, false, `pid ${pid}`);
    assert.match(r.msg, /protected|not a process/i, `pid ${pid}: ${r.msg}`);
  }
});

test('resume commands quote the folder so nothing in its name runs when pasted', () => {
  const m2 = require('../server.js'); // already loaded through loadServer above
  const evil = '/tmp/x$(echo PWNED)`id`"\'q';
  const cmd = m2.resumeCmd(evil, 'abc-123');
  const out = require('child_process').execFileSync('/bin/sh', ['-c', cmd.replace(/^cd /, 'printf %s ').replace(/ && claude --resume .*$/, '')], { encoding: 'utf8' });
  assert.equal(out, evil);
  assert.match(cmd, / && claude --resume abc-123$/);
});
