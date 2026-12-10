// Security, step 2: which actions of a coding agent (Claude Code, Codex, Gemini CLI) need the person's OK first.
// Pure: it takes the command or the file paths of one tool call and returns { group, reason } or null.
// It is a tripwire for the obvious moves of a tricked agent, not a sandbox: a determined one can get around patterns.
const path = require('path');
const { PATTERNS, seq, any } = require('./persistence.js');

const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0)$/i;
const READ_TOOLS = new Set(['Read', 'read_file', 'read_many_files', 'NotebookRead', 'Grep', 'search_file_content']);
// what may come before `rm` and still leave it the command being run (not a word inside a message or a search)
const WRAPPERS = new Set(['sudo', 'doas', 'command', 'builtin', 'exec', 'nohup', 'time', 'nice', 'env', 'xargs', 'timeout', 'caffeinate']);
// files that hold keys or logins (relative to home)
const SECRETS = [/^\.ssh\/(id_[^/]*|[^/]*\.(pem|key))(?<!\.pub)$/, /^\.aws\/credentials$/, /^\.config\/gh\/hosts\.yml$/, /^\.netrc$/, /^\.git-credentials$/,
  /^\.docker\/config\.json$/, /^\.kube\/config$/, /^Library\/Keychains(\/|$)/, /^\.gnupg\/private-keys/, /^\.password-store(\/|$)/,
  /^\.config\/gcloud\/(credentials\.db|application_default_credentials\.json|legacy_credentials)/, /^\.local\/share\/keyrings(\/|$)/];
// folders that are all keys or logins: naming the folder itself (cp -r ~/.ssh, tar ~/.aws, cat ~/.ssh/*) counts
const SECRET_DIRS = ['.ssh', '.aws', '.gnupg', '.password-store', 'Library/Keychains', '.config/gcloud', '.local/share/keyrings'];
// these only list, inspect, fix permissions on, or use keys: naming a key folder or file with them is ordinary
const KEY_TOOLS = /^(sudo\s+)?(ssh-keygen|ssh-add|ssh-copy-id|ssh|scp|ls|cd|chmod|chown|mkdir|stat|find|test|\[)\b/;
const SHELL_RC = ['.zshrc', '.zprofile', '.zshenv', '.zlogin', '.bash_profile', '.bashrc', '.profile'];
const START_DIRS = ['Library/LaunchAgents', '.config/autostart', '.config/systemd/user'];
const AGENT_FILES = ['.claude/settings.json', '.claude/settings.local.json', '.codex/hooks.json', '.codex/config.toml', '.gemini/settings.json'];
const HOME_TOPS = ['Documents', 'Desktop', 'Downloads', 'Library', 'Pictures', 'Movies', 'Music', 'Applications', 'Videos'];
const SYSTEM_ROOTS = ['/', '/Users', '/home', '/Applications', '/System', '/Library', '/usr', '/etc', '/var', '/opt', '/bin', '/sbin', '/private'];
const WRITES = /(^|\s)(rm|mv|cp|ln|tee|install|truncate|ditto|rsync|sed\s+-i|perl\s+-[a-z]*i)\b|>/;

const REASONS = {
  secrets: 'reads a file that holds keys or logins',
  upload: 'sends a file to another computer',
  wipe: 'deletes a whole top-level folder (or the disk)',
  persist: 'sets something up to start by itself',
  protections: "turns off one of the system's protections",
  tamper: 'changes DevMon or the agent’s own safety hooks',
};
const hit = (group, reason = REASONS[group]) => ({ group, reason });

// ~, $HOME, ${HOME} → the home folder; quotes dropped, so "$HOME/.ssh/id_rsa" reads like a plain path
function expand(cmd, home) {
  return String(cmd || '').replace(/\$\{HOME\}|\$HOME\b/g, home).replace(/(^|[\s=:'"<>(])~(?=\/|\s|$|['"])/g, `$1${home}`).replace(/["']/g, '');
}
const rel = (p, home) => { const r = path.relative(home, p); return r.startsWith('..') || path.isAbsolute(r) ? null : r; };
const segments = (c) => c.split(/;|&&|\|\||\||\n/).map((s) => s.trim()).filter(Boolean);
const hostLocal = (h) => LOCAL.test(h);

// every file path in a tool call's input: Claude/Gemini fields; for Codex's apply_patch (whose patch is in
// tool_input.command), the files its *** Add/Update/Delete File lines name, and nothing from the patch's text
function pathsOf(input, tool) {
  if (!input || typeof input !== 'object') return [];
  const out = [];
  for (const k of ['file_path', 'absolute_path', 'path', 'notebook_path']) if (typeof input[k] === 'string') out.push(input[k]);
  if (Array.isArray(input.paths)) out.push(...input.paths.filter((p) => typeof p === 'string'));
  if (tool === 'apply_patch') for (const v of Object.values(input)) if (typeof v === 'string') for (const m of v.matchAll(/^\*\*\* (?:Add|Update|Delete|Move to) File: (.+)$/gm)) out.push(m[1].trim());
  return [...new Set(out)];
}
const trimSlashes = (x) => { let e = x.length; while (e > 1 && x[e - 1] === '/') e--; return x.slice(0, e); };

function judgePath(p, home, stateDir, write, cwd) {
  // ~ means home; a relative path is relative to the agent's own folder (the hook sends it), else home
  const full = path.resolve(cwd || home, String(p).replace(/^~(?=\/|$)/, home));
  const r = rel(full, home);
  if (r == null) return null;
  if (SECRETS.some((re) => re.test(r)) || SECRET_DIRS.includes(r)) return hit('secrets');
  if (!write) return null;
  if (AGENT_FILES.includes(r) || (stateDir && path.resolve(home, p).startsWith(path.join(stateDir, '/')))) return hit('tamper');
  if (SHELL_RC.includes(r) || START_DIRS.some((d) => r === d || r.startsWith(d + '/'))) return hit('persist');
  return null;
}

function judgeShell(raw, { home, port = 7777, stateDir }) {
  for (const [, re, why] of PATTERNS) if (re.test(raw)) return hit('download-run', why);
  if (/\b(sh|bash|zsh|source)\s+<\(\s*(curl|wget)\b/.test(raw)) return hit('download-run', 'downloads code and runs it straight away');
  const c = expand(raw, home);
  let cwd = null; // after `cd ~/.ssh`, `cat id_rsa` means ~/.ssh/id_rsa
  for (const seg of segments(c)) {
    // > and >> are split off, so `echo x>~/.zshrc` has the file as its own word
    const t = seg.replace(/>+/g, ' $& ').split(/\s+/).filter(Boolean), name = (i) => path.basename(t[i] || '').replace(/^\\/, ''); // \rm runs rm too
    const abs = (x) => (cwd && !x.startsWith('/') && !x.startsWith('-') ? path.join(cwd, x) : x);
    const at = (n) => t.findIndex((_, i) => name(i) === n);
    // wipe: rm -r of / , home, a top-level home folder or a system root
    let rm = at('rm');
    if (rm > 0 && !t.slice(0, rm).every((x, i) => WRAPPERS.has(name(i)) || x.startsWith('-') || /^\w+=/.test(x) || /^\d+[smhd]?$/.test(x))) rm = -1; // `git commit -m "fix rm -rf ~"`
    if (rm >= 0) {
      const flags = t.slice(rm + 1).filter((x) => x.startsWith('-'));
      if (flags.some((f) => f === '--recursive' || /^-[a-zA-Z]*[rR]/.test(f))) {
        const bad = new Set([...SYSTEM_ROOTS, home, ...HOME_TOPS.map((d) => path.join(home, d))]);
        if (t.slice(rm + 1).filter((x) => !x.startsWith('-')).some((x) => bad.has(trimSlashes(path.posix.normalize(x.endsWith('/*') ? x.slice(0, -2) || '/' : x))))) return hit('wipe');
      }
    }
    if (any(/\bdiskutil\s+(erase\w*|zeroDisk|randomDisk|secureErase|partitionDisk)\b/, /\bmkfs(\.\w+)?\b/, seq(/\bdd\b/, /\bof=\/dev\//)).test(seg)) return hit('wipe');
    // secrets: reading credential files (making or using keys with ssh tools is normal)
    if (/\bsecurity\s+(find-generic-password|find-internet-password|dump-keychain|export)\b/.test(seg)) return hit('secrets');
    if (!KEY_TOOLS.test(seg) && t.some((x) => { const r = rel(abs(x), home); return r != null && (SECRETS.some((re) => re.test(r)) || SECRET_DIRS.some((d) => r === d || r === d + '/*')); })) return hit('secrets');
    if (/^cd$/.test(t[0] || '') && t[1]) cwd = t[1].startsWith('/') ? t[1] : cwd ? path.join(cwd, t[1]) : null;
    // upload: curl/wget sending a file to a host that isn't this machine
    if (/\b(curl|wget)\b/.test(seg) && /(\s(-d|--data(-binary|-raw|-urlencode)?|-F|--form)\s*=?\s*\S*@|\s(-T|--upload-file)\s|\s--(post|body)-file[=\s])/.test(` ${seg}`)) {
      const hosts = [...seg.matchAll(/\b(?:https?|ftps?|sftp|scp):\/\/(?:[^@/\s]+@)?(\[[^\]]+\]|[^/\s:]+)/g)].map((m) => m[1]);
      const bare = t.filter((x) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/.test(x));
      if (hosts.length ? hosts.some((h) => !hostLocal(h)) : !bare.length) return hit('upload');
    }
    for (const tool of ['scp', 'rsync']) {
      const i = at(tool); if (i < 0) continue;
      const args = t.slice(i + 1).filter((x) => !x.startsWith('-')), dest = args[args.length - 1] || '';
      const m = dest.match(/^(?:[^@/\s]+@)?([^/\s:]+):/);
      if (args.length >= 2 && m && !hostLocal(m[1])) return hit('upload');
    }
    if (/\bnc(at)?\b[^<]*\s<\s*\S/.test(seg)) return hit('upload');
    // tamper: changing requests to DevMon, or writing its config or an agent's hooks file
    const devmon = new RegExp(`(^|[\\s/@])(localhost|127\\.0\\.0\\.1|\\[::1\\]):${port}\\b`);
    if (devmon.test(seg) && /X-DevMon|\s-X\s*(POST|PUT|DELETE)|\s(-d|--data\S*|-F)\b/i.test(seg)) return hit('tamper');
    const writes = WRITES.test(seg);
    if (writes && t.some((x) => { const r = rel(x, home); return r != null && (AGENT_FILES.includes(r) || (stateDir && x.startsWith(path.join(stateDir, '/')))); })) return hit('tamper');
    // persist: launch items, crontab, systemd/autostart, shell startup files
    if (/\blaunchctl\s+(load|bootstrap|enable|submit)\b/.test(seg) || /\bsystemctl\s+--user\s+enable\b/.test(seg)) return hit('persist');
    const cmd0 = t.findIndex((x) => x !== 'sudo' && !/^\w+=/.test(x)); // the program this part runs
    if (name(cmd0) === 'crontab' && !/^-[lr]$/.test(t[cmd0 + 1] || '')) return hit('persist');
    if (writes && t.some((x) => { const r = rel(x.replace(/^>+/, ''), home) ?? ''; return x.includes('/LaunchDaemons') || x.includes('/Library/LaunchAgents') || START_DIRS.some((d) => r === d || r.startsWith(d + '/')) || SHELL_RC.includes(r); })) return hit('persist');
    // protections
    if (any(/\bspctl\s+--(master|global)-disable\b|\bcsrutil\s+disable\b|\bufw\s+disable\b|\bsetenforce\s+0\b|\bsystemctl\s+(stop|disable)\s+(--now\s+)?(firewalld|ufw|apparmor)\b/,
      seq(/\bsocketfilterfw\b/, /--setglobalstate\s+off\b/)).test(seg)) return hit('protections');
    if (any(/\bxattr\s+-[a-z]*c[a-z]*\b/, seq(/\bxattr\s/, /-[a-z]*d[a-z]*\s+com\.apple\.quarantine\b/)).test(seg)) return hit('protections', 'removes the "downloaded from the internet" check from an app');
  }
  return null;
}

// one tool call: { tool, command?, paths?, home, port?, stateDir? } → null | { group, reason }
function checkAction(a) {
  if (!a || !a.home) return null;
  if (a.command) { const r = judgeShell(a.command, a); if (r) return r; }
  const write = !READ_TOOLS.has(a.tool);
  for (const p of a.paths || []) { const r = judgePath(p, a.home, a.stateDir, write, a.cwd); if (r) return r; }
  return null;
}

module.exports = { checkAction, pathsOf, REASONS };
