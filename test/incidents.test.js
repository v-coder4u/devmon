const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers.js');
const INC = require('../lib/security/incidents.js');

const file = () => path.join(tempDir('inc'), 'incidents.jsonl');

test('incidents are appended with an id, a time and a hash chain', () => {
  const f = file();
  const a = INC.add(f, { category: 'malware', severity: 'high', path: '/x', rule: 'r1', evidence: ['e'] });
  const b = INC.add(f, { category: 'agent', severity: 'medium', rule: 'secrets' });
  assert.match(a.id, /^inc-[0-9a-f]{12}$/);
  assert.strictEqual(b.prev, a.hash);
  assert.deepStrictEqual(INC.verify(f), { ok: true, entries: 2 });
});

test('status changes are new entries; the list shows the latest status', () => {
  const f = file();
  const a = INC.add(f, { category: 'malware', severity: 'high', path: '/x', rule: 'r1' });
  INC.setStatus(f, a.id, 'false-positive', 'my own build tool');
  const [it] = INC.list(f);
  assert.strictEqual(it.status, 'false-positive');
  assert.strictEqual(it.reason, 'my own build tool');
  assert.strictEqual(it.history.length, 1);
  assert.strictEqual(fs.readFileSync(f, 'utf8').trim().split('\n').length, 2);
});

test('an unknown status or incident is refused', () => {
  const f = file();
  const a = INC.add(f, { category: 'malware', severity: 'low' });
  assert.throws(() => INC.setStatus(f, a.id, 'deleted-forever'));
  assert.throws(() => INC.setStatus(f, 'inc-000000000000', 'reviewed'));
});

test('an edited, removed or reordered line breaks the chain and says where', () => {
  const f = file();
  for (let i = 0; i < 4; i++) INC.add(f, { category: 'malware', severity: 'low', path: `/f${i}` });
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n');
  fs.writeFileSync(f, lines.map((l, i) => (i === 2 ? l.replace('/f2', '/zz') : l)).join('\n') + '\n');
  assert.deepStrictEqual(INC.verify(f), { ok: false, entries: 4, brokenAt: 3 });
  fs.writeFileSync(f, [lines[0], lines[2], lines[3]].join('\n') + '\n');
  assert.strictEqual(INC.verify(f).brokenAt, 2);
});

test('a truncated last line is reported, and the log keeps working', () => {
  const f = file();
  INC.add(f, { category: 'malware', severity: 'low' });
  fs.appendFileSync(f, '{"broken":');
  assert.strictEqual(INC.verify(f).incomplete, 1, 'a crash mid-write, not tampering');
  INC.add(f, { category: 'malware', severity: 'low' }); // does not throw
  assert.strictEqual(INC.list(f).length, 2);
});

test('the log file is private to the user', () => {
  const f = file();
  INC.add(f, { category: 'malware', severity: 'low' });
  assert.strictEqual(fs.statSync(f).mode & 0o077, 0);
});

test('fields are limited, so a huge path or evidence list cannot bloat the log', () => {
  const f = file();
  const a = INC.add(f, { category: 'malware', severity: 'low', path: 'x'.repeat(10000), evidence: Array(500).fill('e'.repeat(1000)) });
  assert.ok(a.path.length <= 1024);
  assert.ok(a.evidence.length <= 20 && a.evidence.every((e) => e.length <= 300));
  assert.throws(() => INC.add(f, { category: 'malware', severity: 'apocalyptic' }));
});

test('a line cut short by a crash, chained over by the next entry, is an incomplete write, not tampering', () => {
  const f = file();
  INC.add(f, { category: 'malware', severity: 'low' });
  fs.appendFileSync(f, '{"type":"incident","id":"inc-');
  INC.add(f, { category: 'malware', severity: 'low' });
  const v = INC.verify(f);
  assert.strictEqual(v.ok, true);
  assert.strictEqual(v.incomplete, 1);
});

test('removing the newest lines is noticed', () => {
  const f = file();
  for (let i = 0; i < 3; i++) INC.add(f, { category: 'malware', severity: 'low' });
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n');
  fs.writeFileSync(f, lines.slice(0, 2).join('\n') + '\n');
  const v = INC.verify(f);
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.truncated, true);
});
