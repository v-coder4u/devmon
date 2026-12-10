// Security step 3: judging running programs. Pure rules, made-up processes.
const test = require('node:test');
const assert = require('node:assert');
const P = require('../lib/security/programs.js');
const { parseCodesign } = require('../lib/security/persistence.js');

const home = '/Users/me';
const SIGNED = parseCodesign('Authority=Developer ID Application: Slack Technologies (BQR82RBBHL)\nTeamIdentifier=BQR82RBBHL');
const ADHOC = parseCodesign('flags=0x2(adhoc)\nSignature=adhoc');
const NONE = parseCodesign('x: code object is not signed at all');
const mac = (exe, extra = {}) => P.judgeProgram({ exe, home, platform: 'darwin', ...extra });
const linux = (exe, extra = {}) => P.judgeProgram({ exe, home: '/home/me', platform: 'linux', ...extra });

test('reads ps output with paths that contain spaces', () => {
  const t = '    1     0 /sbin/launchd\n  812   501 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome\n 9001   501 (kernel thread)\n';
  assert.deepEqual(P.parsePsComm(t), [{ pid: 1, uid: 0, exe: '/sbin/launchd' }, { pid: 812, uid: 501, exe: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }, { pid: 9001, uid: 501, exe: '(kernel thread)' }]);
});

test('flags what the spec lists', () => {
  assert.equal(mac('/tmp/.x/agent').level, 'high');
  assert.equal(mac('/private/tmp/run').level, 'high');
  assert.equal(mac(`${home}/Downloads/Installer.app/Contents/MacOS/Installer`, { signature: SIGNED }).level, 'high');
  assert.equal(mac(`${home}/Library/Application Support/.sys/kernel_task`).level, 'high');
  assert.match(mac(`${home}/Library/Application Support/.sys/kernel_task`).reasons.join(), /named like part of macOS/);
  assert.equal(mac(`${home}/.cache/.u/helper`).level, 'medium');
  assert.equal(mac('/Library/Application Support/Updater/updater', { signature: NONE }).level, 'medium');
  assert.equal(mac('/usr/local/bin/tool', { signature: ADHOC }).level, 'medium');
  assert.equal(linux('/home/me/bin/sync', { deleted: true }).level, 'medium');
  assert.match(linux('/home/me/bin/sync', { deleted: true }).reasons.join(), /deleted/);
  assert.equal(linux('/home/me/.local/share/.x/systemd').level, 'high');
});

test('accepting network connections makes a finding one level worse', () => {
  assert.equal(mac(`${home}/.cache/.u/helper`, { listening: [4444] }).level, 'high');
  assert.match(mac(`${home}/.cache/.u/helper`, { listening: [4444] }).reasons.join(), /accepts connections .*4444/);
  assert.equal(linux('/home/me/bin/sync', { deleted: true, listening: [8080] }).level, 'high');
  assert.equal(mac('/Applications/Slack.app/Contents/MacOS/Slack', { signature: SIGNED, listening: [9999] }).level, null, 'nothing else wrong: still fine');
});

test('a normal developer Mac is quiet', () => {
  const quiet = [
    ['/private/var/folders/x1/abc/T/go-build123/b001/exe/main', {}],
    [`${home}/code/app/target/debug/app`, { signature: ADHOC }],
    [`${home}/code/web/node_modules/@esbuild/darwin-arm64/bin/esbuild`, { signature: ADHOC }],
    [`${home}/.cargo/bin/rg`, { signature: ADHOC }],
    [`${home}/.nvm/versions/node/v22.1.0/bin/node`, {}],
    ['/opt/homebrew/Cellar/redis/7.2/bin/redis-server', { signature: ADHOC }],
    ['/opt/homebrew/opt/postgresql@16/bin/postgres', { signature: ADHOC, listening: [5432] }],
    ['/Applications/Slack.app/Contents/MacOS/Slack', { signature: SIGNED }],
    ['/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder', {}],
    ['/usr/libexec/trustd', {}], ['/usr/sbin/bluetoothd', {}], ['/sbin/launchd', {}],
    ['/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app/Contents/MacOS/Safari', {}],
    ['/private/var/folders/x1/abc/T/AppTranslocation/1234/d/Tool.app/Contents/MacOS/Tool', { signature: SIGNED }],
  ];
  for (const [exe, extra] of quiet) assert.equal(mac(exe, extra).level, null, exe);
  for (const exe of ['/usr/lib/systemd/systemd', '/usr/sbin/sshd', '/usr/bin/gnome-shell', '/snap/firefox/123/usr/lib/firefox/firefox', '/home/me/code/x/target/release/srv'])
    assert.equal(linux(exe).level, null, exe);
});

test('only programs outside home and outside the OS need a signature check', () => {
  for (const exe of ['/Applications/X.app/Contents/MacOS/X', '/Library/Application Support/X/x', '/usr/local/bin/tool', '/opt/x/bin/y'])
    assert.equal(P.needsSignature(exe, home, 'darwin'), true, exe);
  for (const exe of ['/System/Library/x', '/usr/libexec/x', '/opt/homebrew/bin/x', '/usr/local/Cellar/x/1/bin/x', `${home}/code/x`, '/private/var/folders/a/b/T/go-build1/x'])
    assert.equal(P.needsSignature(exe, home, 'darwin'), false, exe);
  assert.equal(P.needsSignature('/opt/x/bin/y', '/home/me', 'linux'), false, 'no codesign on Linux');
});

// ---------- final review ----------
test('review: lsof says which file each process really runs', () => {
  const t = 'p66948\nftxt\nn/private/tmp/x/a b/zzsleep\nftxt\nn/usr/lib/dyld\np812\nftxt\nn/Applications/Slack.app/Contents/MacOS/Slack\n';
  assert.deepEqual(P.parseLsofTxt(t), { 66948: '/private/tmp/x/a b/zzsleep', 812: '/Applications/Slack.app/Contents/MacOS/Slack' });
});

test('review: the real file wins over the name a process gives itself', () => {
  const ps = P.parsePsComm('66948   501 ./zzsleep\n  700   501 fakename\n  701   501 /Applications/Slack.app/Contents/MacOS/Slack\n  702     0 /usr/sbin/cfprefsd\n  703     0 launchd-ish\n');
  const real = { 66948: '/private/tmp/x/zzsleep', 700: '/private/tmp/y/run', 701: '/private/tmp/z/notslack' };
  const { procs, unknown } = P.mergeProcs(ps, real);
  assert.deepEqual(procs.map((p) => [p.pid, p.exe, !!p.claimed]), [[66948, '/private/tmp/x/zzsleep', false], [700, '/private/tmp/y/run', false], [701, '/private/tmp/z/notslack', false], [702, '/usr/sbin/cfprefsd', true]]);
  assert.equal(unknown, 1, 'a name with no path and no lsof answer is counted, not judged');
  assert.equal(P.parsePsComm('  9   501 /Applications/My App \n')[0].exe, '/Applications/My App ', 'trailing spaces are part of the path');
});

// ---------- deferred review items ----------
test('minor: only listening on this machine is not "accepts connections from the network"', () => {
  assert.equal(mac(`${home}/.cache/.u/helper`, { listening: [] }).level, 'medium');
  assert.equal(P.listenersOf('p40\nn127.0.0.1:4444\nn[::1]:4445\np41\nn*:5555\nn192.168.1.9:6666\n')[40], undefined);
  assert.deepEqual(P.listenersOf('p40\nn127.0.0.1:4444\nn[::1]:4445\np41\nn*:5555\nn192.168.1.9:6666\n')[41], ['5555', '6666']);
  assert.deepEqual(P.listenersOfSs('LISTEN 0 4096 127.0.0.1:5432 0.0.0.0:* users:(("postgres",pid=9,fd=7))\nLISTEN 0 511 *:3000 *:* users:(("node",pid=12,fd=20))\nLISTEN 0 50 [::]:8080 [::]:* users:(("java",pid=14,fd=5))\n'), { 12: ['3000'], 14: ['8080'] });
});
