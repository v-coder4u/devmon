// The local token: every route but the page shell needs proof that the caller is you.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { loadServer, fakeSnapshot } = require('./helpers');
const A = require('../lib/auth.js');

const S = loadServer('http-auth');
S.setSnapshot(fakeSnapshot());
const token = fs.readFileSync(path.join(S.STATE_DIR, 'token'), 'utf8').trim();
const hookKey = fs.readFileSync(path.join(S.STATE_DIR, 'hook-key'), 'utf8').trim();
let port;
test.before(() => new Promise((r) => S.server.listen(0, '127.0.0.1', () => { port = S.server.address().port; r(); })));
test.after(() => S.server.close());

const req = (p, { method = 'GET', headers = {}, body } = {}) => new Promise((res, rej) => {
  const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { Host: `localhost:${port}`, ...(method === 'POST' ? { 'X-DevMon': '1', 'Content-Type': 'application/json' } : {}), ...headers } }, (x) => {
    let d = ''; x.on('data', (c) => { d += c; }); x.on('end', () => { x.body = d; try { x.json = JSON.parse(d); } catch {} res(x); });
  });
  r.on('error', rej); r.end(body === undefined ? (method === 'POST' ? '{}' : undefined) : JSON.stringify(body));
});
const signed = (key, p, method = 'GET') => ({ 'X-DevMon-Auth': A.sign(key, method, p) });

test('without proof every API route is locked; the page shell still loads', async () => {
  for (const p of ['/api/stats', '/api/config', '/api/security', '/api/events', '/api/security/incidents', '/api/sessions']) {
    const r = await req(p); assert.equal(r.statusCode, 401, p); assert.equal(r.json.locked, true);
  }
  assert.equal((await req('/api/kill', { method: 'POST', body: { pid: 1 } })).statusCode, 401);
  assert.equal((await req('/')).statusCode, 200);
  assert.equal((await req('/treemap.js')).statusCode, 200);
});

test('a request signed with the token gets in, and the answer proves it came from DevMon', async () => {
  const h = signed(token, '/api/stats');
  const r = await req('/api/stats', { headers: h });
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers['x-devmon-proof'], A.proof(token, A.nonceOf(h['X-DevMon-Auth'])));
  assert.equal((await req('/api/stats', { headers: h })).statusCode, 401, 'the same signature twice is refused');
});

test('the raw token works for curl; a wrong one does not', async () => {
  assert.equal((await req('/api/stats', { headers: { 'X-DevMon-Token': token } })).statusCode, 200);
  assert.equal((await req('/api/stats', { headers: { 'X-DevMon-Token': 'f'.repeat(64) } })).statusCode, 401);
});

test('the hook key opens only the three hook routes', async () => {
  const p = '/api/claude/statusline?pid=0';
  const r = await req(p, { headers: signed(hookKey, p) });
  assert.equal(r.statusCode, 200);
  assert.ok(r.headers['x-devmon-proof']);
  const pt = '/api/claude/pretool?pid=0&agent=claude';
  assert.equal((await req(pt, { method: 'POST', headers: signed(hookKey, pt, 'POST'), body: { tool_name: 'Bash', tool_input: { command: 'ls' } } })).statusCode, 200);
  assert.equal((await req('/api/stats', { headers: signed(hookKey, '/api/stats') })).statusCode, 401);
  assert.equal((await req('/api/kill', { method: 'POST', headers: signed(hookKey, '/api/kill', 'POST'), body: { pid: 1 } })).statusCode, 401);
});

test('a browser signs in with a one-time code and gets a private cookie', async () => {
  const c = await req('/api/login-code', { method: 'POST', headers: signed(token, '/api/login-code', 'POST') });
  assert.equal(c.statusCode, 200);
  const code = c.json.code;
  assert.match(code, /^[0-9a-f]{32}$/);
  const s = await req('/api/session', { method: 'POST', body: { code } });
  assert.equal(s.statusCode, 200);
  const cookie = String(s.headers['set-cookie']);
  assert.match(cookie, /^devmon_\d+=[0-9a-f]{64};/); // named after DevMon's configured port
  for (const attr of ['HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(cookie.includes(attr), attr);
  const jar = cookie.split(';')[0];
  assert.equal((await req('/api/stats', { headers: { Cookie: jar } })).statusCode, 200);
  assert.equal((await req('/api/session', { method: 'POST', body: { code } })).statusCode, 401, 'a code works once');
  assert.equal((await req('/api/stats', { headers: { Cookie: `${jar.split('=')[0]}=${'0'.repeat(64)}` } })).statusCode, 401);
});

test('pasting the key also signs a browser in', async () => {
  const s = await req('/api/session', { method: 'POST', body: { token } });
  assert.equal(s.statusCode, 200);
  assert.match(String(s.headers['set-cookie']), /^devmon_\d+=/);
});

test('getting a login code itself needs proof', async () => {
  assert.equal((await req('/api/login-code', { method: 'POST' })).statusCode, 401);
});

test('guessing at the session door is slowed down', async () => {
  let last;
  for (let i = 0; i < 12; i++) last = await req('/api/session', { method: 'POST', body: { token: 'e'.repeat(64) } });
  assert.equal(last.statusCode, 429);
  assert.equal((await req('/api/session', { method: 'POST', body: { token } })).statusCode, 429, 'even the right key waits a minute');
  S._authReset();
});

test('Host and cross-site checks still come first', async () => {
  assert.equal((await req('/api/stats', { headers: { Host: 'evil.example', 'X-DevMon-Token': token } })).statusCode, 403);
  assert.equal((await req('/api/stats', { headers: { 'Sec-Fetch-Site': 'cross-site', 'X-DevMon-Token': token } })).statusCode, 403);
});
