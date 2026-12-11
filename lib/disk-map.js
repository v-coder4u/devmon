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

const { RULES, PROTECTED, TOP, NAME_DENY } = require('./disk-rules.js');
const esc = (t) => t.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
// Rules compiled for one home folder and platform: { re (matches the folder or anything inside), rule }
const compiled = new Map();
function rulesFor(ctx) {
  const os = ctx.platform || process.platform, key = ctx.home + '\0' + os;
  if (!compiled.has(key)) {
    const at = (rel) => new RegExp('^(' + esc(ctx.home + '/') + rel.split('*').map(esc).join('[^/]*') + ')(/.*)?$');
    compiled.set(key, {
      rules: RULES.filter((r) => !r.os || r.os === os).map((rule) => ({ re: at(rule.at), rule })),
      protect: PROTECTED.map((rel) => path.join(ctx.home, rel)),
      // folders the rules leave to their app (no button for them or inside them): their parents can't be binned either
      appOwned: RULES.filter((r) => (!r.os || r.os === os) && !r.at.includes('*') && r.action === null && r.inner === null).map((r) => path.join(ctx.home, r.at)),
    });
  }
  return compiled.get(key);
}
// Your own rules (config.diskRules, paths already absolute): cache → Delete, files → Move to Trash, keep → no button
const USER = { cache: { kind: 'cache', action: 'delete' }, files: { action: 'trash' }, keep: { action: null, keep: true } };
// Whether a user rule may apply to this folder. "keep" may go anywhere; a rule that adds a button may not hand over a
// top-level folder, an app data root, or anything the built-in rules leave to its app (backups, games, VMs).
const NAME_DENY_LC = new Set(NAME_DENY.map((n) => n.toLowerCase()));
function userRootOk(root, as, ctx, c, byName) {
  if (as === 'keep') return true;
  const rel = path.relative(ctx.home, root).split(path.sep);
  if (rel[0] === '..' || rel[0] === '' || (byName && rel.length < 2)) return false; // a name never hands over a folder right in home
  if (TOP.includes(rel[0]) && rel.length < 3) return false;
  if (rel.some((seg) => NAME_DENY_LC.has(seg.toLowerCase())) && rel.length < 3) return false;
  if (NAME_DENY_LC.has(rel[rel.length - 1].toLowerCase())) return false;
  return !c.appOwned.some((d) => inside(root, d) || below(d, root));
}
function userRuleFor(p, ctx) {
  let best = null; const c = rulesFor(ctx);
  if (!below(p, ctx.home)) return null;
  for (const u of ctx.userRules || []) {
    const base = USER[u.as]; if (!base) continue;
    let root = null;
    if (u.path) { if (inside(p, u.path)) root = u.path; }
    else if (u.name) { // matched only among the folders below home, never the home path itself (/Users/<name>)
      const rel = path.relative(ctx.home, p).split(path.sep), i = rel.lastIndexOf(u.name);
      if (i >= 0) root = path.join(ctx.home, ...rel.slice(0, i + 1));
    }
    if (!root || !userRootOk(root, u.as, ctx, c, !u.path)) continue;
    if (!best || root.length > best.root.length) best = { root, rule: { ...base, user: true, label: u.label || u.name || path.basename(u.path) } };
  }
  return best;
}
// The rule that decides a folder, and whether it is that rule's own folder (self) or something inside it.
function ruleFor(p, ctx) {
  const c = rulesFor(ctx);
  const prot = c.protect.find((d) => inside(p, d));
  if (prot) return { rule: { action: null, protect: true }, self: p === prot };
  const u = userRuleFor(p, ctx);
  if (u) return { rule: u.rule, self: p === u.root };
  let best = null;
  for (const { re, rule } of c.rules) {
    const m = re.exec(p);
    if (m && (!best || m[1].length > best.len)) best = { len: m[1].length, rule, self: !m[2] };
  }
  return best;
}

// What kind of storage a folder is.
function kindOf(p, ctx) {
  const h = (rel) => path.join(ctx.home, rel), last = path.basename(p), mac = (ctx.platform || process.platform) !== 'linux';
  if (inside(p, ctx.trash)) return 'trash';
  const r = ruleFor(p, ctx);
  if (r && r.rule.kind) return r.rule.kind;
  if (isProjectDeps(p, ctx)) return 'deps';
  if ((ctx.safe || []).some((s) => inside(p, s)) || (ctx.projectCaches || []).some((rel) => p.endsWith(path.sep + rel))) return 'cache';
  if (BUILD.has(last) && path.dirname(p) !== ctx.home) return 'build'; // ~/.gradle or ~/build are not a project's output
  if ([mac ? 'Movies' : 'Videos', 'Music', 'Pictures'].some((d) => inside(p, h(d)))) return 'media';
  if (['Desktop', 'Documents', 'Downloads'].some((d) => inside(p, h(d)))) return 'docs';
  if (inside(p, h('Applications')) || (mac && inside(p, '/Applications'))) return 'apps';
  if (mac && inside(p, h('Library'))) return 'library';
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
  const c = rulesFor(ctx);
  if (c.protect.some((d) => below(d, p))) return null; // a folder holding keys or passwords (~/Library, ~/.config/…)
  if (c.appOwned.some((d) => below(d, p))) return null; // e.g. MobileSync holds every iPhone backup, Steam holds the games
  if ((ctx.platform || process.platform) !== 'linux' && p === h('Library/Developer/CoreSimulator/Devices')) return 'simctl';
  const r = ruleFor(p, ctx);
  if (r) {
    if (r.rule.protect || r.rule.keep) return null;
    if (r.rule.user && r.rule.action) return r.rule.action;
    if (!r.rule.user) return r.self || !('inner' in r.rule) ? r.rule.action : r.rule.inner;
  }
  const kind = kindOf(p, ctx);
  if (kind === 'system' || kind === 'docker') return null;
  if (kind === 'cache' || kind === 'deps') return 'delete';
  const parts = path.relative(ctx.home, p).split(path.sep);
  if (parts.length < 2) return null; // ~/Downloads, ~/Library, ~/.config: never as a whole
  if (parts[0] === 'Library' && parts.length < 3) return null; // ~/Library/Mail: apps' own data
  return 'trash';
}

// One plain sentence for this exact folder, when a rule has one (the page falls back to the kind's text).
function whatOf(p, ctx) {
  if (p === ctx.trash) return 'Things you moved to the Trash. Their space only comes back once you empty it.';
  const r = ruleFor(p, ctx);
  if (!r || !r.self) return null;
  if (r.rule.protect) return 'Keys, passwords or credentials. DevMon never offers to remove these.';
  if (r.rule.user) return `${r.rule.label}: ${r.rule.keep ? 'you marked this "never touch" in your disk map rules.' : r.rule.kind === 'cache' ? 'you marked this as a cache in your disk map rules, so it can be deleted.' : 'you marked this as your own files in your disk map rules, so it can be moved to the Trash.'}`;
  return r.rule.what || null;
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
    // nor through a link inside home: the rules judged this path, so ~/.npm/x/thesis must not really be ~/Documents/thesis
    if (realDir !== path.join(realHome, path.relative(ctx.home, path.dirname(p)))) return 'That path goes through a link to another folder; remove it where it really is.';
  } catch {} // gone or not reachable: the remove step reports it
  const want = actionFor({ path: p, name: path.basename(p), size: 0, children: [] }, ctx);
  if (want !== action) {
    if (!want) return `${short(p, ctx.home)} can't be removed from here.`;
    if (want === 'trash') return `${short(p, ctx.home)} can only be moved to the Trash.`;
    return `Use "${want}" for ${short(p, ctx.home)}.`;
  }
  if (action === 'delete') {
    // a node_modules serves its whole folder: Node looks for packages in every parent, so a server running anywhere
    // inside a monorepo uses the root node_modules
    const scope = path.basename(p) === 'node_modules' ? path.dirname(p) : p;
    const run = ctx.running.find((d) => inside(p, d) || inside(d, scope));
    if (run) return `Stop the dev server in ${short(run, ctx.home)} first; deleting its files while it runs can break it.`;
  }
  return null;
}

module.exports = { parseDu, prune, kindOf, actionFor, removeProblem, whatOf, ruleFor, NAME_DENY };
