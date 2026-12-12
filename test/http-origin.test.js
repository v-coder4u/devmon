// Requests a browser makes on behalf of other sites (or another localhost port) must not reach DevMon:
// a GET can't be read cross-origin, but it still runs (notification routing, scans, osascript).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { loadServer, fakeSnapshot } = require('./helpers');

const S = loadServer('http-origin');
S.setSnapshot(fakeSnapshot());
let port;
test.before(() => new Promise((r) => S.server.listen(0, '127.0.0.1', () => { port = S.server.address().port; r(); })));
test.after(() => S.server.close());

const req = (p, headers = {}, method = 'GET') => new Promise((res, rej) => {
  const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { Host: `localhost:${port}`, ...headers } }, (x) => { x.resume(); x.on('end', () => res(x)); });
  r.on('error', rej); r.end();
});
const site = (s, dest = 'empty', mode = 'no-cors') => ({ 'Sec-Fetch-Site': s, 'Sec-Fetch-Dest': dest, 'Sec-Fetch-Mode': mode });

test('a cross-site page cannot reach the API with a simple GET', async () => {
  assert.equal((await req('/api/stats?client=bar&notify=granted', site('cross-site', 'image'))).statusCode, 403);
  assert.equal((await req('/api/events', site('cross-site', 'script'))).statusCode, 403);
  assert.equal((await req('/api/log?id=x', site('cross-site', 'script'))).statusCode, 403);
});

test('a page on another localhost port (same-site) cannot reach the API either', async () => {
  assert.equal((await req('/api/stats?client=bar&notify=granted', site('same-site', 'empty', 'no-cors'))).statusCode, 403);
  assert.equal((await req('/api/config', site('same-site', 'empty', 'cors'))).statusCode, 403);
});

test('the dashboard cannot be framed by another site (clickjacking)', async () => {
  assert.equal((await req('/', site('cross-site', 'iframe', 'navigate'))).statusCode, 403);
  const r = await req('/', site('same-origin', 'document', 'navigate'));
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.match(r.headers['content-security-policy'] || '', /frame-ancestors 'none'/);
});

test('following a link to the dashboard from another site still opens it', async () => {
  assert.equal((await req('/', site('cross-site', 'document', 'navigate'))).statusCode, 200);
  assert.equal((await req('/', site('same-site', 'document', 'navigate'))).statusCode, 200); // the page after a port change
});

test('the page itself, typed URLs and non-browser clients still work', async () => {
  const key = { 'X-DevMon-Token': S.KEYS.token }; // past the origin checks, the API also wants DevMon's key (test/http-auth.test.js)
  assert.equal((await req('/api/stats', { ...site('same-origin', 'empty', 'cors'), ...key })).statusCode, 200);
  assert.equal((await req('/api/config', { ...site('none', 'document', 'navigate'), ...key })).statusCode, 200);
  assert.equal((await req('/api/stats?client=bar&notify=granted', key)).statusCode, 200); // menu bar, curl, hooks: no Sec-Fetch headers
  assert.equal((await req('/treemap.js', site('same-origin', 'script'))).statusCode, 200);
});

test('answers are never sniffed as another type', async () => {
  assert.equal((await req('/api/stats')).headers['x-content-type-options'], 'nosniff');
});
