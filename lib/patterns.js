// Smarter, step 1: what's normal for you. Pure: the server records one point per running server every 5 minutes;
// this keeps 14 days of it and turns it into "normal" (p50/p95/max), "unusual", and suggestions. Suggestions only:
// nothing here changes a setting, and the person confirms every one.
const MB = 2 ** 20;
const KEEP_DAYS = 14, MIN_DAYS = 3, STEP_MIN = 5, PER_DAY = 300, DAYMS = 86400e3;

const empty = () => ({ v: 1, days: {} });
const dayOf = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dayAge = (day, now) => Math.round((new Date(dayOf(now) + 'T00:00').getTime() - new Date(day + 'T00:00').getTime()) / 86400e3);

// list: [{ key, rss }] of the servers running now (rss in bytes)
function record(store, list, t) {
  // a jump of more than two days since the last point (a wrong clock, or a long break) records but doesn't trim:
  // trimming waits for a second point that agrees, so one bad clock reading can't wipe two weeks
  const jumped = store.lastAt != null && Math.abs(t - store.lastAt) > 2 * DAYMS;
  store.lastAt = t;
  const day = (store.days[dayOf(t)] ||= { keys: {}, together: {} }), hour = new Date(t).getHours();
  const keys = [...new Set(list.map((x) => x.key))].sort();
  for (const x of list) {
    const k = (day.keys[x.key] ||= { rss: [], hours: Array(24).fill(0) });
    if (k.rss.length < PER_DAY) k.rss.push(Math.round(x.rss / MB));
    k.hours[hour]++;
  }
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) { const p = `${keys[i]}|${keys[j]}`; day.together[p] = (day.together[p] || 0) + STEP_MIN; }
  if (!jumped) for (const d of Object.keys(store.days)) if (dayAge(d, t) >= KEEP_DAYS) delete store.days[d];
  return store;
}
// a store read from disk: keep only days and entries of the right shape
function clean(raw) {
  const out = empty();
  if (!raw || typeof raw !== 'object' || !raw.days || typeof raw.days !== 'object') return out;
  if (Number.isFinite(raw.lastAt)) out.lastAt = raw.lastAt;
  for (const [d, day] of Object.entries(raw.days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !day || typeof day.keys !== 'object' || !day.keys) continue;
    const keys = {};
    for (const [k, v] of Object.entries(day.keys)) if (v && Array.isArray(v.rss) && v.rss.every(Number.isFinite)) keys[k] = { rss: v.rss.slice(0, PER_DAY), hours: Array.isArray(v.hours) && v.hours.length === 24 ? v.hours : Array(24).fill(0) };
    const together = {}; for (const [p, m] of Object.entries(day.together || {})) if (Number.isFinite(m) && /\|/.test(p)) together[p] = m;
    if (Object.keys(keys).length) out.days[d] = { keys, together };
  }
  return out;
}
const recent = (store, now) => Object.entries(store.days).filter(([d]) => dayAge(d, now) < KEEP_DAYS && dayAge(d, now) >= 0);
const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1) + 0.5))];

// what's normal for one server: on how many days it ran, and its memory then
function baseline(store, key, now) {
  const vals = []; let days = 0;
  for (const [, day] of recent(store, now)) { const k = day.keys[key]; if (k && k.rss.length) { days++; vals.push(...k.rss); } }
  if (!vals.length) return null;
  vals.sort((a, b) => a - b);
  return { days, p50: pct(vals, 0.5) * MB, p95: pct(vals, 0.95) * MB, max: vals[vals.length - 1] * MB, samples: vals.length };
}

// well above what's normal for it, and enough days to know
function unusual(b, rss) {
  if (!b || b.days < MIN_DAYS) return null;
  const limit = Math.max(b.p95 * 1.5, b.p95 + 512 * MB);
  return rss > limit ? { normal: b.p95, ratio: rss / b.p95 } : null;
}

const fmtMB = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 ? 1 : 0)} GB` : `${mb} MB`);
// p95 with 25% room, in steps of 256 MB, never more than half of this Mac (before comparing with the current limit)
function rawLimit(b, { kind, totalRam }) {
  const floor = kind === 'java' ? 768 : 512, share = Math.floor((totalRam / MB) * 0.5 / 256) * 256;
  let mb = Math.max(floor, Math.ceil((b.p95 / MB) * 1.25 / 256) * 256), why = `It used at most ${fmtMB(Math.round(b.max / MB))} (usually up to ${fmtMB(Math.round(b.p95 / MB))}) over the last ${b.days} days; this leaves a quarter more room`;
  if (mb > share) { mb = share; why += `, but never more than half of this Mac's memory (${fmtMB(Math.round(totalRam / MB))})`; }
  return { mb, why, floor };
}
const worthChanging = (mb, capMb) => !capMb || Math.abs(mb - capMb) >= Math.max(256, 0.2 * capMb);
function suggestLimit(b, opts) {
  if (!b || b.days < MIN_DAYS) return null;
  const r = rawLimit(b, opts);
  return worthChanging(r.mb, opts.capMb) ? { mb: r.mb, why: r.why + '.' } : null;
}

// pairs of servers that ran together for 30+ minutes on a day, counted in days
function togetherDays(store, now) {
  const out = {};
  for (const [, day] of recent(store, now)) for (const [p, min] of Object.entries(day.together || {})) if (min >= 30) out[p] = (out[p] || 0) + 1;
  return out;
}
// groups of keys that keep running together: every pair in a group ran together on 3+ days (the largest such sets)
function groups(store, keys, now) {
  const td = togetherDays(store, now), set = new Set(keys), adj = Object.fromEntries(keys.map((k) => [k, new Set()]));
  for (const [p, n] of Object.entries(td)) { const [a, b] = p.split('|'); if (n >= MIN_DAYS && set.has(a) && set.has(b)) { adj[a].add(b); adj[b].add(a); } }
  const list = [];
  const bk = (r, pset, x) => { // Bron–Kerbosch: maximal cliques (a handful of servers, so this is cheap)
    if (!pset.length && !x.length) { if (r.length > 1) list.push(r); return; }
    for (const v of [...pset]) { bk([...r, v], pset.filter((u) => adj[v].has(u)), x.filter((u) => adj[v].has(u))); pset = pset.filter((u) => u !== v); x = [...x, v]; }
  };
  bk([], keys.filter((k) => adj[k].size), []);
  return { list, td };
}

// servers: [{ key, id, capMb, kind }]. Suggested limits that also fit together: servers usually run at the same
// time share 60% of this Mac's memory between them.
function suggestLimits(store, servers, { totalRam, now }) {
  const base = new Map(servers.map((s) => [s.key, baseline(store, s.key, now)]));
  const raw = new Map(servers.filter((s) => base.get(s.key)?.days >= MIN_DAYS).map((s) => [s.key, { ...rawLimit(base.get(s.key), { kind: s.kind, totalRam }), p95: base.get(s.key).p95 }]));
  const { list } = groups(store, [...raw.keys()], now), budget = Math.floor((totalRam / MB) * 0.6);
  const names = (k) => servers.find((s) => s.key === k)?.name || servers.find((s) => s.key === k)?.id || k;
  for (const g of list) {
    const sum = g.reduce((a, k) => a + raw.get(k).mb, 0);
    if (sum <= budget) continue;
    // scale them down together, but never below what each normally uses plus a little (that would only make it crash)
    const f = budget / sum, need = (k) => Math.max(raw.get(k).floor, Math.ceil((raw.get(k).p95 / MB) * 1.1 / 256) * 256);
    for (const k of g) raw.get(k).mb = Math.max(need(k), Math.floor((raw.get(k).mb * f) / 256) * 256);
    const after = g.reduce((a, k) => a + raw.get(k).mb, 0), others = (k) => g.filter((x) => x !== k).map(names).join(', ');
    for (const k of g) raw.get(k).why += after <= budget
      ? `; scaled down with ${others(k)}, which you usually run together, so the group fits 60% of this Mac's memory (${fmtMB(budget)})`
      : `; it and ${others(k)}, which you usually run together, don't all fit in 60% of this Mac's memory (${fmtMB(budget)}) even at what they normally use: run fewer at once (a profile helps) rather than lowering limits further`;
  }
  return servers.filter((s) => raw.has(s.key) && worthChanging(raw.get(s.key).mb, s.capMb))
    .map((s) => ({ id: s.id, key: s.key, current: s.capMb, mb: raw.get(s.key).mb, why: raw.get(s.key).why + '.' }));
}

// saved servers that keep running together and aren't a profile yet
function suggestProfiles(store, servers, profiles, now) {
  const idOf = Object.fromEntries(servers.map((s) => [s.key, s.id]));
  const { list, td } = groups(store, servers.map((s) => s.key), now);
  const have = new Set(profiles.map((p) => [...p.services].sort().join('|')));
  return list.map((g) => {
    const ids = g.map((k) => idOf[k]).sort(), days = Math.min(...g.flatMap((a, i) => g.slice(i + 1).map((b) => td[[a, b].sort().join('|')] || 0)).filter(Boolean));
    return { services: ids, why: `You ran them together on ${days} days in the last two weeks.` };
  }).filter((x) => !have.has(x.services.join('|')));
}

const learnedDays = (store, now) => recent(store, now).length;

module.exports = { empty, clean, record, baseline, unusual, suggestLimit, suggestLimits, suggestProfiles, learnedDays, MIN_DAYS, KEEP_DAYS };
