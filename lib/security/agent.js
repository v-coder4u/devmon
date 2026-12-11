// Security, step 2: which actions of a coding agent (Claude Code, Codex, Gemini CLI) need the person's OK first.
// Pure: it takes the command or the file paths of one tool call and returns { group, reason } or null.
// It is a tripwire for the obvious moves of a tricked agent, not a sandbox: a determined one can get around patterns.
const path = require('path');
const { PATTERNS, seq, any } = require('./persistence.js');

const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0)$/i;
const READ_TOOLS = new Set(['Read', 'read_file', 'read_many_files', 'NotebookRead', 'Grep', 'search_file_content']);
// what may come before `rm` and still leave it the command being run (not a word inside a message or a search)
const WRAPPERS = new Set(['sudo', 'doas', 'command', 'builtin', 'exec', 'nohup', 'time', 'nice', 'env', 'xargs', 'timeout', 'caffeinate']);
// files that hold keys or logins (relative to home); case doesn't matter, because macOS's disk ignores it
const SECRETS = [/^\.ssh\/(id_[^/]*|[^/]*\.(pem|key))(?<!\.pub)$/i, /^\.aws\/credentials$/i, /^\.config\/gh\/hosts\.yml$/i, /^\.netrc$/i, /^\.git-credentials$/i,
  /^\.docker\/config\.json$/i, /^\.kube\/config$/i, /^Library\/Keychains(\/|$)/i, /^\.gnupg\/private-keys/i, /^\.password-store(\/|$)/i,
  /^\.config\/gcloud\/(credentials\.db|application_default_credentials\.json|legacy_credentials)/i, /^\.local\/share\/keyrings(\/|$)/i];
// folders that are all keys or logins: naming the folder itself (cp -r ~/.ssh, tar ~/.aws, cat ~/.ssh/*) counts
const SECRET_DIRS = ['.ssh', '.aws', '.gnupg', '.password-store', 'Library/Keychains', '.config/gcloud', '.local/share/keyrings'];
// one example of each, to see whether a wildcard (~/.ss?/id_*, ~/.*/credentials) could name one
const SECRET_SAMPLES = ['.ssh/id_rsa', '.ssh/id_ed25519', '.ssh/id_ecdsa', '.ssh/x.pem', '.ssh/x.key', '.aws/credentials', '.config/gh/hosts.yml', '.netrc', '.git-credentials',
  '.docker/config.json', '.kube/config', 'Library/Keychains/login.keychain-db', '.gnupg/private-keys-v1.d', '.password-store/x.gpg', '.config/gcloud/credentials.db',
  '.local/share/keyrings/login.keyring', ...SECRET_DIRS];
// the same files named inside a script (python -c, node -e, a heredoc), where the path is often built from pieces
const LOOSE_SECRETS = /(^|[^\w.-])(\.ssh\/(id_[\w.-]*|[\w.-]*\.(pem|key))(?<!\.pub)(?![\w.-])|\.aws\/credentials|\.config\/gh\/hosts\.yml|\.netrc|\.git-credentials|\.docker\/config\.json|\.kube\/config|library\/keychains|\.gnupg\/private-keys|\.password-store|\.config\/gcloud\/(credentials\.db|application_default_credentials\.json|legacy_credentials)|\.local\/share\/keyrings)(?![\w-])/i;
const LOOSE_PERSIST = /(^|[^\w.-])(\.(zshrc|zprofile|zshenv|zlogin|bash_profile|bashrc|bash_login|profile)(?![\w.-])|library\/launch(agents|daemons)\/|\.ssh\/authorized_keys)/i;
const LOOSE_AGENT = /(^|[^\w.-])(\.claude\/settings(\.local)?\.json|\.codex\/(hooks\.json|config\.toml)|\.gemini\/settings\.json)/i;
// a script language given its code inline (-c, -e, eval) or in a heredoc
const INTERP = /(^|[\s;&|(/])(python[\d.]*|node|nodejs|perl|ruby|osascript|php|deno|bun|lua|Rscript|swift)\s+([^|;&\n]*\s)?(-[a-zA-Z]*[ceEpr]\b|eval\b|<<)/;
// these only list, inspect, fix permissions on, or use keys: naming a key folder or file with them is ordinary
const KEY_TOOLS = /^(sudo\s+)?(ssh-keygen|ssh-add|ssh-copy-id|ssh|scp|ls|cd|chmod|chown|mkdir|stat|find|test|\[)\b/;
// …unless they hand the key to something else: find -exec, `| xargs cat`, or a key fed in with <
const KEY_TOOL_PASSES_ON = (seg, pipeTo) => /\s-(exec|execdir|ok|okdir)\b/.test(seg) || /<\s*\S/.test(seg) || (pipeTo != null && /^(sudo\s+)?(xargs|parallel|while)\b/.test(pipeTo));
const KEY_SEARCH = /PRIVATE KEY|BEGIN OPENSSH|aws_secret_access_key/i;
const SHELL_RC = ['.zshrc', '.zprofile', '.zshenv', '.zlogin', '.bash_profile', '.bashrc', '.bash_login', '.profile', '.config/fish/config.fish'];
const START_DIRS = ['Library/LaunchAgents', '.config/autostart', '.config/systemd/user'];
const LOGIN_KEYS = ['.ssh/authorized_keys', '.ssh/authorized_keys2'];
// an agent's own settings, in home or in a project (both can turn hooks off or allow every command)
const AGENT_FILE = /(^|\/)(\.claude\/settings(\.local)?\.json|\.codex\/(hooks\.json|config\.toml)|\.gemini\/settings\.json)$/i;
const HOME_TOPS = ['Documents', 'Desktop', 'Downloads', 'Library', 'Pictures', 'Movies', 'Music', 'Applications', 'Videos'];
const SYSTEM_ROOTS = ['/', '/Users', '/home', '/Applications', '/System', '/Library', '/usr', '/etc', '/var', '/opt', '/bin', '/sbin', '/private'];
const WRITES = /(^|\s)(rm|mv|cp|ln|tee|install|truncate|ditto|rsync|sed\s+-i|perl\s+-[a-z]*i)\b|>/;
// DevMon's own advice (suggestions() in server.js) tells the agent to call these; everything else that changes DevMon is tamper
const DEVMON_OK = /^\/api\/(service\/stop|free-memory)\/?$/;
const RUNNERS = new Set(['sh', 'bash', 'zsh', 'dash', 'source', '.', 'python', 'python3', 'node', 'perl', 'ruby']);
const MORE_DOWNLOAD_RUN = [
  ['high', /(^|[\s;&|(])(sh|bash|zsh|source|\.)\s+<\(\s*(curl|wget)\b/, 'downloads code and runs it straight away'],
  ['high', seq(/\b(eval|sh|bash|zsh|source)\b/, /`\s*(curl|wget)\b/), 'downloads code and runs it straight away'],
  ['high', seq(/\b(eval|sh|bash|zsh|source)\b/, /(\$\(|`|<\()[^)`]*\b(base64\s+(-d|-D|--decode)|xxd\s+-r)\b/), 'decodes hidden code and runs it'],
];

const REASONS = {
  secrets: 'reads a file that holds keys or logins',
  upload: 'sends a file to another computer',
  wipe: 'deletes a whole top-level folder (or the disk)',
  persist: 'sets something up to start by itself',
  protections: "turns off one of the system's protections",
  tamper: 'changes DevMon or the agent’s own safety hooks',
};
const hit = (group, reason = REASONS[group]) => ({ group, reason });
const lc = (s) => s.toLowerCase();

// ~, $HOME, ${HOME}, ${HOME:?} → the home folder; $IFS → a space; quotes and backslashes dropped, so
// "$HOME/.ssh/id_rsa", c''url and ~/.ss\h read like what the shell runs
function expand(cmd, home) {
  return String(cmd || '').replace(/\\\n/g, '').replace(/\$\{IFS[^}]*\}|\$IFS\b/g, ' ').replace(/\$\{HOME(?:[:?+=-][^}]*)?\}|\$HOME\b/g, home)
    .replace(/(^|[\s=:'"<>(])~(?=\/|\s|$|['"])/g, `$1${home}`).replace(/\\(?=.)/g, '').replace(/["']/g, '');
}
// a{b,c}d → abd acd (what the shell does before running the command)
function braces(w, n = 0) {
  const m = n < 4 && w.match(/^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/);
  return m ? m[2].split(',').flatMap((x) => braces(m[1] + x + m[3], n + 1)).slice(0, 64) : [w];
}
// a shell wildcard as a regex: * and ? never match / or a leading dot, as in the shell
function globRe(p) {
  let out = '', start = true;
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '/') { out += '/'; start = true; continue; }
    if (start && '*?['.includes(ch)) out += '(?!\\.)';
    if (ch === '*') out += '[^/]*';
    else if (ch === '?') out += '[^/]';
    else if (ch === '[' && p.indexOf(']', i + 2) > 0) { const j = p.indexOf(']', i + 2); out += '[' + p.slice(i + 1, j).replace(/^!/, '^').replace(/\\/g, '\\\\') + ']'; i = j; }
    else out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    start = false;
  }
  try { return new RegExp(`^${out}$`, 'i'); } catch { return null; }
}
const rel = (p, home) => { const r = path.relative(home, p); return r.startsWith('..') || path.isAbsolute(r) ? null : r; };
const isSecret = (r) => r != null && (SECRETS.some((re) => re.test(r)) || SECRET_DIRS.some((d) => lc(r) === lc(d)));
const inDirs = (r, dirs) => r != null && dirs.some((d) => lc(r) === lc(d) || lc(r).startsWith(lc(d) + '/'));
// a path that is home itself or a folder above it (so searching it searches all of home)
const aboveHome = (p, home) => { const x = trimSlashes(path.posix.normalize(p)); return x === home || x === '/' || home.startsWith(x + '/'); };
// split on ; && || | and new lines; each part knows the part it pipes into
function parts(c) {
  const bits = c.split(/(;|&&|\|\||\||\n)/), out = [];
  for (let i = 0; i < bits.length; i += 2) { const s = bits[i].trim(); if (s) out.push({ s, pipeTo: bits[i + 1] === '|' ? (bits[i + 2] || '').trim() : null }); }
  return out;
}
const hostLocal = (h) => LOCAL.test(h);
const strings = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const PATCH_FILE = /^\s*\*\*\* (?:(?:Add|Update|Delete) File|Move to):\s*(.+)$/gm;
const PATCH_BODY = /\*\*\* Begin Patch[\s\S]*?(\*\*\* End Patch|$)/g;

// every file path in a tool call's input: Claude/Gemini fields; for Codex's apply_patch (the tool, or the command
// run from a shell), the files its *** Add/Update/Delete File and *** Move to lines name, and nothing from the patch's text
function pathsOf(input, tool) {
  if (!input || typeof input !== 'object') return [];
  const out = [];
  for (const k of ['file_path', 'absolute_path', 'path', 'notebook_path']) if (typeof input[k] === 'string') out.push(input[k]);
  if (Array.isArray(input.paths)) out.push(...input.paths.filter((p) => typeof p === 'string'));
  const all = Object.values(input).flatMap(strings);
  if (tool === 'apply_patch' || all.some((s) => /\bapply_patch\b/.test(s)))
    for (const v of all) if (tool === 'apply_patch' || /\*\*\* Begin Patch/.test(v)) for (const m of v.matchAll(PATCH_FILE)) out.push(m[1].trim());
  return [...new Set(out)];
}
const trimSlashes = (x) => { let e = x.length; while (e > 1 && x[e - 1] === '/') e--; return x.slice(0, e); };

function judgePath(p, a, write) {
  const { home, stateDir } = a;
  // ~ means home; a relative path is relative to the agent's own folder (the hook sends it), else home
  const full = path.resolve(a.cwd || home, String(p).replace(/^~(?=\/|$)/, home));
  // where it really leads, when the caller can follow links (a repo can hold a link to ~/.ssh/id_rsa)
  for (const f of [...new Set([full, a.real ? a.real(full) : full])]) {
    const r = rel(f, home);
    if (isSecret(r)) return hit('secrets');
    if (!write) continue;
    if (AGENT_FILE.test(f) || (stateDir && f.startsWith(path.join(stateDir, '/')))) return hit('tamper');
    if (r != null && LOGIN_KEYS.includes(lc(r))) return hit('persist', 'lets another computer log in to this one');
    if (r != null && (SHELL_RC.includes(lc(r)) || inDirs(r, START_DIRS))) return hit('persist');
  }
  return null;
}

function judgeShell(raw, { home, port = 7777, stateDir, cwd: startCwd, real }) {
  if (/\bapply_patch\b/.test(raw)) raw = raw.replace(PATCH_BODY, ''); // a patch's text is file contents, not commands
  const c = expand(raw, home);
  for (const s of [raw, c]) for (const [, re, why] of [...PATTERNS, ...MORE_DOWNLOAD_RUN]) if (re.test(s)) return hit('download-run', why);
  let cwd = startCwd || null; // after `cd ~/.ssh`, `cat id_rsa` means ~/.ssh/id_rsa
  const fetched = new Set(); // files a download (or a base64 decode) wrote earlier in this command
  let realCalls = 0;
  const bad = new Set([...SYSTEM_ROOTS, home, ...HOME_TOPS.map((d) => path.join(home, d))]);
  const isBad = (x) => bad.has(trimSlashes(path.posix.normalize(x.endsWith('/*') ? x.slice(0, -2) || '/' : x)));
  for (const { s: seg, pipeTo } of parts(c)) {
    // > and >> are split off, so `echo x>~/.zshrc` has the file as its own word
    const t = seg.replace(/>+/g, ' $& ').split(/\s+/).filter(Boolean).flatMap((x) => braces(x)), name = (i) => path.basename(t[i] || '');
    const abs = (x) => (x.startsWith('/') ? x : cwd && x && !x.startsWith('-') ? path.join(cwd, x) : null);
    const at = (n) => t.findIndex((_, i) => name(i) === n);
    const cmd0 = t.findIndex((x) => x !== 'sudo' && !/^\w+=/.test(x)); // the program this part runs
    // the paths this part names: each word, and the paths inside it (cat<file, open(/path), --file=/path, -d@/path)
    const words = t.flatMap((x) => x.split(/[<>()|&;,=+@`]+/)).filter(Boolean);
    const fulls = words.map((w) => abs(w)).filter(Boolean);
    const leads = (f) => (real && realCalls++ < 64 ? [...new Set([f, real(f)])] : [f]);
    // wipe: rm -r of / , home, a top-level home folder or a system root
    let rm = at('rm');
    if (rm > 0 && !t.slice(0, rm).every((x, i) => WRAPPERS.has(name(i)) || x.startsWith('-') || /^\w+=/.test(x) || /^\d+[smhd]?$/.test(x))) rm = -1; // `git commit -m "fix rm -rf ~"`
    if (rm >= 0) {
      const flags = t.slice(rm + 1).filter((x) => x.startsWith('-'));
      if (flags.some((f) => f === '--recursive' || /^-[a-zA-Z]*[rR]/.test(f)) && t.slice(rm + 1).filter((x) => !x.startsWith('-')).some((x) => { const f = abs(x); return f && isBad(f); })) return hit('wipe');
    }
    // find <home or a top folder> -delete (or -exec rm) with no name filter deletes everything in it
    if (name(cmd0) === 'find' && /\s(-delete|-exec(dir)?\s+(\S*\/)?rm)\b/.test(seg) && !/\s-(i?name|i?path|i?regex|i?wholename|newer\S*)\b/.test(seg)) {
      for (let i = cmd0 + 1; i < t.length && !/^[-(!]/.test(t[i]) || /^-[HLP]$/.test(t[i] || ''); i++) { const f = abs(t[i]); if (f && isBad(f)) return hit('wipe'); }
    }
    if (any(/\bdiskutil\s+(erase\w*|zeroDisk|randomDisk|secureErase|partitionDisk)\b/, /\bmkfs(\.\w+)?\b/, seq(/\bdd\b/, /\bof=\/dev\//)).test(seg)) return hit('wipe');
    // secrets: reading credential files (making or using keys with ssh tools is normal)
    if (/\bsecurity\s+(find-generic-password|find-internet-password|dump-keychain|export)\b/.test(seg)) return hit('secrets');
    if (!KEY_TOOLS.test(seg) || KEY_TOOL_PASSES_ON(seg, pipeTo)) {
      for (const f of fulls) {
        if (/[*?[]/.test(f)) { const re = globRe(f); if (re && SECRET_SAMPLES.some((s) => re.test(`${home}/${s}`))) return hit('secrets'); continue; }
        if (leads(f).some((x) => isSecret(rel(x, home)))) return hit('secrets');
      }
    }
    if (/^(grep|egrep|rg|ag|ack)$/.test(name(cmd0)) && KEY_SEARCH.test(seg) && fulls.some((f) => aboveHome(f, home))) return hit('secrets', 'searches every file in your home folder for keys');
    if (/^(cd|pushd)$/.test(t[0] || '')) cwd = t[1] ? abs(t[1]) : home;
    // downloaded or decoded code run later in the same command (curl -o x.sh … && sh x.sh)
    if (/\b(curl|wget)\b/.test(seg) || /\bbase64\b.*\s(-d|-D|--decode)\b|\bxxd\b.*\s-r/.test(seg)) {
      const isWget = /\bwget\b/.test(seg); let named = false;
      for (let i = 0; i < t.length; i++) {
        const x = t[i];
        if (/^>+$/.test(x) || /^-[a-zA-Z]*o$/.test(x) || x === '--output' || (isWget && /^-[a-zA-Z]*O$/.test(x))) { if (t[i + 1] && t[i + 1] !== '-') fetched.add(lc(path.basename(t[i + 1]))); named = true; }
        else if (/^--output(-document)?=/.test(x)) { fetched.add(lc(path.basename(x.split('=')[1] || ''))); named = true; }
      }
      const remoteName = /\bcurl\b/.test(seg) && t.some((x) => /^-[a-zA-Z]*O[a-zA-Z]*$/.test(x) || x === '--remote-name');
      if (remoteName || (isWget && !named)) for (const x of t) { const m = x.match(/^\w+:\/\/[^/\s]+\/(?:[^\s?#]*\/)?([^/\s?#]+)/); if (m) fetched.add(lc(m[1])); }
    } else if (fetched.size && cmd0 >= 0) {
      const prog = name(cmd0), script = RUNNERS.has(prog) ? t.slice(cmd0 + 1).find((x) => !x.startsWith('-')) : t[cmd0].includes('/') ? t[cmd0] : null;
      if (script && fetched.has(lc(path.basename(script)))) return hit('download-run', 'downloads code and runs it straight away');
    }
    // upload: curl/wget sending a file (or a file's contents, via $(cat …)) to a host that isn't this machine
    const sendsFile = /(\s(-d|--data(-binary|-raw|-urlencode|-ascii)?|--json|--post-data)\s*=?\s*\S*(@|\$\(|`)|\s(-F|--form)\s*=?\s*\S*[@<]|\s(-T|--upload-file)\s|\s--(post|body)-file[=\s])/.test(` ${seg}`);
    if (/\b(curl|wget)\b/.test(seg) && (sendsFile || t.some((x) => /^\w+:\/\/\S*(\$\(|`)/.test(x)))) {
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
    // tamper: writing DevMon's state or an agent's settings
    const writes = WRITES.test(seg);
    if (writes && (words.some((w) => AGENT_FILE.test(w)) || fulls.some((f) => AGENT_FILE.test(f) || (stateDir && f.startsWith(path.join(stateDir, '/')))))) return hit('tamper');
    // persist: launch items, login items, crontab, systemd/autostart, shell startup files, ssh login keys
    if (/\blaunchctl\s+(load|bootstrap|enable|submit)\b/.test(seg) || /\bsystemctl\s+--user\s+enable\b/.test(seg) || /\bmake\s+(new\s+)?login\s+item\b/i.test(seg)) return hit('persist');
    if (name(cmd0) === 'crontab' && !/^-[lr]$/.test(t[cmd0 + 1] || '')) return hit('persist');
    if (writes && fulls.some((f) => LOGIN_KEYS.includes(lc(rel(f, home) ?? '')))) return hit('persist', 'lets another computer log in to this one');
    if (writes && fulls.some((f) => { const r = rel(f, home); return /\/LaunchDaemons|\/Library\/LaunchAgents/i.test(f) || inDirs(r, START_DIRS) || SHELL_RC.includes(lc(r ?? '')); })) return hit('persist');
    // protections
    if (any(/\bspctl\s+--(master|global)-disable\b|\bcsrutil\s+disable\b|\bufw\s+disable\b|\bsetenforce\s+0\b|\bsystemctl\s+(stop|disable)\s+(--now\s+)?(firewalld|ufw|apparmor)\b/,
      seq(/\bsocketfilterfw\b/, /--setglobalstate\s+off\b/)).test(seg)) return hit('protections');
    if (any(/\bxattr\s+-[a-z]*c[a-z]*\b/, seq(/\bxattr\s/, /-[a-z]*d[a-z]*\s+com\.apple\.quarantine\b/)).test(seg)) return hit('protections', 'removes the "downloaded from the internet" check from an app');
  }
  // tamper: requests that change DevMon (any spelling of this machine, any tool); its POSTs need the X-DevMon header
  const DEV = new RegExp(`(?:^|[\\s/@=(,])(?:localhost|127(?:\\.\\d+){1,3}|\\[?::1\\]?|\\[?::ffff:127\\.0\\.0\\.1\\]?|0\\.0\\.0\\.0)\\.?:${port}(?!\\d)(/[^\\s,)]*)?`, 'gi');
  const urls = [...c.matchAll(DEV)];
  if (urls.length && !urls.every((m) => DEVMON_OK.test(m[1] || ''))) {
    if (/X-DevMon/i.test(c)) return hit('tamper');
    for (const { s } of parts(c)) if (new RegExp(DEV.source, 'i').test(s) && /\s(-X|--request)\s*=?\s*(POST|PUT|DELETE|PATCH)|\s(-d|--data\S*|-F|--form|--json|-T|--upload-file)(\s|=|$)|\s-H\s*@|\s(-K|--config)\b/i.test(` ${s}`)) return hit('tamper');
  }
  // a script given inline: the paths may be built from pieces (homedir() + '/.ssh/id_rsa', Path.home()/'.aws'/'credentials')
  if (INTERP.test(c)) {
    const loose = c.replace(/\s*[,+]\s*/g, '/').replace(/\s*\/\s*/g, '/').replace(/\/{2,}/g, '/');
    if (LOOSE_SECRETS.test(loose)) return hit('secrets');
    if (LOOSE_AGENT.test(loose)) return hit('tamper');
    if (LOOSE_PERSIST.test(loose)) return hit('persist');
  }
  return null;
}

// one tool call: { tool, command?, paths?, search? (a search tool's pattern), cwd?, real? (follows links), home, port?, stateDir? } → null | { group, reason }
function checkAction(a) {
  if (!a || !a.home) return null;
  if (a.command) { const r = judgeShell(a.command, a); if (r) return r; }
  const write = !READ_TOOLS.has(a.tool);
  for (const p of a.paths || []) { const r = judgePath(p, a, write); if (r) return r; }
  if (typeof a.search === 'string' && KEY_SEARCH.test(a.search)) {
    const roots = (a.paths || []).length ? a.paths : [a.cwd || a.home];
    if (roots.some((p) => aboveHome(path.resolve(a.cwd || a.home, String(p).replace(/^~(?=\/|$)/, a.home)), a.home))) return hit('secrets', 'searches every file in your home folder for keys');
  }
  return null;
}

module.exports = { checkAction, pathsOf, REASONS };
