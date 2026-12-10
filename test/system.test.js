// Security step 5: reading system protection from real command output (made-up readings, real formats).
const test = require('node:test');
const assert = require('node:assert');
const Y = require('../lib/security/system.js');

const MAC_OK = {
  firewall: 'Firewall is enabled. (State = 1)', filevault: 'FileVault is On.', gatekeeper: 'assessments enabled',
  sip: 'System Integrity Protection status: enabled.', updates: { AutomaticCheckEnabled: null, AutomaticDownload: '1', CriticalUpdateInstall: '1', ConfigDataInstall: '1' },
  netstat: 'tcp4       0      0  127.0.0.1.7777         *.*                    LISTEN\ntcp46      0      0  *.3000                 *.*                    LISTEN\n',
};
const state = (list, id) => list.find((c) => c.id === id).state;

test('a well-protected Mac', () => {
  const l = Y.judgeMac(MAC_OK);
  for (const id of ['firewall', 'filevault', 'gatekeeper', 'sip', 'security-updates', 'software-updates']) assert.equal(state(l, id), 'on', id);
  assert.ok(!l.some((c) => c.state === 'info'), 'no sharing on');
  assert.ok(l.every((c) => c.name && c.why && c.how));
});

test('what is off is off, with a way to turn it on', () => {
  const l = Y.judgeMac({ ...MAC_OK, firewall: 'Firewall is disabled. (State = 0)', filevault: 'FileVault is Off.', gatekeeper: 'assessments disabled',
    sip: 'System Integrity Protection status: disabled.', updates: { ...MAC_OK.updates, ConfigDataInstall: '0', AutomaticDownload: '0' } });
  for (const id of ['firewall', 'filevault', 'gatekeeper', 'sip', 'security-updates', 'software-updates']) assert.equal(state(l, id), 'off', id);
  assert.match(l.find((c) => c.id === 'firewall').url, /^x-apple\.systempreferences:/);
  assert.equal(l.find((c) => c.id === 'sip').url, undefined, 'SIP: Recovery, not a settings page');
  assert.match(l.find((c) => c.id === 'sip').how, /Recovery/);
  assert.equal(state(Y.judgeMac({ ...MAC_OK, firewall: 'Firewall is blocking all non-essential incoming connections. (State = 2)' }), 'firewall'), 'on');
});

test("output DevMon doesn't recognise is 'couldn't check', never 'on'", () => {
  const l = Y.judgeMac({ firewall: '', filevault: 'Error: x', gatekeeper: null, sip: 'csrutil: command not found', updates: null, netstat: '' });
  for (const id of ['firewall', 'filevault', 'gatekeeper', 'sip']) assert.equal(state(l, id), 'unknown', id);
  assert.equal(state(l, 'security-updates'), 'unknown');
});

test('sharing that is on is worth knowing, not wrong', () => {
  const l = Y.judgeMac({ ...MAC_OK, netstat: 'tcp4  0 0  *.22   *.*  LISTEN\ntcp6  0 0  *.5900  *.*  LISTEN\ntcp4  0 0  *.445  *.*  LISTEN\ntcp4 0 0 192.168.1.4.22 10.0.0.2.5555 ESTABLISHED\n' });
  assert.deepEqual(l.filter((c) => c.state === 'info').map((c) => c.id), ['remote-login', 'screen-sharing', 'file-sharing']);
  assert.equal(Y.toLookAt(l), 0);
  assert.equal(Y.toLookAt(Y.judgeMac({ ...MAC_OK, firewall: 'Firewall is disabled. (State = 0)' })), 1);
});

test('Linux', () => {
  const ok = { lsblk: 'disk\ncrypt\nlvm\n', ufw: 'ENABLED=yes\nLOGLEVEL=low\n', firewalld: null, apt: 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n', dnf: null, ss: 'LISTEN 0 128 127.0.0.1:631 0.0.0.0:*\n' };
  let l = Y.judgeLinux(ok);
  for (const id of ['encryption', 'firewall', 'auto-updates']) assert.equal(state(l, id), 'on', id);
  l = Y.judgeLinux({ ...ok, lsblk: 'disk\npart\n', ufw: 'ENABLED=no\n', apt: 'APT::Periodic::Unattended-Upgrade "0";\n', ss: 'LISTEN 0 128 0.0.0.0:22 0.0.0.0:*\n' });
  for (const id of ['encryption', 'firewall', 'auto-updates']) assert.equal(state(l, id), 'off', id);
  assert.equal(state(l, 'remote-login'), 'info');
  l = Y.judgeLinux({ lsblk: null, ufw: null, firewalld: 'active', apt: null, dnf: 'enabled', ss: '' });
  assert.deepEqual([state(l, 'encryption'), state(l, 'firewall'), state(l, 'auto-updates')], ['unknown', 'on', 'on']);
  l = Y.judgeLinux({ lsblk: null, ufw: null, firewalld: 'inactive', apt: null, dnf: null, ss: '' });
  assert.deepEqual([state(l, 'firewall'), state(l, 'auto-updates')], ['off', 'unknown'], 'firewalld installed but stopped is off; nothing found is unknown');
  assert.equal(state(Y.judgeLinux({ ufw: null, firewalld: null }), 'firewall'), 'unknown');
});

test('settings links come from a fixed table', () => {
  assert.match(Y.settingsUrl('filevault'), /^x-apple\.systempreferences:/);
  assert.equal(Y.settingsUrl('sip'), null);
  assert.equal(Y.settingsUrl('javascript:alert(1)'), null);
});

// ---------- final review ----------
test('review: SIP with a custom configuration is not "on"', () => {
  const sip = 'System Integrity Protection status: enabled (Custom Configuration).\n\nConfiguration:\n\tApple Internal: disabled\n\tFilesystem Protections: disabled\n';
  assert.equal(state(Y.judgeMac({ ...MAC_OK, sip }), 'sip'), 'off');
  assert.match(Y.judgeMac({ ...MAC_OK, sip }).find((c) => c.id === 'sip').why, /partly/);
});

test('review: only the real "on" sentences count', () => {
  assert.equal(state(Y.judgeMac({ ...MAC_OK, firewall: 'socketfilterfw: firewall management is not enabled for this user' }), 'firewall'), 'unknown');
  assert.equal(state(Y.judgeMac({ ...MAC_OK, updates: { ...MAC_OK.updates, ConfigDataInstall: Y.READ_FAILED } }), 'security-updates'), 'unknown', 'a failed read is not "on"');
});

test('review: listening on this machine only is not sharing', () => {
  const l = Y.judgeMac({ ...MAC_OK, netstat: 'tcp4 0 0 127.0.0.1.5900 *.* LISTEN\ntcp6 0 0 ::1.22 *.* LISTEN\n' });
  assert.ok(!l.some((c) => c.state === 'info'));
  assert.ok(!Y.judgeLinux({ ss: 'LISTEN 0 128 127.0.0.1:22 0.0.0.0:*\n' }).some((c) => c.state === 'info'));
});

test('review: Linux rows never carry a macOS settings link', () => {
  const l = Y.judgeLinux({ ufw: 'ENABLED=no\n', ss: 'LISTEN 0 128 0.0.0.0:22 0.0.0.0:*\n' });
  assert.ok(l.every((c) => !c.url), JSON.stringify(l.map((c) => c.url)));
});

// ---------- leftovers ----------
test('update settings your organisation manages win, and say who to ask', () => {
  const local = { AutomaticCheckEnabled: '1', AutomaticDownload: '1', CriticalUpdateInstall: '1', ConfigDataInstall: '1' };
  const r = Y.mergeUpdates({ ConfigDataInstall: '0' }, local);
  assert.equal(r.updates.ConfigDataInstall, '0'); assert.deepEqual(r.updatesManaged, ['ConfigDataInstall']);
  const l = Y.judgeMac({ ...MAC_OK, ...r });
  assert.equal(state(l, 'security-updates'), 'off');
  assert.match(l.find((c) => c.id === 'security-updates').how, /organisation|IT/);
  assert.doesNotMatch(l.find((c) => c.id === 'software-updates').how || '', /organisation/);
  assert.deepEqual(Y.mergeUpdates(null, local), { updates: local, updatesManaged: [] });
});
