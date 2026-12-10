// Smarter step 3 on the server: Start and profiles ask first when memory would get tight; the agent guard asks
// Claude before a heavy command that would tip memory over.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loadServer, tempDir } = require('./helpers');

const proj = tempDir('before-proj'), MB = 2 ** 20, GB = 2 ** 30;
const m = loadServer('before', { services: [
  { id: 'api', name: 'shop-api', cmd: 'true', cwd: proj, port: 45991, capMb: 1024, kind: 'node' },
  { id: 'web', name: 'shop-web', cmd: 'true', cwd: proj, port: 45992, capMb: 1024, kind: 'node' },
], profiles: [{ id: 'p1', name: 'API only', services: ['api'] }] });
const T = () => m.getConfig().thresholds;
// starting is recorded, never done: CI's Linux has no /bin/zsh, and tests must not start processes
const started = []; m._startHooks.spawn = (cmd, args) => { started.push(args[1]); return { pid: 2 ** 22 + started.length, unref() {} }; };
m._startHooks.ports = async () => ({});
// a Mac with 8 GB, freePct free, shop-web running at webMb
const snapWith = (freePct, webMb = 900) => ({
  t: Date.now(), mem: { total: 8 * GB, used: 8 * GB * (1 - freePct / 100), freePct }, forecast: { minutesLeft: null, availSlopeMbMin: 0 },
  claude: [], groups: [], orphans: [], detected: [], leaks: [],
  services: [{ id: 'api', name: 'shop-api', running: false, rss: 0, pids: [] }, { id: 'web', name: 'shop-web', running: webMb > 0, rss: webMb * MB, pids: [] }],
});

test('Start asks first when the server would make memory tight, and starts when told to', async () => {
  const tight = T().warnFreePct + 3; // a little above tight now; a 1 GB server tips it under
  m.setSnapshot(snapWith(tight));
  const r = await m.startService('api');
  assert.equal(r.ok, false); assert.ok(r.confirm, JSON.stringify(r));
  assert.match(r.confirm.text, /shop-api/); assert.deepEqual(r.confirm.stop.map((x) => x.id), ['web']);
  const go = await m.startService('api', { force: true });
  assert.equal(go.ok, true, go.msg); assert.equal(started.length, 1, 'started once, after the answer');
});

test('Start goes ahead without asking when there is room', async () => {
  m.setSnapshot(snapWith(70));
  const r = await m.startService('web', {});
  assert.equal(r.ok, true); assert.ok(!r.confirm);
});

test('a profile asks first too, counting what it stops', async () => {
  m.setSnapshot(snapWith(T().warnFreePct + 3, 0));
  const r = await m.applyProfile('p1');
  assert.equal(r.ok, false); assert.ok(r.confirm);
});

test("Claude is asked before a heavy command that would tip memory over; other agents aren't blocked while memory is fine", () => {
  // comfortably above tight (the existing "memory is low" rule doesn't fire), but a 2.5 GB build tips it under
  m.setSnapshot(snapWith(T().warnFreePct + 8, 0));
  const body = { tool_name: 'Bash', tool_input: { command: 'npm run build' }, cwd: proj };
  const c = m.preToolDecision(body, 0, 'claude');
  assert.equal(c?.hookSpecificOutput?.permissionDecision, 'ask', JSON.stringify(c));
  assert.match(c.hookSpecificOutput.permissionDecisionReason, /would leave/);
  assert.equal(m.preToolDecision(body, 0, 'codex'), null);
  m.setSnapshot(snapWith(70, 0));
  assert.equal(m.preToolDecision(body, 0, 'claude'), null, 'plenty free: nothing to ask');
});

// ---------- final review ----------
test('review: Restart never asks (its own memory comes back); it stops and starts again', async () => {
  const s = snapWith(30, 1500); s.services.find((x) => x.id === 'web').running = true;
  m.setSnapshot(s);
  const plan = m.startPlan(['web'], ['web']);
  assert.ok(!plan || plan.level === 'ok' || plan.afterPct > 20, 'a restart frees what it starts');
  const r = await m.restartService('web');
  assert.ok(!r.confirm, JSON.stringify(r));
});

test("review: a profile never offers to stop its own servers", async () => {
  m.getConfig().profiles = [{ id: 'p2', name: 'Both', services: ['api', 'web'] }];
  const s = snapWith(T().warnFreePct + 3, 1500); m.setSnapshot(s);
  const r = await m.applyProfile('p2');
  if (r.confirm) assert.ok(!r.confirm.stop.some((x) => x.id === 'web'), JSON.stringify(r.confirm.stop));
});

test('review: Start on a server already running answers "already running", without asking', async () => {
  m.setSnapshot(snapWith(T().warnFreePct + 1));
  const was = m._startHooks.ports; m._startHooks.ports = async () => ({ 1: ['45991'] });
  const r = await m.startService('api', {}); m._startHooks.ports = was;
  assert.ok(!r.confirm); assert.match(r.msg, /already running/);
});

test('review: waiting for a stop never re-runs the whole sample', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  const fn = src.slice(src.indexOf('async function stopFirst'), src.indexOf('async function startService'));
  assert.doesNotMatch(fn, /\bsample\(/);
});

test('review: Claude is asked only when a build would make memory critical, and not again for a while', () => {
  const crit = T().criticalFreePct, body = (c) => ({ tool_name: 'Bash', tool_input: { command: c }, cwd: proj });
  m.resetAsked(); // the earlier test asked about the same build here
  // 8 GB, enough free that a 2.5 GB build leaves more than critical: no question
  m.setSnapshot(snapWith(crit + 40, 0));
  assert.equal(m.preToolDecision(body('npm run build'), 0, 'claude'), null);
  // a 2.5 GB build that would leave less than critical: asked once, then quiet for the same thing in the same folder
  m.setSnapshot(snapWith(T().warnFreePct + 8, 0));
  assert.equal(m.preToolDecision(body('npm run build'), 0, 'claude')?.hookSpecificOutput?.permissionDecision, 'ask');
  assert.equal(m.preToolDecision(body('npm run build'), 0, 'claude'), null, 'asked a moment ago');
  const r = m.preToolDecision(body('npm run build'), 0, 'claude');
  assert.equal(r, null);
});

test('review: unknown free memory never says "-1% free"', () => {
  m.resetAsked && m.resetAsked();
  const s = snapWith(30, 0); s.mem.freePct = -1; s.mem.used = 8 * GB * 0.75; m.setSnapshot(s);
  const r = m.preToolDecision({ tool_name: 'Bash', tool_input: { command: 'npm run build' }, cwd: proj + '/x' }, 0, 'claude');
  if (r) assert.doesNotMatch(JSON.stringify(r), /-1% free/);
});
