// Project packages: node_modules across your projects. Pure rules: which package manager a project uses and how to
// get its node_modules back, which projects are idle, and which package versions are stored in more than one project.
const DAY = 86400e3, IDLE_DAYS = 90;
const LOCKS = [['pnpm-lock.yaml', 'pnpm', 'pnpm install'], ['yarn.lock', 'yarn', 'yarn install'], ['bun.lockb', 'bun', 'bun install'], ['bun.lock', 'bun', 'bun install'], ['package-lock.json', 'npm', 'npm ci']];

// files: the names in the project folder
function managerOf(files) {
  const has = new Set(files), hit = LOCKS.filter(([f]) => has.has(f));
  const locks = hit.map(([f]) => f).sort();
  return hit.length ? { manager: hit[0][1], locks, restore: hit[0][2] } : { manager: null, locks, restore: 'npm install' };
}

// projects: [{ dir, size, lastUsed, files, blocked? }] → biggest first, the idle ones (never one whose server runs)
function judge(projects, now = Date.now()) {
  const list = projects.map((p) => {
    const m = managerOf(p.files || []);
    return { ...p, ...m, idleDays: Math.floor((now - p.lastUsed) / DAY), twoLocks: new Set(m.locks.map((f) => f.replace(/\.lockb?$|-lock\.(json|yaml)$/, ''))).size > 1 };
  }).sort((a, b) => b.size - a.size);
  const idle = list.filter((p) => p.idleDays >= IDLE_DAYS && !p.blocked);
  return { projects: list, idle, idleSize: idle.reduce((a, p) => a + p.size, 0), total: list.reduce((a, p) => a + p.size, 0), idleDays: IDLE_DAYS };
}

// per project: [[name@version, bytes]] → what's stored more than once (one copy of each is needed)
function duplicates(projects) {
  const seen = new Map();
  for (const { dir, pkgs } of projects) for (const [k, b] of pkgs) { const e = seen.get(k) || seen.set(k, { dirs: new Set(), bytes: b }).get(k); e.dirs.add(dir); }
  const top = [...seen].filter(([, e]) => e.dirs.size > 1).map(([pkg, e]) => ({ pkg, projects: e.dirs.size, extra: e.bytes * (e.dirs.size - 1) })).sort((a, b) => b.extra - a.extra);
  return { packages: seen.size, extra: top.reduce((a, x) => a + x.extra, 0), top: top.slice(0, 10) };
}

module.exports = { managerOf, judge, duplicates, IDLE_DAYS };
