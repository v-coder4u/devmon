// Security, step 2: which actions of a coding agent (Claude Code, Codex, Gemini CLI) need the person's OK first.
// Pure: it takes the command or the file paths of one tool call and returns { group, reason } or null.
// It is a tripwire for the obvious moves of a tricked agent, not a sandbox: a determined one can get around patterns.
const path = require('path');
const { PATTERNS } = require('./persistence.js');

const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0)$/i;
const READ_TOOLS = new Set(['Read', 'read_file', 'read_many_files', 'NotebookRead']);
// files that hold keys or logins (relative to home)
const SECRETS = [/^\.ssh\/(id_[^/]*|[^/]*\.(pem|key))$/, /^\.aws\/credentials$/, /^\.config\/gh\/hosts\.yml$/, /^\.netrc$/, /^\.git-credentials$/,
  /^\.docker\/config\.json$/, /^\.kube\/config$/, /^Library\/Keychains(\/|$)/, /^\.gnupg\/private-keys/, /^\.password-store(\/|$)/,
  /^\.config\/gcloud\/(credentials\.db|application_default_credentials\.json|legacy_credentials)/, /^\.local\/share\/keyrings(\/|$)/];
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

// every file path in a tool call's input: Claude/Gemini fields, plus the files an apply_patch touches
function pathsOf(input) {
  if (!input || typeof input !== 'object') return [];
  const out = [];
  for (const k of ['file_path', 'absolute_path', 'path', 'notebook_path']) if (typeof input[k] === 'string') out.push(input[k]);
  if (Array.isArray(input.paths)) out.push(...input.paths.filter((p) => typeof p === 'string'));
  for (const v of Object.values(input)) if (typeof v === 'string') for (const m of v.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) out.push(m[1].trim());
  return [...new Set(out)];
}

function judgePath(p, home, stateDir, write) {
  const r = rel(path.resolve(home, p), home);
  if (r == null) return null;
  if (SECRETS.some((re) => re.test(r))) return hit('secrets');
  if (!write) return null;
  if (AGENT_FILES.includes(r) || (stateDir && path.resolve(home, p).startsWith(path.join(stateDir, '/')))) return hit('tamper');
  if (SHELL_RC.includes(r) || START_DIRS.some((d) => r === d || r.startsWith(d + '/'))) return hit('persist');
  return null;
}

function judgeShell(raw, { home, port = 7777, stateDir }) {
  for (const [, re, why] of PATTERNS) if (re.test(raw)) return hit('download-run', why);
  if (/\b(sh|bash|zsh|source)\s+<\(\s*(curl|wget)\b/.test(raw)) return hit('download-run', 'downloads code and runs it straight away');
  const c = expand(raw, home);
  for (const seg of segments(c)) {
    const t = seg.split(/\s+/), name = (i) => path.basename(t[i] || '');
    const at = (n) => t.findIndex((_, i) => name(i) === n);
    // wipe: rm -r of / , home, a top-level home folder or a system root
    const rm = at('rm');
    if (rm >= 0) {
      const flags = t.slice(rm + 1).filter((x) => x.startsWith('-'));
      if (flags.some((f) => f === '--recursive' || /^-[a-zA-Z]*[rR]/.test(f))) {
        const bad = new Set([...SYSTEM_ROOTS, home, ...HOME_TOPS.map((d) => path.join(home, d))]);
        if (t.slice(rm + 1).filter((x) => !x.startsWith('-')).some((x) => bad.has(x.replace(/\/\*$/, '').replace(/(.)\/+$/, '$1') || '/'))) return hit('wipe');
      }
    }
    if (/\bdiskutil\s+(erase\w*|zeroDisk|randomDisk|secureErase|partitionDisk)\b|\bmkfs(\.\w+)?\b|\bdd\b.*\bof=\/dev\//.test(seg)) return hit('wipe');
    // secrets: reading credential files (making or using keys with ssh tools is normal)
    if (/\bsecurity\s+(find-generic-password|find-internet-password|dump-keychain|export)\b/.test(seg)) return hit('secrets');
    if (!/^(sudo\s+)?(ssh-keygen|ssh-add|ssh|ls)\b/.test(seg) && t.some((x) => { const r = rel(x, home); return r != null && SECRETS.some((re) => re.test(r)); })) return hit('secrets');
    // upload: curl/wget sending a file to a host that isn't this machine
    if (/\b(curl|wget)\b/.test(seg) && /(\s(-d|--data(-binary|-raw|-urlencode)?|-F|--form|--post-file)\s*=?\s*\S*@|\s(-T|--upload-file)\s)/.test(` ${seg}`)) {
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
    if (/\bcrontab\b(?!\s+-[lr]\b)/.test(seg)) return hit('persist');
    if (writes && t.some((x) => { const r = rel(x.replace(/^>+/, ''), home) ?? ''; return x.includes('/LaunchDaemons') || x.includes('/Library/LaunchAgents') || START_DIRS.some((d) => r === d || r.startsWith(d + '/')) || SHELL_RC.includes(r); })) return hit('persist');
    // protections
    if (/\bspctl\s+--(master|global)-disable\b|\bcsrutil\s+disable\b|\bsocketfilterfw\b.*--setglobalstate\s+off\b|\bufw\s+disable\b|\bsetenforce\s+0\b|\bsystemctl\s+(stop|disable)\s+(--now\s+)?(firewalld|ufw|apparmor)\b/.test(seg)) return hit('protections');
    if (/\bxattr\s+(-[a-z]*c[a-z]*\b|.*-[a-z]*d[a-z]*\s+com\.apple\.quarantine\b)/.test(seg)) return hit('protections', 'removes the "downloaded from the internet" check from an app');
  }
  return null;
}

// one tool call: { tool, command?, paths?, home, port?, stateDir? } → null | { group, reason }
function checkAction(a) {
  if (!a || !a.home) return null;
  if (a.command) { const r = judgeShell(a.command, a); if (r) return r; }
  const write = !READ_TOOLS.has(a.tool);
  for (const p of a.paths || []) { const r = judgePath(p, a.home, a.stateDir, write); if (r) return r; }
  return null;
}

module.exports = { checkAction, pathsOf, REASONS };
