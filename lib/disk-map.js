// Disk map: what `du` reports, what kind of storage each folder is, and what may be done to it.
// Everything here is pure except removeProblem, which resolves symlinks so a path can't lead out of home.
const fs = require('fs');
const path = require('path');

const inside = (p, dir) => p === dir || p.startsWith(dir + path.sep);
const below = (p, dir) => p.startsWith(dir + path.sep);
const byName = (list) => new Set(list);

// `du -k` lines ("<kilobytes>\t<path>") under root → { name, path, size (bytes), children } sorted by size.
// A parent's own files (its size minus its children's) become a "Files here" child when they are ≥ 1% of it.
function parseDu(text, root) {
  const nodes = new Map();
  for (const line of String(text).split('\n')) {
    const m = line.match(/^(\d+)\t(.+)$/);
    if (!m) continue; // du's own error lines ("Operation not permitted") and blanks
    const p = m[2].length > 1 ? m[2].replace(/\/+$/, '') : m[2];
    if (!inside(p, root)) continue;
    nodes.set(p, { name: p === root ? path.basename(root) || root : path.basename(p), path: p, size: +m[1] * 1024, children: [] });
  }
  if (!nodes.has(root)) nodes.set(root, { name: path.basename(root) || root, path: root, size: 0, children: [] });
  const top = nodes.get(root);
  for (const [p, n] of [...nodes].sort((a, b) => a[0].length - b[0].length)) {
    if (p === root) continue;
    let up = path.dirname(p);
    while (!nodes.has(up) && up !== root && up.length > 1) up = path.dirname(up); // nearest scanned ancestor
    (nodes.get(up) || top).children.push(n);
  }
  if (!top.size) top.size = top.children.reduce((a, c) => a + c.size, 0);
  const finish = (n) => {
    n.children.forEach(finish);
    if (n.children.length) {
      const rest = n.size - n.children.reduce((a, c) => a + c.size, 0);
      if (rest > 0 && rest >= n.size / 100) n.children.push({ name: 'Files here', path: n.path, size: rest, children: [], files: true });
    }
    n.children.sort((a, b) => b.size - a.size);
  };
  finish(top);
  return top;
}

// Fold children smaller than minBytes into one "N smaller items" block, all the way down.
function prune(node, minBytes) {
  const keep = [], small = [];
  for (const c of node.children) (c.size >= minBytes ? keep : small).push(c);
  const out = { ...node, children: keep.map((c) => prune(c, minBytes)) };
  if (small.length) out.children.push({ name: `${small.length} smaller item${small.length > 1 ? 's' : ''}`, path: node.path, size: small.reduce((a, c) => a + c.size, 0), small: true, children: [] });
  return out;
}

// Installed packages, and the file that proves a folder of that name belongs to a project (so reinstalling brings it back).
const DEPS = { node_modules: (p) => path.join(path.dirname(p), 'package.json'), Pods: (p) => path.join(path.dirname(p), 'Podfile'),
  '.venv': (p) => path.join(p, 'pyvenv.cfg'), venv: (p) => path.join(p, 'pyvenv.cfg') };
// Package folders that look like a project's but belong to a tool or an app: deleting breaks it and nothing reinstalls it.
const NOT_PROJECTS = ['.nvm', '.volta', '.fnm', '.vscode', '.vscode-insiders', '.cursor', '.windsurf', 'Library', 'Applications', '.local/lib', '.local/share'];
function isProjectDeps(p, ctx) {
  const marker = DEPS[path.basename(p)];
  if (!marker) return false;
  if (p.includes('.app' + path.sep) || NOT_PROJECTS.some((d) => inside(p, path.join(ctx.home, d)))) return false;
  return (ctx.exists || fs.existsSync)(marker(p));
}
const BUILD = byName(['target', 'dist', 'build', '.next', '.gradle', 'DerivedData', '.build']);
const DOCKER = ['Library/Containers/com.docker.docker', '.docker', '.colima', '.orbstack'];

// What kind of storage a folder is. First match wins.
function kindOf(p, ctx) {
  const h = (rel) => path.join(ctx.home, rel), last = path.basename(p);
  if (inside(p, ctx.trash)) return 'trash';
  if (inside(p, h('Library/Developer'))) return 'xcode';
  if (DOCKER.some((d) => inside(p, h(d)))) return 'docker';
  if (isProjectDeps(p, ctx)) return 'deps';
  if (ctx.safe.some((s) => inside(p, s)) || inside(p, h('Library/Caches')) || inside(p, h('.cache')) || below(p, h('.npm')) ||
      ctx.projectCaches.some((rel) => p.endsWith(path.sep + rel))) return 'cache';
  if (BUILD.has(last) && path.dirname(p) !== ctx.home) return 'build'; // ~/.gradle or ~/build are not a project's output
  if (['Movies', 'Music', 'Pictures'].some((d) => inside(p, h(d)))) return 'media';
  if (['Desktop', 'Documents', 'Downloads'].some((d) => inside(p, h(d)))) return 'docs';
  if (inside(p, h('Applications')) || inside(p, '/Applications')) return 'apps';
  if (inside(p, h('Library'))) return 'library';
  if (!inside(p, ctx.home)) return 'system';
  return 'other';
}

// What the map may offer for a block: delete (safe, immediate), trash (undoable), empty-trash, simctl, or nothing.
function actionFor(node, ctx) {
  const p = node.path, h = (rel) => path.join(ctx.home, rel);
  if (node.small || node.files || !below(p, ctx.home) || ctx.own.some((o) => inside(p, o) || below(o, p))) return null; // DevMon, or a folder holding it
  if (below(ctx.trash, p)) return null; // a folder holding the Trash (Linux: ~/.local/share)
  if (p === ctx.trash) return 'empty-trash';
  if (below(p, ctx.trash)) return null;
  if (p === h('Library/Developer/CoreSimulator/Devices')) return 'simctl';
  if (p === h('Library/Caches') || p === h('.cache')) return null; // the folders themselves: apps expect them to exist
  const kind = kindOf(p, ctx);
  if (kind === 'system' || kind === 'docker') return null;
  if (kind === 'cache' || kind === 'deps' || p === h('Library/Developer/Xcode/DerivedData')) return 'delete';
  const parts = path.relative(ctx.home, p).split(path.sep);
  if (parts.length < 2) return null; // ~/Downloads, ~/Library, ~/.ssh: never as a whole
  if (parts[0] === 'Library' && parts.length < 3) return null; // ~/Library/Mail, ~/Library/Keychains: apps' own data
  return 'trash';
}

const ACTIONS = ['delete', 'trash', 'empty-trash', 'simctl'];
const short = (p, home) => (inside(p, home) ? '~' + p.slice(home.length) : p);
// Why this path may not have this action applied, or null when it may.
function removeProblem(p, action, ctx) {
  if (!ACTIONS.includes(action)) return 'Unknown action.';
  if (typeof p !== 'string' || !p) return 'No path given.';
  if (!path.isAbsolute(p) || path.normalize(p) !== p || p.endsWith(path.sep) || p.split(path.sep).includes('..')) return 'That path is not a plain full path.';
  if (!below(p, ctx.home)) return 'Only things inside your home folder can be removed.';
  if (ctx.own.some((o) => inside(p, o))) return 'That is part of DevMon itself.';
  try { // the folder it sits in must really be inside home (no symlink leading elsewhere); the item itself may be a link
    const realHome = fs.realpathSync(ctx.home), realDir = fs.realpathSync(path.dirname(p));
    if (!inside(realDir, realHome)) return 'That path leads outside your home folder.';
  } catch {} // gone or not reachable: the remove step reports it
  const want = actionFor({ path: p, name: path.basename(p), size: 0, children: [] }, ctx);
  if (want !== action) {
    if (!want) return `${short(p, ctx.home)} can't be removed from here.`;
    if (want === 'trash') return `${short(p, ctx.home)} can only be moved to the Trash.`;
    return `Use "${want}" for ${short(p, ctx.home)}.`;
  }
  if (action === 'delete') {
    const run = ctx.running.find((d) => inside(p, d) || inside(d, p));
    if (run) return `Stop the dev server in ${short(run, ctx.home)} first; deleting its files while it runs can break it.`;
  }
  return null;
}

module.exports = { parseDu, prune, kindOf, actionFor, removeProblem };
