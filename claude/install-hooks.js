#!/usr/bin/env node
// Adds DevMon's status line and hooks to ~/.claude/settings.json (or removes them with --remove).
// Keeps everything else in the file, writes a .bak copy first, and is safe to run more than once.
const fs = require('fs');
const path = require('path');
const os = require('os');

const FILE = process.env.CLAUDE_SETTINGS || path.join(os.homedir(), '.claude', 'settings.json');
const DIR = __dirname;
const q = (f) => JSON.stringify(path.join(DIR, f));
// ours = this folder's scripts, or DevMon's scripts from any other install (a clone named devmon*, ~/.devmon/app, an npm/npx copy)
const ours = (cmd) => typeof cmd === 'string' && /claude\/(statusline|pretool|prompt)\.sh"?$/.test(cmd) &&
  (cmd.includes(DIR) || /devmon[^/"]*\/(app\/)?claude\/(statusline|pretool|prompt)\.sh/.test(cmd));

function install(remove) {
  let s = {};
  if (fs.existsSync(FILE)) {
    const text = fs.readFileSync(FILE, 'utf8');
    try { s = JSON.parse(text); } catch { return { ok: false, msg: `${FILE} isn't valid JSON; fix it first.` }; }
    fs.writeFileSync(FILE + '.bak', text);
  }
  s.hooks ||= {};
  // drop our old entries (wherever this folder was), then add the current ones
  for (const ev of ['PreToolUse', 'UserPromptSubmit']) {
    s.hooks[ev] = (s.hooks[ev] || []).map((m) => ({ ...m, hooks: (m.hooks || []).filter((h) => !ours(h.command)) }))
      .filter((m) => m.hooks.length);
  }
  const otherStatus = s.statusLine && !ours(s.statusLine.command);
  if (!remove) {
    s.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [{ type: 'command', command: q('pretool.sh'), timeout: 5 }] });
    s.hooks.UserPromptSubmit.push({ hooks: [{ type: 'command', command: q('prompt.sh'), timeout: 5 }] });
    if (!otherStatus) s.statusLine = { type: 'command', command: q('statusline.sh'), refreshInterval: 10 };
  } else if (!otherStatus) delete s.statusLine;
  for (const ev of ['PreToolUse', 'UserPromptSubmit']) if (!s.hooks[ev].length) delete s.hooks[ev];
  if (!Object.keys(s.hooks).length) delete s.hooks;
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(s, null, 2) + '\n');
  const note = otherStatus && !remove ? ' Your own status line was kept; DevMon\'s was not added.' : '';
  return { ok: true, msg: (remove ? 'Removed DevMon from Claude Code.' : 'Claude Code hooks installed. They apply to new Claude sessions.') + note };
}

module.exports = install;
if (require.main === module) {
  const r = install(process.argv.includes('--remove'));
  console.log(r.msg); process.exit(r.ok ? 0 : 1);
}
