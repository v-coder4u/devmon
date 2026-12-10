// Security step 3 on the server: scanning made-up processes, Quit and Trust. ps, codesign, ports and kill are all
// replaced, so nothing real is read, signed-checked or stopped.
const test = require('node:test');
const assert = require('node:assert');
const { loadServer } = require('./helpers');

const server = loadServer('progscan');
const H = server._progHooks;
const home = process.env.DEVMON_SEC_HOME;
const ME = 501;
const SIGNED = 'Authority=Developer ID Application: Slack Technologies (BQR82RBBHL)\nTeamIdentifier=BQR82RBBHL';
let procs, kills, signs, mtime;
function setup(platform = 'darwin', list) {
  procs = list || [
    { pid: 10, uid: ME, exe: '/tmp/.x/agent' },
    { pid: 11, uid: ME, exe: '/tmp/.x/agent' },
    { pid: 20, uid: ME, exe: '/Applications/Slack.app/Contents/MacOS/Slack' },
    { pid: 30, uid: 0, exe: '/Library/Application Support/Evil/evild' },
    { pid: 40, uid: ME, exe: `${home}/.cache/.u/helper` },
    { pid: 50, uid: 0, exe: '/usr/libexec/trustd' },
  ];
  kills = []; signs = []; mtime = 1000;
  Object.assign(H, {
    platform, uid: () => ME,
    list: async () => procs.map((p) => ({ ...p })),
    exeOf: async (pid) => procs.find((p) => p.pid === pid) || null,
    codesign: async (f) => { signs.push(f); return f.includes('Slack') ? SIGNED : `${f}: code object is not signed at all`; },
    ports: async () => ({ 40: ['4444'] }),
    stat: () => ({ size: 100, mtimeMs: mtime }),
    kill: (pid, sig) => kills.push([pid, sig]),
    protectedPids: async () => new Set(),
  });
  server._sysHooks.read = async () => ({}); // never the real status commands
  server.clearPrograms();
}
const byExe = (v, end) => v.programs.items.find((i) => i.exe.endsWith(end));

test('scan flags what looks wrong, groups pids by program, and checks each signature once', async () => {
  setup();
  const a = server.programsScan(), b = server.programsScan();
  assert.strictEqual(a, b, 'a scan already running is shared');
  const v = await a;
  assert.deepEqual(byExe(v, '/agent').pids, [10, 11]);
  assert.equal(byExe(v, '/agent').level, 'high');
  assert.equal(byExe(v, '/evild').level, 'medium');
  assert.equal(byExe(v, '/helper').level, 'high', 'hidden folder + listening on 4444');
  assert.ok(!byExe(v, 'Slack') && !byExe(v, 'trustd'));
  assert.equal(v.programs.fine, 2);
  assert.deepEqual(signs.sort(), ['/Applications/Slack.app/Contents/MacOS/Slack', '/Library/Application Support/Evil/evild', '/tmp/.x/agent'], 'only outside home and the OS (never trustd, never the home folder), once each though two pids run /tmp/.x/agent');
});

test('Quit stops your own program, after checking each pid still runs it', async () => {
  setup();
  const v = await server.programsScan();
  procs = procs.map((p) => (p.pid === 11 ? { ...p, exe: '/usr/bin/vim' } : p)); // pid 11 was reused meanwhile
  const r = await server.quitProgram(byExe(v, '/agent').id);
  assert.equal(r.ok, true, r.msg);
  assert.deepEqual(kills, [[10, 'SIGTERM']]);
});

test("Quit refuses another user's program and shows the command", async () => {
  setup();
  const v = await server.programsScan();
  const r = await server.quitProgram(byExe(v, '/evild').id);
  assert.equal(r.ok, false); assert.match(r.msg, /sudo kill 30/);
  assert.deepEqual(kills, []);
  assert.equal(byExe(v, '/evild').mine, false);
});

test('Quit refuses ids it did not produce, and programs that already stopped', async () => {
  setup();
  const v = await server.programsScan();
  assert.equal((await server.quitProgram('0'.repeat(40))).ok, false);
  procs = procs.filter((p) => p.pid !== 10 && p.pid !== 11);
  const r = await server.quitProgram(byExe(v, '/agent').id);
  assert.equal(r.ok, false); assert.match(r.msg, /no longer running/);
  assert.deepEqual(kills, []);
});

test('Trust lasts until the program file changes', async (t) => {
  setup();
  let v = await server.programsScan();
  assert.equal((await server.trustItem(byExe(v, '/evild').id)).ok, true);
  t.after(() => { server.getConfig().securityTrust = []; });
  server.clearPrograms(); v = await server.programsScan();
  assert.equal(byExe(v, '/evild').trusted, true);
  mtime = 2000; // updated
  server.clearPrograms(); v = await server.programsScan();
  assert.equal(byExe(v, '/evild').trusted, false);
});

test('Linux: a program whose file was deleted, and no codesign', async () => {
  setup('linux', [{ pid: 7, uid: ME, exe: '/home/me/bin/sync', deleted: true }, { pid: 8, uid: 0, exe: '/usr/sbin/sshd' }]);
  const v = await server.programsScan();
  assert.equal(v.programs.items.length, 1);
  assert.equal(v.programs.items[0].level, 'medium'); assert.match(v.programs.items[0].reasons.join(), /deleted/);
  assert.deepEqual(signs, []);
});

test('the Scan route runs both scans and the view carries programs', async () => {
  setup();
  await server.securityScanAll();
  const v = server.securityView();
  assert.ok(Array.isArray(v.items) && Array.isArray(v.programs.items));
});

test('review: Quit never stops DevMon or the programs that started it', async () => {
  setup();
  H.protectedPids = async () => new Set([10]);
  const v = await server.programsScan();
  const r = await server.quitProgram(byExe(v, '/agent').id);
  assert.deepEqual(kills, [[11, 'SIGTERM']]);
  assert.match(r.msg, /DevMon/);
  H.protectedPids = async () => new Set([10, 11]);
  server.clearPrograms(); const v2 = await server.programsScan();
  const r2 = await server.quitProgram(byExe(v2, '/agent').id);
  assert.equal(r2.ok, false); assert.match(r2.msg, /DevMon/);
});

test('review: the view says what could not be checked', async () => {
  setup('linux', [{ pid: 7, uid: ME, exe: '/home/me/bin/x' }]);
  assert.match((await server.programsScan()).programs.note, /only your own/i);
  setup('darwin');
  assert.match((await server.programsScan()).programs.note, /report/);
});

test('minor: a program run by you and by another user can still be quit for your copies', async () => {
  setup('darwin', [{ pid: 60, uid: ME, exe: '/tmp/.x/shared' }, { pid: 61, uid: 0, exe: '/tmp/.x/shared' }]);
  const v = await server.programsScan();
  const it = byExe(v, '/shared');
  assert.deepEqual([it.myPids, it.otherPids], [[60], [61]]);
  const r = await server.quitProgram(it.id);
  assert.equal(r.ok, true); assert.deepEqual(kills, [[60, 'SIGTERM']]); assert.match(r.msg, /sudo kill 61/);
});

// ---------- security step 5: system protection, through the server ----------
test('system protection: read through hooks, part of every Scan, and Open Settings only from the fixed table', async () => {
  setup();
  const S = server._sysHooks;
  S.platform = 'darwin';
  S.read = async () => ({ firewall: 'Firewall is disabled. (State = 0)', filevault: 'FileVault is On.', gatekeeper: 'assessments enabled', sip: 'System Integrity Protection status: enabled.',
    updates: { AutomaticCheckEnabled: null, AutomaticDownload: '1', CriticalUpdateInstall: '1', ConfigDataInstall: '1' }, netstat: 'tcp4 0 0 *.22 *.* LISTEN\n' });
  const opened = []; S.open = async (url) => { opened.push(url); return { ok: true, out: '', err: '' }; };
  await server.securityScanAll();
  const sys = server.securityView().system;
  assert.equal(sys.items.find((c) => c.id === 'firewall').state, 'off');
  assert.equal(sys.items.find((c) => c.id === 'remote-login').state, 'info');
  assert.equal(sys.toLookAt, 1);
  assert.equal((await server.openSettings('firewall')).ok, true);
  assert.deepEqual(opened, ['x-apple.systempreferences:com.apple.Network-Settings.extension']);
  assert.equal((await server.openSettings('sip')).ok, false, 'Recovery only');
  assert.equal((await server.openSettings('x-apple.systempreferences:evil')).ok, false);
  assert.equal(opened.length, 1);
});

test('review: Linux without firewalld installed is "couldn\'t check", not "off"', async () => {
  setup();
  const S = server._sysHooks;
  S.platform = 'linux';
  const r = await S.readLinuxFirewalld(async (cmd, args) => (args.includes('LoadState') ? { ok: true, out: 'not-found\n', err: '' } : { ok: false, out: 'inactive\n', err: '' }));
  assert.equal(r, null);
  const r2 = await S.readLinuxFirewalld(async (cmd, args) => (args.includes('LoadState') ? { ok: true, out: 'loaded\n', err: '' } : { ok: false, out: 'inactive\n', err: '' }));
  assert.equal(r2, 'inactive');
  S.platform = 'darwin';
});

test('leftover: a re-check that fails keeps the last result and says so', async () => {
  setup();
  const S = server._sysHooks, read = S.read;
  S.platform = 'darwin';
  S.read = async () => ({ firewall: 'Firewall is enabled. (State = 1)', filevault: 'FileVault is On.', gatekeeper: 'assessments enabled', sip: 'System Integrity Protection status: enabled.', updates: {}, netstat: '' });
  await server.systemProtection();
  S.read = async () => { throw new Error('fdesetup hung'); };
  await server.systemProtection().catch(() => {});
  const v = server.securityView().system;
  assert.equal(v.items.find((c) => c.id === 'firewall').state, 'on', 'the last result stays');
  assert.match(v.error, /fdesetup hung/);
  S.read = read;
});
