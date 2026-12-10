// Smarter, step 1: what's normal for you. Pure: the server records one point per running server every 5 minutes;
// this keeps 14 days of it and turns it into "normal" (p50/p95/max), "unusual", and suggestions. Suggestions only:
// nothing here changes a setting, and the person confirms every one.
const MB = 2 ** 20;
const KEEP_DAYS = 14, MIN_DAYS = 3, STEP_MIN = 5, PER_DAY = 300;

const empty = () => ({ v: 1, days: {} });
const dayOf = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dayAge = (day, now) => Math.round((new Date(dayOf(now) + 'T00:00').getTime() - new Date(day + 'T00:00').getTime()) / 86400e3);

// list: [{ key, rss }] of the servers running now (rss in bytes)
function record(store, list, t) {
  const day = (store.days[dayOf(t)] ||= { keys: {}, together: {} }), hour = new Date(t).getHours();
  const keys = [...new Set(list.map((x) => x.key))].sort();
  for (const x of list) {
    const k = (day.keys[x.key] ||= { rss: [], hours: Array(24).fill(0) });
    if (k.rss.length < PER_DAY) k.rss.push(Math.round(x.rss / MB));
    k.hours[hour]++;
  }
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) { const p = `${keys[i]}|${keys[j]}`; day.together[p] = (day.together[p] || 0) + STEP_MIN; }
  for (const d of Object.keys(store.days)) if (dayAge(d, t) >= KEEP_DAYS) delete store.days[d];
  return store;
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
// groups of keys that keep running together (3+ days), joined through shared members
function groups(store, keys, now) {
  const td = togetherDays(store, now), set = new Set(keys), parent = Object.fromEntries(keys.map((k) => [k, k]));
  const find = (k) => (parent[k] === k ? k : (parent[k] = find(parent[k])));
  const pairs = Object.entries(td).filter(([p, n]) => n >= MIN_DAYS && p.split('|').every((k) => set.has(k)));
  for (const [p] of pairs) { const [a, b] = p.split('|'); parent[find(a)] = find(b); }
  const out = {}; for (const k of keys) (out[find(k)] ||= []).push(k);
  return { list: Object.values(out).filter((g) => g.length > 1), td };
}

// servers: [{ key, id, capMb, kind }]. Suggested limits that also fit together: servers usually run at the same
// time share 60% of this Mac's memory between them.
function suggestLimits(store, servers, { totalRam, now }) {
  const base = new Map(servers.map((s) => [s.key, baseline(store, s.key, now)]));
  const raw = new Map(servers.filter((s) => base.get(s.key)?.days >= MIN_DAYS).map((s) => [s.key, rawLimit(base.get(s.key), { kind: s.kind, totalRam })]));
  const { list } = groups(store, [...raw.keys()], now), budget = Math.floor((totalRam / MB) * 0.6);
  for (const g of list) {
    const sum = g.reduce((a, k) => a + raw.get(k).mb, 0);
    if (sum <= budget) continue;
    const f = budget / sum, names = (k) => servers.find((s) => s.key === k)?.name || servers.find((s) => s.key === k)?.id || k;
    for (const k of g) {
      const r = raw.get(k);
      r.mb = Math.max(r.floor, Math.floor((r.mb * f) / 256) * 256);
      r.why += `; scaled down with ${g.filter((x) => x !== k).map(names).join(', ')}, which you usually run together, so the group fits 60% of this Mac's memory (${fmtMB(budget)})`;
    }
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

module.exports = { empty, record, baseline, unusual, suggestLimit, suggestLimits, suggestProfiles, learnedDays, MIN_DAYS, KEEP_DAYS };
