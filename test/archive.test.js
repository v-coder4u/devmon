const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const A = require('../lib/scan/archive.js');
const { zip, tar } = require('./scan-fixtures.js');

const LIM = { maxMember: 1 << 20, maxTotal: 4 << 20, maxRatio: 100, maxMembers: 50 };

test('zip members are listed and read', () => {
  const r = A.unpack('zip', zip([{ name: 'a.txt', data: 'hello' }, { name: 'b/c.sh', data: '#!/bin/sh\n', store: true }]), LIM);
  assert.deepStrictEqual(r.members.map((m) => [m.name, String(m.data)]), [['a.txt', 'hello'], ['b/c.sh', '#!/bin/sh\n']]);
  assert.deepStrictEqual(r.problems, []);
});

test('tar and gzip', () => {
  const t = tar([{ name: 'x/run.sh', data: 'echo hi' }, { name: 'x/', type: '5' }]);
  assert.deepStrictEqual(A.unpack('tar', t, LIM).members.map((m) => m.name), ['x/run.sh']);
  const g = A.unpack('gzip', zlib.gzipSync(t), LIM);
  assert.strictEqual(g.members.length, 1);
  assert.strictEqual(g.members[0].name, '(gzip contents)');
});

test('a zip bomb is stopped by the size and ratio limits, not unpacked', () => {
  const r = A.unpack('zip', zip([{ name: 'big', data: Buffer.alloc(3 << 20) }]), LIM);
  assert.strictEqual(r.members.length, 0);
  assert.match(r.problems.join(), /bomb|too big/);
});

test('a member that lies about its size cannot unpack past the limit', () => {
  const r = A.unpack('zip', zip([{ name: 'liar', data: Buffer.alloc(2 << 20), fakeSize: 10 }]), LIM);
  assert.strictEqual(r.members.length, 0);
  assert.ok(r.problems.length);
});

test('gzip bombs stop at the total limit', () => {
  const r = A.unpack('gzip', zlib.gzipSync(Buffer.alloc(8 << 20)), LIM);
  assert.strictEqual(r.members.length, 0);
  assert.match(r.problems.join(), /bomb|too big/);
});

test('names that climb out of the folder, absolute names and links are reported', () => {
  const r = A.unpack('zip', zip([{ name: '../../.zshrc', data: 'x' }, { name: '/etc/passwd', data: 'y' }, { name: 'ok', data: 'z' }]), LIM);
  assert.deepStrictEqual(r.escapes.sort(), ['../../.zshrc'], 'absolute names (build tools store them) are not an escape');
  const t = A.unpack('tar', tar([{ name: 'link', type: '2', link: '/Users/me/.ssh/id_rsa' }]), LIM);
  assert.deepStrictEqual(t.links, [{ name: 'link', target: '/Users/me/.ssh/id_rsa' }]);
});

test('too many members stops listing', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ name: `f${i}`, data: 'x' }));
  const r = A.unpack('zip', zip(many), LIM);
  assert.ok(r.members.length <= LIM.maxMembers);
  assert.match(r.problems.join(), /members/);
});

test('encrypted members are listed but not read', () => {
  const r = A.unpack('zip', zip([{ name: 'secret.app', data: 'x', encrypted: true }]), LIM);
  assert.deepStrictEqual(r.encrypted, ['secret.app']);
  assert.strictEqual(r.members.length, 0);
});

test('malformed archives give problems, never exceptions', () => {
  for (const [t, b] of [['zip', Buffer.from('PK\x03\x04garbage')], ['zip', zip([{ name: 'a', data: 'b' }]).subarray(0, 40)], ['tar', Buffer.alloc(700, 1)], ['gzip', Buffer.from([0x1f, 0x8b, 8, 0, 1, 2])]]) {
    const r = A.unpack(t, b, LIM);
    assert.ok(Array.isArray(r.members));
    assert.ok(r.problems.length, t);
  }
});

const { cpio, xar } = require('./scan-fixtures.js');

test('cpio (odc) members are read; links are listed', () => {
  const r = A.unpack('cpio', cpio([{ name: './postinstall', data: '#!/bin/sh\necho hi\n' }, { name: './k', link: '/Users/me/.ssh/id_rsa' }, { name: './d', dir: true }]), LIM);
  assert.deepStrictEqual(r.members.map((m) => [m.name, String(m.data)]), [['./postinstall', '#!/bin/sh\necho hi\n']]);
  assert.deepStrictEqual(r.links, [{ name: './k', target: '/Users/me/.ssh/id_rsa' }]);
});

test('a xar package is read through its table of contents, nested folders included', () => {
  const pkg = xar([{ path: 'Distribution', data: '<installer-gui-script/>' }, { path: 'app.pkg/Scripts', data: 'scripts-here', gzip: true }, { path: 'app.pkg/Bom', data: 'x' }]);
  const r = A.unpack('xar', pkg, LIM);
  assert.deepStrictEqual(r.members.map((m) => [m.name, String(m.data)]).sort(), [['Distribution', '<installer-gui-script/>'], ['app.pkg/Bom', 'x'], ['app.pkg/Scripts', 'scripts-here']]);
  assert.deepStrictEqual(r.problems, []);
});

test('a damaged xar gives a problem, not an exception', () => {
  const pkg = xar([{ path: 'a', data: 'b' }]);
  assert.ok(A.unpack('xar', pkg.subarray(0, 30), LIM).problems.length);
  assert.ok(A.unpack('xar', Buffer.from('xar!\0\x1c\0\x01' + '\xff'.repeat(20), 'latin1'), LIM).problems.length);
});

test('a big but ordinary member is "too big", not a bomb', () => {
  const big = require('crypto').randomBytes(2 << 20); // random data barely compresses
  const r = A.unpack('zip', zip([{ name: 'big.bin', data: big }]), LIM);
  assert.ok(r.problems.some((p) => /too big/.test(p)));
  assert.ok(!r.problems.some((p) => /bomb/.test(p)));
});

test('inflating that fails still counts against the total, so repeated oversized members stop early', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ name: `m${i}`, data: Buffer.alloc(2 << 20), fakeSize: 10 }));
  const r = A.unpack('zip', zip(many), LIM);
  assert.ok(r.problems.length < 10, `${r.problems.length} problems`);
  assert.match(r.problems.join(), /too big to unpack in full/);
});
