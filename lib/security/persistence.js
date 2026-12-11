// Security, step 1: what starts by itself (launch agents, systemd units, autostart entries, crontab, shell startup
// files), and whether it looks like something an attacker left behind. Everything here is pure: it takes text the
// server read and returns facts, so it is tested with made-up samples on any OS.
const crypto = require('crypto');
const path = require('path');

// `codesign -dv --verbose=2 <file>` (it prints to stderr) → who signed it
function parseCodesign(text) {
  const t = String(text || '');
  const out = { signed: false, adhoc: false, apple: false, team: null, name: null };
  if (/not signed at all/.test(t)) return out;
  // codesign failed (timed out, file gone, no permission): unknown, never "not signed"
  if (!/^(Executable|Identifier|Authority|Signature|CodeDirectory|TeamIdentifier)=|^Platform identifier=/m.test(t)) return null;
  if (/Signature=adhoc|flags=0x[0-9a-f]*\(adhoc/.test(t)) return { ...out, adhoc: true };
  const auths = [...t.matchAll(/^Authority=(.+)$/gm)].map((m) => m[1].trim());
  if (!auths.length) return out;
  if (auths.includes('Software Signing') || /^Platform identifier=/m.test(t)) return { ...out, signed: true, apple: true, name: 'Apple' };
  const dev = auths.map((a) => a.match(/^(?:Developer ID Application|Apple Development|Apple Distribution): (.+?)(?: \(([A-Z0-9]+)\))?$/)).find(Boolean);
  const teamLine = t.match(/^TeamIdentifier=(.+)$/m)?.[1].trim();
  const team = teamLine && teamLine !== 'not set' ? teamLine : dev?.[2] || null;
  const name = dev ? dev[1] : auths.includes('Apple Mac OS Application Signing') ? 'Mac App Store' : auths[0];
  return { ...out, signed: true, team, name };
}

// a launchd plist (as JSON from `plutil -convert json`) → the command it runs
function commandOf(plist) {
  const args = Array.isArray(plist.ProgramArguments) ? plist.ProgramArguments.map(String) : [];
  if (plist.Program) return [String(plist.Program), ...args.slice(1)].join(' ');
  return args.join(' ');
}
// a systemd unit or a .desktop autostart entry → what it runs
function parseUnit(text) {
  const get = (k) => String(text).match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1].trim() || null;
  return { exec: get('ExecStart') || get('Exec'), description: get('Description') || get('Name') };
}
// the program a command line starts with (quotes understood)
function programOf(command) {
  const c = String(command || '').trim();
  const m = c.match(/^"([^"]+)"|^'([^']+)'|^(\S+)/);
  return m ? m[1] || m[2] || m[3] : '';
}

// Some checks walk the command in steps instead of using one regex: as a regex, "a download, later piped to a shell"
// takes time that grows with the square of the command's length, and the agent guard must answer within a second.
// (sudo -E bash, /bin/sh and env bash run a shell too)
const SHELLS = /^\s*(sudo(\s+-\S+)*\s+|env\s+)?(\S*\/)?(sh|bash|zsh|dash|(python3?|perl|ruby|node)\b(?!\s+-m\s+json\.tool))\b/;
const DOWNLOAD = /\b(curl|wget)\b/;
// curl … | sh: a part of a pipeline that downloads, followed (later in the same pipeline, so `| tee x | sh` too) by a
// part that is a shell or interpreter; `||` (an empty part) ends the pipeline
const pipedToShell = { test: (s) => String(s).split('\n').some((line) => { let seen = false; for (const x of line.split('|')) { if (x === '') seen = false; else if (seen && SHELLS.test(x)) return true; else if (DOWNLOAD.test(x)) seen = true; } return false; }) };
// curl -o x && chmod +x x: a download, then later on the same line a chmod that makes something runnable
const fetchThenChmod = { test: (s) => String(s).split('\n').some((line) => { let seen = false; for (const part of line.split('&&')) { if (seen && /^\s*chmod\s+(\S*\+x|[0-7]*[1357])\b/.test(part)) return true; if (DOWNLOAD.test(part)) seen = true; } return false; }) };
// "first X on a line, then Y somewhere after it" (the same as /X[^\n]*Y/, in time that grows with the line's length)
const seq = (x, y) => ({ test: (s) => String(s).split('\n').some((line) => { const m = x.exec(line); return !!m && y.test(line.slice(m.index + m[0].length)); }) });
const any = (...ps) => ({ test: (s) => ps.some((p) => p.test(s)) });
// What makes a command dangerous. Each: [level, pattern (anything with .test), reason].
const PATTERNS = [
  ['high', pipedToShell, 'downloads code and runs it straight away'],
  ['high', seq(/\b(eval|sh|bash|zsh)\b/, /\$\(\s*(curl|wget)\b/), 'downloads code and runs it straight away'],
  ['high', any(/\/dev\/tcp\//, seq(/\bnc(at)?\b/i, /\s-[a-z]*e\b/i), seq(/\bbash -i\b/, />&/), seq(/\bsocat\b/i, /exec:/i)), 'opens a shell for someone on another computer (remote control)'],
  ['high', seq(/\bbase64\s+(-d|-D|--decode)\b/, /\|\s*(sh|bash|zsh|python3?|perl)\b/), 'decodes hidden code and runs it'],
  ['high', any(seq(/\bb64decode\b/, /\bexec\b/), seq(/\bexec\s*\(/, /\bb64decode\b/)), 'decodes hidden code and runs it'],
  ['high', seq(/\bosascript\b/, seq(/do shell script/, /\b(curl|wget)\b/)), 'downloads code and runs it straight away'],
  ['high', fetchThenChmod, 'downloads a program and makes it runnable'],
  ['high', /\b(DYLD_INSERT_LIBRARIES|LD_PRELOAD)=/, 'loads its own code into other programs'],
  ['high', /^\s*alias\s+sudo=(?!['"]?sudo\s*['"]?\s*$)/m, 'replaces sudo, which could capture your password'],
];
// Hidden folders that developer tools use every day: a program there is not odd by itself.
const USUAL_HIDDEN = new Set(['.local', '.nvm', '.volta', '.fnm', '.cargo', '.rustup', '.pyenv', '.rbenv', '.asdf', '.bun', '.deno', '.docker', '.orbstack',
  '.colima', '.npm', '.yarn', '.pnpm', '.sdkman', '.config', '.gem', '.dotnet', '.jenv', '.claude', '.devmon', '.codex', '.gemini', '.vscode', '.cursor',
  '.ollama', '.oh-my-zsh', '.zinit', '.antigen', '.krew', '.foundry', '.rye', '.poetry', '.pixi', '.juliaup', '.ghcup', '.opam', '.nix-profile']);
const HOMEBREW = /^\/(opt\/homebrew|usr\/local\/(Cellar|opt|Homebrew))\//;
const TEMP = /^\/(private\/)?(tmp|var\/tmp)\//;
const LEVELS = ['high', 'medium', 'low'];

// item: { kind, file, label, command, args (the separate arguments, when known), program, signature, programExists, ageDays, system, home }
function judge(item) {
  const reasons = []; let level = null;
  const add = (lv, why) => { reasons.push(why); if (!level || LEVELS.indexOf(lv) < LEVELS.indexOf(level)) level = lv; };
  const cmd = String(item.command || ''), prog = String(item.program || ''), home = item.home || '';
  for (const [lv, re, why] of PATTERNS) if (re.test(cmd) && !reasons.includes(why)) add(lv, why);
  if (TEMP.test(prog) || /(^|[\s'"=;])\/(private\/)?(tmp|var\/tmp)\/\S/.test(cmd)) add('high', 'runs from a temporary folder, where installers never put programs');
  if (home && (prog.startsWith(path.join(home, 'Downloads') + '/') || cmd.includes(path.join(home, 'Downloads') + '/'))) add('high', 'runs a program straight from your Downloads folder');
  if (/^com\.apple\./.test(item.label || '') && !String(item.file || '').startsWith('/System/') && !item.signature?.apple) add('high', 'calls itself com.apple… but is not part of macOS (Apple’s own live in /System)');
  // paths in the command inside an unusual hidden folder in home, like ~/.cache/.u/run.py
  // (separate arguments are checked whole, so a path with spaces like ~/Library/Application Support/.x/run counts)
  const paths = [...(cmd.match(/(?:^|\s)(\/[^\s"']+)/g) || []), ...(item.args || []).map(String).filter((a) => a.startsWith('/')), prog];
  if (home && paths.some((p) => { const rel = path.relative(home, p.trim()); return !rel.startsWith('..') && rel.split('/').slice(0, -1).some((seg) => seg.startsWith('.') && !USUAL_HIDDEN.has(seg)); }))
    add('medium', 'runs something kept in a hidden folder');
  const brewAdhoc = item.signature?.adhoc && HOMEBREW.test(prog); // Homebrew signs what it builds ad hoc: normal there
  if (item.programExists !== false && item.signature && !item.signature.signed && !brewAdhoc && !/\.(sh|py|rb|pl|js)$/.test(prog))
    add('medium', item.signature.adhoc ? 'its program is not signed by a known developer' : 'its program is not signed');
  if (item.programExists === false) add('low', 'points to a program that is missing (often left over from an app you removed)');
  if (Number.isFinite(item.ageDays) && item.ageDays < 7) add('low', `was added ${item.ageDays < 1 ? 'today' : item.ageDays === 1 ? '1 day ago' : Math.round(item.ageDays) + ' days ago'}`);
  return { level, reasons };
}

// Shell startup files: only lines that match a dangerous pattern
function shellFindings(text, file) {
  const out = [];
  String(text).split('\n').forEach((raw, i) => {
    const t = raw.trim();
    if (!t || t.startsWith('#')) return;
    const reasons = PATTERNS.filter(([, re]) => re.test(t)).map(([, , why]) => why);
    if (reasons.length) out.push({ file, line: i + 1, text: t, level: 'high', reasons: [...new Set(reasons)] });
  });
  return out;
}
// `crontab -l` → each scheduled command
function cronLines(text) {
  const out = [];
  String(text).split('\n').forEach((raw, i) => {
    const t = raw.trim();
    if (!t || t.startsWith('#') || /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(t)) return;
    const command = t.startsWith('@') ? t.replace(/^@\S+\s+/, '') : t.split(/\s+/).slice(5).join(' ');
    out.push({ line: i + 1, text: t, command });
  });
  return out;
}
// A stable id for an item: its file and exactly what is in it, so trusting it ends when it changes.
const itemId = (file, content) => crypto.createHash('sha1').update(String(file) + '\0' + String(content)).digest('hex');

module.exports = { parseCodesign, commandOf, parseUnit, programOf, judge, shellFindings, cronLines, itemId, PATTERNS, seq, any, USUAL_HIDDEN };
