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
  assert.equal(go.ok, true, go.msg);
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
