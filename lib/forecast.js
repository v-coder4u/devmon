// Smarter, step 3: acts before trouble. Pure: how much a server will use when started, and whether free memory stays
// out of "tight" afterwards; if not, the fewest running servers (biggest first) whose stopping makes it fit.
const MB = 2 ** 20;
const TYPICAL = { java: 1500, node: 800, python: 500, other: 600 };
const fmt = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(1).replace(/\.0$/, '')} GB` : `${Math.round(mb)} MB`);

// baseline: step 1's ({ p95 bytes, days }) · lastSeenMb: what it used last time it ran · capMb: its limit
function expectedMb({ baseline, lastSeenMb, capMb, kind } = {}) {
  if (baseline && baseline.days >= 1 && baseline.p95 > 0) return { mb: Math.round(baseline.p95 / MB), source: 'learned' };
  if (lastSeenMb > 0) return { mb: Math.round(lastSeenMb), source: 'last' };
  if (capMb > 0) return { mb: capMb, source: 'limit' };
  return { mb: TYPICAL[kind] || TYPICAL.other, source: 'typical' };
}

const SAYS = { learned: 'usually uses about', last: 'used about', limit: 'may use up to its limit,', typical: 'typically uses about' };
// starting/running/freed: [{ id, name, mb, source? }] · freed: what a profile stops first
function projectStart({ totalMb, availMb, warnFreePct, criticalFreePct, starting, running = [], freed = [] }) {
  const need = starting.reduce((a, s) => a + s.mb, 0), back = freed.reduce((a, s) => a + s.mb, 0);
  const after = availMb + back - need, pct = (x) => (100 * x) / totalMb, afterPct = pct(after);
  const level = afterPct < criticalFreePct ? 'critical' : afterPct < warnFreePct ? 'tight' : 'ok';
  const out = { need, afterMb: after, afterPct, level, stopToFit: [], fits: true, afterStopPct: afterPct };
  if (level === 'ok') return { ...out, text: '' };
  // the fewest to stop: biggest first, until free memory is back above tight
  let freedMb = 0;
  for (const r of [...running].filter((r) => r.mb > 0).sort((a, b) => b.mb - a.mb)) {
    if (pct(after + freedMb) >= warnFreePct) break;
    out.stopToFit.push(r); freedMb += r.mb;
  }
  out.afterStopPct = pct(after + freedMb); out.fits = out.afterStopPct >= warnFreePct;
  const who = starting.map((s) => `${s.name} ${SAYS[s.source] || SAYS.typical} ${fmt(s.mb)}`).join('; ');
  const left = after > 0 ? `about ${Math.max(0, Math.round(afterPct))}% free` : 'no free memory';
  const stop = out.stopToFit.length ? ` Stopping ${out.stopToFit.map((r) => `${r.name} (${fmt(r.mb)})`).join(' and ')} first ${out.fits ? `would leave about ${Math.round(out.afterStopPct)}% free.` : `would still leave only about ${Math.max(0, Math.round(out.afterStopPct))}%: it doesn't fit even then.`}` : ' There is nothing running DevMon could stop to make room.';
  return { ...out, text: `${who}. Starting now would leave ${left} (tight is below ${warnFreePct}%), and macOS would start swapping or closing apps.${stop}` };
}

module.exports = { expectedMb, projectStart, TYPICAL };
