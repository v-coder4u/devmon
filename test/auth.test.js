const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers');
const A = require('../lib/auth.js');

test('keys are created once, private to the user, and the hook key is derived', () => {
  const d = tempDir('auth');
  const k = A.ensureKeys(d);
  assert.match(k.token, /^[0-9a-f]{64}$/);
  assert.match(k.hookKey, /^[0-9a-f]{64}$/);
  assert.notEqual(k.hookKey, k.token);
  for (const f of ['token', 'hook-key']) assert.equal(fs.statSync(path.join(d, f)).mode & 0o777, 0o600, f);
  assert.deepEqual(A.ensureKeys(d), k, 'not replaced on the next start');
  fs.chmodSync(path.join(d, 'token'), 0o644);
  A.ensureKeys(d);
  assert.equal(fs.statSync(path.join(d, 'token')).mode & 0o777, 0o600, 'a loosened token file is locked again');
});

test('a key file that is a link is refused, never followed', () => {
  const d = tempDir('auth-link'), other = path.join(tempDir('auth-other'), 'x');
  fs.writeFileSync(other, 'a'.repeat(64));
  fs.symlinkSync(other, path.join(d, 'token'));
  assert.throws(() => A.ensureKeys(d));
});

test('a signed request is accepted once, within its time window, for its own method and path', () => {
  const key = 'ab'.repeat(32), seen = new Map(), now = 1_800_000_000_000;
  const h = A.sign(key, 'POST', '/api/kill?x=1', now);
  assert.ok(A.verify(key, h, 'POST', '/api/kill?x=1', now, seen));
  assert.ok(!A.verify(key, h, 'POST', '/api/kill?x=1', now, seen), 'replayed');
  const h2 = A.sign(key, 'POST', '/api/kill', now);
  assert.ok(!A.verify(key, h2, 'GET', '/api/kill', now, new Map()), 'other method');
  assert.ok(!A.verify(key, h2, 'POST', '/api/other', now, new Map()), 'other path');
  assert.ok(!A.verify('cd'.repeat(32), h2, 'POST', '/api/kill', now, new Map()), 'other key');
  assert.ok(!A.verify(key, A.sign(key, 'GET', '/', now - 121_000), 'GET', '/', now, new Map()), 'too old');
  assert.ok(!A.verify(key, A.sign(key, 'GET', '/', now + 121_000), 'GET', '/', now, new Map()), 'from the future');
  for (const bad of ['', 'v1', 'v2.1.2.3', `v1.${now / 1000}.zz.${'0'.repeat(64)}`, 'v1.x.y.z', null]) assert.ok(!A.verify(key, bad, 'GET', '/', now, new Map()), String(bad));
});

test('the nonce memory forgets old entries, so it cannot grow without limit', () => {
  const key = 'ab'.repeat(32), seen = new Map(), t0 = 1_800_000_000_000;
  for (let i = 0; i < 50; i++) A.verify(key, A.sign(key, 'GET', '/', t0), 'GET', '/', t0, seen);
  A.verify(key, A.sign(key, 'GET', '/', t0 + 600_000), 'GET', '/', t0 + 600_000, seen);
  assert.ok(seen.size <= 2, `${seen.size}`);
});

test('proofs depend on the key and the nonce', () => {
  const k1 = 'ab'.repeat(32), k2 = 'cd'.repeat(32);
  assert.notEqual(A.proof(k1, 'n1'), A.proof(k2, 'n1'));
  assert.notEqual(A.proof(k1, 'n1'), A.proof(k1, 'n2'));
  assert.equal(A.nonceOf(A.sign(k1, 'GET', '/', Date.now())).length, 32);
});

test('equal() compares in constant time and handles different lengths', () => {
  assert.ok(A.equal('abc', 'abc'));
  assert.ok(!A.equal('abc', 'abd'));
  assert.ok(!A.equal('abc', 'abcd'));
  assert.ok(!A.equal(undefined, 'a'));
});

test('a new key signs every browser out', () => {
  const d = tempDir('auth-rotate');
  A.ensureKeys(d);
  fs.writeFileSync(path.join(d, 'sessions.json'), '{}');
  A.ensureKeys(d);
  assert.ok(fs.existsSync(path.join(d, 'sessions.json')), 'the same key keeps sessions');
  fs.unlinkSync(path.join(d, 'token'));
  A.ensureKeys(d);
  assert.ok(!fs.existsSync(path.join(d, 'sessions.json')), 'a new key drops them');
});
