// Security, step 5: is the system's own protection on? Pure: takes the raw output of a few read-only commands and
// says on / off / unknown (couldn't check) / info for each. Anything unrecognised is "unknown", never "on".
// Settings links come only from SETTINGS below (the page sends a check id, never a URL).

const SETTINGS = {
  firewall: 'x-apple.systempreferences:com.apple.Network-Settings.extension',
  profiles: 'x-apple.systempreferences:com.apple.Profiles-Settings.extension',
  proxy: 'x-apple.systempreferences:com.apple.Network-Settings.extension',
  filevault: 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension',
  gatekeeper: 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension',
  'security-updates': 'x-apple.systempreferences:com.apple.Software-Update-Settings.extension',
  'software-updates': 'x-apple.systempreferences:com.apple.Software-Update-Settings.extension',
  'remote-login': 'x-apple.systempreferences:com.apple.Sharing-Settings.extension',
  'screen-sharing': 'x-apple.systempreferences:com.apple.Sharing-Settings.extension',
  'file-sharing': 'x-apple.systempreferences:com.apple.Sharing-Settings.extension',
};
const settingsUrl = (id) => (Object.prototype.hasOwnProperty.call(SETTINGS, id) ? SETTINGS[id] : null);
const tri = (text, on, off) => { const t = String(text ?? ''); return on.test(t) ? 'on' : off.test(t) ? 'off' : 'unknown'; };
// url: Linux passes null (there is no settings page to open)
const check = (id, name, state, why, how, url = settingsUrl(id)) => ({ id, name, state, why, how, ...(url && state !== 'on' ? { url } : {}) });
// TCP ports something listens on for other computers, from `netstat -an -p tcp` (macOS) or `ss -Htln` (Linux).
// Listening only on this machine (127.x, ::1: a tunnel, a local tool) isn't sharing anything.
const LOOPBACK = /^(127\.|\[?::1\]?$|localhost$)/;
const listening = (text) => new Set([...String(text || '').matchAll(/(\S+)[.:](\d+)\s+\S+\s+LISTEN\b|LISTEN\s+\d+\s+\d+\s+(\S*?)[.:](\d+)\s/g)]
  .filter((m) => !LOOPBACK.test(m[1] ?? m[3])).map((m) => m[2] || m[4]));
// a SoftwareUpdate key that couldn't be read for some other reason than not being set
const READ_FAILED = '<read failed>';

// Settings an organisation manages (MDM, /Library/Managed Preferences) win over the Mac's own.
function mergeUpdates(managed, local) {
  const m = managed || {}, keys = Object.keys(m).filter((k) => m[k] != null && m[k] !== READ_FAILED);
  return { updates: local ? { ...local, ...Object.fromEntries(keys.map((k) => [k, m[k]])) } : keys.length ? Object.fromEntries(keys.map((k) => [k, m[k]])) : local, updatesManaged: keys };
}
const MANAGED_HOW = 'Your organisation sets this (device management): ask your IT admin to change it.';
function judgeMac(r = {}) {
  const u = r.updates, managed = new Set(r.updatesManaged || []), byOrg = (...keys) => keys.some((k) => managed.has(k));
  // a key macOS hasn't written means its default, which is on; "0" means someone turned it off
  const upd = (...keys) => (!u ? 'unknown' : keys.some((k) => String(u[k] ?? '1').trim() === '0') ? 'off' : keys.some((k) => u[k] === READ_FAILED) ? 'unknown' : 'on');
  const sipCustom = /Custom Configuration/.test(String(r.sip ?? ''));
  const ports = listening(r.netstat);
  const out = [
    check('firewall', 'Firewall', tri(r.firewall, /Firewall is enabled|Firewall is blocking|State = [12]\)/, /Firewall is disabled|State = 0\)/), 'blocks other computers on the network from connecting to programs you didn\'t allow',
      'System Settings → Network → Firewall: turn it on'),
    check('filevault', 'FileVault', tri(r.filevault, /FileVault is On/, /FileVault is Off/), 'encrypts the disk, so a lost or stolen Mac doesn\'t give away your files and keys',
      'System Settings → Privacy & Security → FileVault: Turn On (keep the recovery key somewhere safe)'),
    check('gatekeeper', 'Gatekeeper', tri(r.gatekeeper, /assessments enabled/, /assessments disabled/), 'only opens apps from the App Store or identified developers unless you say otherwise',
      'In Terminal: sudo spctl --global-enable, then System Settings → Privacy & Security → Security: App Store & Known Developers'),
    check('sip', 'System Integrity Protection', sipCustom ? 'off' : tri(r.sip, /status: enabled\.\s*$/m, /status: disabled/),
      sipCustom ? 'is only partly on (Custom Configuration): some of its protections are turned off' : 'stops anything, even with your admin password, from changing macOS itself',
      'Restart into Recovery (hold the power button on Apple silicon), open Terminal there, run csrutil enable, restart', null),
    check('security-updates', 'Security updates', upd('CriticalUpdateInstall', 'ConfigDataInstall'), 'installs security fixes and XProtect (macOS\'s built-in malware list) as soon as they come out',
      byOrg('CriticalUpdateInstall', 'ConfigDataInstall') ? MANAGED_HOW : 'System Settings → General → Software Update → Automatic Updates: turn on "Install Security Responses and system files"'),
    check('software-updates', 'Software updates', upd('AutomaticCheckEnabled', 'AutomaticDownload'), 'checks for and downloads macOS updates, which carry most security fixes',
      byOrg('AutomaticCheckEnabled', 'AutomaticDownload') ? MANAGED_HOW : 'System Settings → General → Software Update → Automatic Updates: turn on "Check for updates" and "Download new updates when available"'),
  ];
  for (const [id, name, port, why] of [['remote-login', 'Remote Login (SSH)', '22', 'anyone on your network with your password can log in to a Terminal on this Mac'],
    ['screen-sharing', 'Screen Sharing', '5900', 'others on your network can ask to see and control this screen'],
    ['file-sharing', 'File Sharing', '445', 'shared folders are reachable from other computers on your network']])
    if (ports.has(port)) out.push(check(id, name, 'info', `is on: ${why}`, 'If you don\'t use it: System Settings → General → Sharing, turn it off'));
  return out;
}

function judgeLinux(r = {}) {
  const enc = r.lsblk == null ? 'unknown' : /\bcrypt\b/.test(r.lsblk) ? 'on' : /\b(disk|part|lvm)\b/.test(r.lsblk) ? 'off' : 'unknown';
  let fw = 'unknown';
  if (r.ufw != null) fw = /^\s*ENABLED\s*=\s*yes\b/m.test(r.ufw) ? 'on' : /^\s*ENABLED\s*=\s*no\b/m.test(r.ufw) ? 'off' : 'unknown';
  if (fw !== 'on' && r.firewalld != null) { const f = String(r.firewalld).trim(); if (f === 'active') fw = 'on'; else if (fw === 'unknown' && /^(inactive|failed)$/.test(f)) fw = 'off'; }
  let up = 'unknown';
  if (r.apt != null) up = /Unattended-Upgrade\s+"1"/.test(r.apt) ? 'on' : /Unattended-Upgrade\s+"0"/.test(r.apt) ? 'off' : 'unknown';
  if (up !== 'on' && r.dnf != null) { const d = String(r.dnf).trim(); if (d === 'enabled') up = 'on'; else if (up === 'unknown' && d === 'disabled') up = 'off'; }
  const out = [
    check('encryption', 'Disk encryption', enc, 'a lost or stolen computer doesn\'t give away your files and keys', 'Usually chosen when installing (LUKS); encrypting an existing disk needs a backup and a reinstall or a tool like cryptsetup-reencrypt', null),
    check('firewall', 'Firewall', fw, 'blocks other computers on the network from connecting to programs you didn\'t allow', 'sudo ufw enable (Ubuntu/Debian) or sudo systemctl enable --now firewalld (Fedora). If you manage nftables or iptables rules yourself, DevMon can\'t see them: ignore this.', null),
    check('auto-updates', 'Automatic security updates', up, 'installs security fixes without waiting for you', 'sudo apt install unattended-upgrades && sudo dpkg-reconfigure unattended-upgrades (Debian/Ubuntu), or sudo dnf install dnf-automatic && sudo systemctl enable --now dnf-automatic.timer (Fedora)', null),
  ];
  if (listening(r.ss).has('22')) out.push(check('remote-login', 'SSH server', 'info', 'is on: anyone who can reach this computer and has a password or key can log in', 'If you don\'t use it: sudo systemctl disable --now ssh (or sshd)', null));
  return out;
}
const toLookAt = (list) => list.filter((c) => c.state === 'off').length;

module.exports = { judgeMac, judgeLinux, mergeUpdates, settingsUrl, toLookAt, SETTINGS, READ_FAILED };
