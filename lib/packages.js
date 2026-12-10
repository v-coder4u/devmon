// Project packages: node_modules across your projects. Pure rules: which package manager a project uses and how to
// get its node_modules back, which projects are idle, and which package versions are stored in more than one project.
const DAY = 86400e3, IDLE_DAYS = 90;
const LOCKS = [['pnpm-lock.yaml', 'pnpm', 'pnpm install'], ['yarn.lock', 'yarn', 'yarn install'], ['bun.lockb', 'bun', 'bun install'], ['bun.lock', 'bun', 'bun install'], ['package-lock.json', 'npm', 'npm ci']];
const CMD = { pnpm: 'pnpm install', yarn: 'yarn install', bun: 'bun install', npm: 'npm ci' };

// files: the names in the project folder · opts: { pkg (its package.json), workspaceRoot + rootFiles (a workspace
// member restores from its root), nvmrc (the Node version it asks for) }
function managerOf(files, opts = {}) {
  const own = new Set(files), ws = opts.workspaceRoot && opts.rootFiles ? new Set(opts.rootFiles) : null;
  const where = ws && !LOCKS.some(([f]) => own.has(f)) ? ws : own;
  const locks = LOCKS.filter(([f]) => where.has(f)).map(([f]) => f).sort();
  // package.json's packageManager field ("yarn@4.1.0") decides when it names one with a lockfile here
  const named = String(opts.pkg?.packageManager || '').split('@')[0];
  const hit = LOCKS.find(([f, m]) => m === named && where.has(f)) || LOCKS.find(([f]) => where.has(f));
  const manager = hit ? hit[1] : null, restore = manager ? CMD[manager] : 'npm install';
  const hints = [];
  if (!manager) hints.push('No lockfile: the versions you get may differ from the ones installed now.');
  if (manager === 'npm') hints.push('If npm ci says the lockfile is out of sync with package.json, run npm install instead.');
  const node = opts.nvmrc || opts.pkg?.engines?.node;
  if (node) hints.push(`It asks for Node ${String(node).trim()}; old native packages may not build on a newer Node.`);
  return { manager, locks, restore, restoreIn: where === ws ? opts.workspaceRoot : null, hint: hints.join(' ') };
}

// projects: [{ dir, size, lastUsed, files, blocked?, ...managerOf }] → biggest first, the idle ones (never one whose
// server runs, never one whose age is unknown)
function judge(projects, now = Date.now()) {
  const list = projects.map((p) => {
    const m = p.restore ? {} : managerOf(p.files || []);
    const locks = p.locks || m.locks || [];
    return { ...m, ...p, idleDays: p.lastUsed > 0 ? Math.floor((now - p.lastUsed) / DAY) : null, twoLocks: new Set(locks.map((f) => f.replace(/\.lockb?$|-lock\.(json|yaml)$/, ''))).size > 1 };
  }).sort((a, b) => b.size - a.size);
  const idle = list.filter((p) => p.idleDays != null && p.idleDays >= IDLE_DAYS && !p.blocked);
  return { projects: list, idle, idleSize: idle.reduce((a, p) => a + p.size, 0), total: list.reduce((a, p) => a + p.size, 0), idleDays: IDLE_DAYS };
}

// per project: { dir, pnpm?, pkgs: [[name@version, bytes]] } → what's stored more than once. pnpm projects already
// share one copy from pnpm's store, so all of them together count as a single copy.
function duplicates(projects) {
  const seen = new Map();
  for (const { dir, pnpm, pkgs } of projects) for (const [k, b] of pkgs) {
    const e = seen.get(k) || seen.set(k, { dirs: new Set(), copies: 0, store: false, bytes: b }).get(k);
    e.dirs.add(dir); if (pnpm) e.store = true; else e.copies++;
  }
  const top = [...seen].map(([pkg, e]) => ({ pkg, projects: e.dirs.size, extra: e.bytes * Math.max(0, e.copies + (e.store ? 1 : 0) - 1) }))
    .filter((x) => x.extra > 0).sort((a, b) => b.extra - a.extra);
  return { packages: seen.size, extra: top.reduce((a, x) => a + x.extra, 0), top: top.slice(0, 10) };
}

module.exports = { managerOf, judge, duplicates, IDLE_DAYS };
