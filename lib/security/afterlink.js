// Security step 6: after a bad link. Pure rules for the traces a malicious link usually leaves on a Mac: browser
// extensions, notification permissions, downloads, commands it talked you into running, proxy/DNS/hosts changes and
// configuration profiles. Every item: { id, group, level: high|medium|info, label, file?, why: [], how, settings?, trash? }.
// It reads and explains; it never changes anything.
const crypto = require('crypto');
const AGENT = require('./agent.js');

const DAY = 86400e3, RECENT_DAYS = 30;
const idOf = (...parts) => 'link:' + crypto.createHash('sha1').update(parts.join('\0')).digest('hex').slice(0, 16);
const item = (group, key, o) => ({ id: idOf(group, key), group, ...o });
const lower = (lv) => ({ high: 'medium', medium: 'info', info: 'info' })[lv];

// ---------- browser extensions (Chromium browsers) ----------
// location: how it got there (Chromium's codes). 5 and 10 are part of the browser itself.
const LOC = { 1: 'store', 2: 'external', 3: 'external', 4: 'folder', 5: 'builtin', 6: 'external', 7: 'policy', 8: 'folder', 9: 'policy', 10: 'builtin' };
const BROAD = /^(<all_urls>|\*:\/\/\*\/\*|https?:\/\/\*\/\*|\*:\/\/\*\/|https?:\/\/\*\/)$/;
function extName(manifest, messages) {
  const n = String(manifest?.name || '');
  const m = n.match(/^__MSG_(\w+)__$/);
  if (!m) return n;
  const k = Object.keys(messages || {}).find((x) => x.toLowerCase() === m[1].toLowerCase());
  return (k && messages[k].message) || n;
}
function judgeExtension(e) {
  const how = LOC[e.location] || (e.fromStore ? 'store' : 'external');
  if (how === 'builtin') return null;
  const broad = [...(e.permissions || []), ...(e.hostPermissions || []), ...(e.contentMatches || [])].some((p) => BROAD.test(String(p)));
  const why = [], name = e.name || e.id;
  let level = null;
  if (how === 'policy') {
    level = e.fromStore && !broad ? 'medium' : 'high';
    why.push('installed by a policy, so it can\'t be removed in the browser: an organisation does this on work Macs, and adware does it on personal ones to lock itself in');
  } else if (how === 'folder') {
    level = broad ? 'high' : 'medium';
    why.push('loaded from a folder (developer mode), not from the store');
  } else if (!e.fromStore) {
    level = broad ? 'high' : 'medium';
    why.push('added from outside the store (by a program, not from the store page)');
  }
  if (broad) { why.push('can read and change every site you visit, including what you type'); level ||= 'info'; }
  if (!level) return null;
  if (e.enabled === false) { level = lower(level); why.push('turned off at the moment'); }
  const settingsHow = how === 'policy'
    ? 'On a work or school Mac, ask whoever manages it. On a personal Mac: System Settings → Privacy & Security → Profiles, remove the profile that installs it, then remove the extension.'
    : `In ${e.browser}, open the menu → Extensions → Manage extensions, and remove "${name}" if you don't know it.`;
  return item('extensions', `${e.browser}|${e.profile}|${e.id}|${e.version}|${e.location}|${broad}`, { level, label: `${name} (${e.browser}${e.profile && e.profile !== 'Default' ? `, ${e.profile}` : ''})`, file: e.path, why, how: settingsHow });
}

// ---------- notification permissions ----------
const fromWinTime = (us) => Number(us) / 1000 - 11644473600000; // Chrome: microseconds since 1601
function judgeNotifications({ browser, profile, sites }, now = Date.now()) {
  const own = /^https?:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\]|[^/:]+\.(local|localhost|test))(:\d+)?$/i; // your own dev servers, not websites
  const allowed = (sites || []).filter(([k, v]) => v && v.setting === 1 && !own.test(String(k).split(',')[0])).map(([k, v]) => ({ site: String(k).split(',')[0].replace(/:443$/, ''), at: v.last_modified ? fromWinTime(v.last_modified) : 0 }));
  if (!allowed.length) return null;
  const recent = allowed.filter((a) => a.at && now - a.at <= RECENT_DAYS * DAY);
  const list = (recent.length ? recent : allowed).map((a) => a.site);
  return item('notifications', `${browser}|${profile}|${allowed.map((a) => a.site).sort().join(',')}`, {
    level: recent.length ? 'medium' : 'info',
    label: `${allowed.length} site${allowed.length > 1 ? 's' : ''} may show notifications (${browser}${profile && profile !== 'Default' ? `, ${profile}` : ''})`,
    why: [recent.length ? `allowed in the last ${RECENT_DAYS} days: ${list.slice(0, 6).join(', ')}${list.length > 6 ? '…' : ''}` : `${list.slice(0, 6).join(', ')}${list.length > 6 ? '…' : ''}`,
      'pop-ups that appear after a bad link ("your Mac is infected", prizes, fake updates) usually come from a site allowed here'],
    how: `In ${browser}: Settings → Privacy and security → Site settings → Notifications, and remove sites you don't know.`,
  });
}

// ---------- recent downloads ----------
const KINDS = [[/\.(command|sh|bash|zsh|tool|terminal|scpt|applescript|scptd|workflow)$/i, 'script'], [/\.app$/i, 'app'], [/\.dmg$/i, 'dmg'], [/\.(m?pkg)$/i, 'pkg']];
const kindOf = (name) => (KINDS.find(([re]) => re.test(name)) || [])[1] || null;
const hostOf = (u) => { try { return new URL(u).host; } catch { return null; } };
function judgeDownload(d, now = Date.now()) {
  if (!d.kind || now - d.mtime > RECENT_DAYS * DAY) return null;
  const from = (d.from || []).map(hostOf).filter(Boolean)[0];
  const when = `downloaded ${new Date(d.mtime).toISOString().slice(0, 10)}${from ? ` from ${from}` : ''}`;
  if (d.kind === 'script') return item('downloads', `${d.path}|${d.mtime}`, { level: 'high', label: d.name, file: d.path, trash: true,
    why: [`a script ${when}`, '"open this to install" or "paste this in Terminal" scripts are how Mac password stealers usually start'],
    how: "If you didn't mean to download it, move it to the Trash. If you opened it, follow the steps in \"I clicked a bad link\"." });
  if (d.signature === 'rejected' || d.signature === 'unsigned') return item('downloads', `${d.path}|${d.mtime}|${d.signature}`, { level: 'medium', label: d.name, file: d.path, trash: true,
    why: [`${d.kind === 'app' ? 'an app' : d.kind === 'dmg' ? 'a disk image' : 'an installer'} ${when}`, d.signature === 'unsigned' ? 'not signed by any developer' : "macOS's Gatekeeper doesn't accept its signature (not from an identified developer, or not checked by Apple)"],
    how: "Keep it only if you trust where it came from. Fake installers (\"update your player\", cracked apps) look exactly like this. Move it to the Trash if you don't." });
  return null;
}

// ---------- commands in shell history ----------
const KNOWN_INSTALLERS = /\b(raw\.(githubusercontent|github)\.com\/(Homebrew|nvm-sh|ohmyzsh|robbyrussell)\/|brew\.sh|sh\.rustup\.rs|bun\.sh\/install|deno\.land\/install|astral\.sh\/uv|install\.python-poetry\.org|get\.sdkman\.io|claude\.ai\/install|get\.docker\.com|fnm\.vercel\.app|get\.volta\.sh|sdk\.cloud\.google\.com)/i;
const mask = (s) => s.replace(/[A-Za-z0-9_\-]{24,}/g, (t) => `${t.slice(0, 4)}…`).slice(0, 200);
function judgeHistory(lines, { home, file }) {
  const out = new Map();
  for (const raw of lines.slice(-3000)) {
    const m = String(raw).match(/^: (\d{9,11}):\d+;(.*)$/), cmd = (m ? m[2] : String(raw)).trim(), at = m ? +m[1] * 1000 : null;
    if (!cmd) continue;
    let level = null, why = null;
    if (/osascript\b.*hidden answer|osascript\b.*default answer.*password/i.test(cmd)) { level = 'high'; why = 'shows a password prompt from a script: stealers ask for your Mac password this way, then read your saved passwords'; }
    else if (/base64\s+(-d|-D|--decode)\b.*\|\s*(sh|bash|zsh|osascript|python3?)\b/.test(cmd)) { level = 'high'; why = 'decodes hidden text and runs it: a way to hide what a command really does'; }
    else if (/\bxattr\b.*(-d|-c|-r?d)\b.*com\.apple\.quarantine|\bxattr\s+-c?r?c\b/.test(cmd)) { level = 'medium'; why = "removes macOS's \"downloaded from the internet\" mark, which skips Gatekeeper's check of that app"; }
    else if (!KNOWN_INSTALLERS.test(cmd) && AGENT.checkAction({ command: cmd, home, tool: 'Bash' })?.group === 'download-run') { level = 'high'; why = 'downloads code from the internet and runs it straight away'; }
    if (!level) continue;
    const label = mask(cmd), key = label;
    const prev = out.get(key);
    if (prev) { if (at && (!prev.at || at > prev.at)) prev.at = at; continue; }
    out.set(key, { level, label, why, at });
  }
  return [...out.values()].map((x) => item('history', `${file}|${x.label}`, {
    level: x.level, label: x.label, file,
    why: [x.why, x.at ? `last run ${new Date(x.at).toISOString().slice(0, 16).replace('T', ' ')}` : 'in your shell history'],
    how: "If a website, a pop-up or a message told you to run this, assume it ran something harmful: follow \"I clicked a bad link\". If you ran it yourself on purpose, trust it.",
  }));
}

// ---------- network: proxy, DNS, hosts ----------
const kv = (text) => Object.fromEntries([...String(text).matchAll(/^\s*(\w+)\s*:\s*(.+?)\s*$/gm)].map((m) => [m[1], m[2]]));
const LOCAL_HOST = /^(127\.|localhost$|::1$|0\.0\.0\.0$)/;
function judgeProxy(text) {
  const k = kv(text), used = [];
  for (const [p, label] of [['HTTP', 'web'], ['HTTPS', 'secure web'], ['SOCKS', 'SOCKS']]) if (k[`${p}Enable`] === '1' && k[`${p}Proxy`]) used.push({ label, at: `${k[`${p}Proxy`]}${k[`${p}Port`] ? `:${k[`${p}Port`]}` : ''}`, host: k[`${p}Proxy`] });
  const pac = k.ProxyAutoConfigEnable === '1' ? k.ProxyAutoConfigURLString || 'a setup file' : null;
  if (!used.length && !pac) return null;
  const local = !pac && used.every((u) => LOCAL_HOST.test(u.host));
  const why = [...[...new Set(used.map((u) => u.at))].map((a) => `your ${used.filter((u) => u.at === a).map((u) => u.label).join(' and ')} traffic goes through ${a}`), ...(pac ? [`a proxy set-up file decides where your traffic goes: ${pac}`] : [])];
  if (local) why.push('it is a program on this Mac (a debugging proxy or a VPN app)');
  else why.push('a proxy can see and change what you browse; malware sets one to watch your traffic');
  return item('network', `proxy|${why.join('|')}`, { level: local ? 'info' : 'medium', label: 'Web proxy is on', why, settings: 'proxy',
    how: "If you, your VPN or your work didn't set this: System Settings → Network → (your connection) → Details → Proxies, and turn it off." });
}
const PRIVATE_IP = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|fe80:|fd|fc|::1$)/i;
const KNOWN_DNS = new Set(['1.1.1.1', '1.0.0.1', '8.8.8.8', '8.8.4.4', '9.9.9.9', '149.112.112.112', '208.67.222.222', '208.67.220.220', '94.140.14.14', '94.140.15.15', '76.76.2.0', '76.76.10.0', '185.228.168.9', '185.228.169.9', '1.1.1.2', '1.0.0.2', '1.1.1.3', '1.0.0.3', '2606:4700:4700::1111', '2606:4700:4700::1001', '2001:4860:4860::8888', '2001:4860:4860::8844', '2620:fe::fe', '2620:fe::9']);
// servers: { network service: [DNS servers set by hand] } (servers given by the router aren't judged)
function judgeDns(servers) {
  const odd = [];
  for (const [svc, list] of Object.entries(servers || {})) for (const ip of list || []) if (!PRIVATE_IP.test(ip) && !KNOWN_DNS.has(ip)) odd.push(`${ip} (${svc})`);
  if (!odd.length) return null;
  return item('network', `dns|${odd.join(',')}`, { level: 'medium', label: 'DNS set by hand to an unknown server', settings: 'proxy',
    why: [`DNS set by hand: ${odd.join(', ')}`, "it isn't your router or a well-known DNS service; malware changes DNS so that real addresses open fake sites"],
    how: "If you or your VPN didn't set it: System Settings → Network → (your connection) → Details → DNS, and remove these servers." });
}
const DEFAULT_HOSTS = /^(localhost|broadcasthost|ip6-localhost|ip6-loopback)$/;
const LOGIN_DOMAINS = /(^|\.)(apple\.com|icloud\.com|google\.com|gmail\.com|googleapis\.com|microsoft\.com|live\.com|outlook\.com|office\.com|github\.com|paypal\.com|facebook\.com|instagram\.com|whatsapp\.com|amazon\.[a-z.]+|binance\.com|coinbase\.com|metamask\.io|chase\.com|hdfcbank\.com|icicibank\.com|onlinesbi\.sbi|sbi\.co\.in|bankofamerica\.com|wellsfargo\.com|npmjs\.org|npmjs\.com)$/i;
const UPDATE_DOMAINS = /(^|\.)(swscan\.apple\.com|swdist\.apple\.com|swcdn\.apple\.com|mesu\.apple\.com|xp\.apple\.com|gdmf\.apple\.com|updates\.cdn-apple\.com|ocsp\.apple\.com|update\.googleapis\.com|tools\.google\.com|malwarebytes\.com|avast\.com|avg\.com|norton\.com|mcafee\.com|bitdefender\.com|kaspersky\.com|sophos\.com|intego\.com|objective-see\.org)$/i;
function judgeHosts(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const t = line.replace(/#.*/, '').trim().split(/\s+/);
    if (t.length < 2) continue;
    const [ip, ...names] = t, block = /^(0\.0\.0\.0|127\.\d+\.\d+\.\d+|::1?|::0)$/.test(ip) || /^fe80::1/.test(ip);
    for (const n of names) {
      if (DEFAULT_HOSTS.test(n)) continue;
      if (block) {
        if (UPDATE_DOMAINS.test(n)) out.push(item('network', `hosts|${ip}|${n}`, { level: 'high', label: `${n} is blocked in /etc/hosts`, file: '/etc/hosts',
          why: ['it blocks updates or security tools; malware does this so it can\'t be found or removed'], how: 'Remove the line from /etc/hosts: in Terminal, sudo nano /etc/hosts, delete it, save.' }));
        continue; // blocking ads or trackers is fine
      }
      const login = LOGIN_DOMAINS.test(n);
      out.push(item('network', `hosts|${ip}|${n}`, { level: login ? 'high' : 'medium', label: `${n} → ${ip} in /etc/hosts`, file: '/etc/hosts',
        why: [login ? `sends ${n} to ${ip} instead of the real site: a classic way to show a fake login page` : `sends ${n} to ${ip}; fine if you added it for development`],
        how: `If you didn't add it: in Terminal, sudo nano /etc/hosts, delete the line with ${n}, save.` }));
    }
  }
  return out;
}

// ---------- configuration profiles ----------
function judgeEnrollment(text) {
  const k = String(text);
  if (!/MDM enrollment:\s*Yes/i.test(k) && !/Enrolled via DEP:\s*Yes/i.test(k)) return null;
  return item('profiles', `mdm|${k.trim()}`, { level: 'medium', label: 'This Mac is managed by an organisation (MDM)', settings: 'profiles',
    why: ['an organisation can install apps, change settings and see information on a managed Mac'],
    how: "Expected on a work or school Mac. On a personal Mac you didn't enroll, this is serious: System Settings → Privacy & Security → Profiles, remove it, and change your passwords." });
}
const BROWSER_DOMAINS = { 'com.google.Chrome': 'Google Chrome', 'com.brave.Browser': 'Brave', 'com.microsoft.Edge': 'Microsoft Edge', 'org.mozilla.firefox': 'Firefox', 'com.apple.Safari': 'Safari', 'company.thebrowser.Browser': 'Arc', 'com.vivaldi.Vivaldi': 'Vivaldi', 'org.chromium.Chromium': 'Chromium' };
function judgeManaged(files, enrolled) {
  return [...new Set(files.map((f) => String(f).replace(/\.plist$/, '')))].filter((d) => BROWSER_DOMAINS[d]).map((d) => item('profiles', `managed|${d}|${enrolled}`, {
    level: enrolled ? 'info' : 'medium', label: `A profile controls ${BROWSER_DOMAINS[d]}'s settings`, file: `/Library/Managed Preferences/${d}.plist`, settings: 'profiles',
    why: ['a configuration profile sets this browser\'s extensions, home page, search engine or proxy, and you can\'t change them in the browser', enrolled ? 'this Mac is managed by an organisation, so this is probably theirs' : 'adware installs profiles like this to lock its search engine and extensions in'],
    how: 'On a personal Mac: System Settings → Privacy & Security → Profiles, remove profiles you didn\'t add, then restart the browser.' }));
}
// `profiles list` (no admin needed): installed profiles' names
function judgeProfiles(text) {
  const byIdx = new Map();
  for (const m of String(text).matchAll(/^(\S+?\[\d+\])\s+attribute:\s+(\w+):\s+(.+)$/gm)) { const e = byIdx.get(m[1]) || byIdx.set(m[1], {}).get(m[1]); e[m[2]] = m[3].trim(); }
  return [...byIdx.values()].filter((e) => e.profileIdentifier).map((e) => item('profiles', `profile|${e.profileIdentifier}`, {
    level: 'medium', label: `Configuration profile: ${e.name || e.profileIdentifier}`, settings: 'profiles',
    why: [`installed profile ${e.profileIdentifier}`, 'profiles can change your browser, proxy, DNS and security settings'],
    how: "Expected if your work, school or a VPN app installed it. Otherwise: System Settings → Privacy & Security → Profiles, select it and remove it." }));
}

const GROUPS = { extensions: 'Browser extensions', notifications: 'Notifications', downloads: 'Recent downloads', history: 'Commands you ran', network: 'Network settings', profiles: 'Configuration profiles' };
const toLookAt = (items) => items.filter((i) => i.level !== 'info' && !i.trusted).length;

module.exports = { judgeExtension, extName, judgeNotifications, judgeDownload, kindOf, judgeHistory, judgeProxy, judgeDns, judgeHosts, judgeEnrollment, judgeManaged, judgeProfiles, toLookAt, GROUPS, RECENT_DAYS };
