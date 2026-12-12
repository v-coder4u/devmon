#!/usr/bin/env node
// Adds DevMon's hooks to an AI coding agent's settings (or removes them with --remove):
//   claude  ~/.claude/settings.json   heavy-command guard, low-memory note, status line
//   codex   ~/.codex/hooks.json       heavy-command guard, low-memory note (Codex asks you to trust new hooks in /hooks)
//   gemini  ~/.gemini/settings.json   heavy-command guard, low-memory note
// Keeps everything else in the file, writes a .bak copy first, and is safe to run more than once.
// Usage: node install-hooks.js [claude|codex|gemini|all] [--remove]
//   all = every agent installed on this machine (remove: every agent DevMon is connected to)
const fs = require('fs');
const path = require('path');
const os = require('os');

const DIR = __dirname;
const home = os.homedir();
// Each agent's file, event names and hook-entry shape, from its documentation. Paths are read on every call,
// so environment overrides set after loading this module (as the tests do) are respected.
const AGENTS = {
  claude: {
    name: 'Claude Code',
    file: () => process.env.CLAUDE_SETTINGS || path.join(home, '.claude', 'settings.json'),
    guard: { event: 'PreToolUse', matcher: 'Bash|Read|Edit|MultiEdit|Write|NotebookEdit|Grep' }, // file tools too: the security check reads their paths
    prompt: { event: 'UserPromptSubmit' },
    entry: (command) => ({ type: 'command', command, timeout: 5 }), // seconds
    statusLine: true,
    done: 'They apply to new Claude sessions.',
  },
  codex: {
    name: 'Codex',
    file: () => process.env.CODEX_HOOKS || path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'hooks.json'),
    guard: { event: 'PreToolUse', matcher: 'Bash|apply_patch' },
    prompt: { event: 'UserPromptSubmit' },
    entry: (command) => ({ type: 'command', command, timeout: 5 }), // seconds
    done: 'Codex runs new hooks only after you trust them: open Codex and run /hooks.',
  },
  gemini: {
    name: 'Gemini CLI',
    file: () => process.env.GEMINI_SETTINGS || path.join(home, '.gemini', 'settings.json'),
    guard: { event: 'BeforeTool', matcher: 'run_shell_command|read_file|read_many_files|write_file|replace|search_file_content' },
    prompt: { event: 'BeforeAgent' },
    entry: (command, kind) => ({ name: `devmon-${kind}`, type: 'command', command, timeout: 5000 }), // milliseconds
    done: 'They apply to new Gemini CLI sessions (see /hooks panel).',
  },
};

let PORT = 7777;
// Claude keeps its original commands (no argument); other agents pass their name so DevMon answers in their format.
// A port other than 7777 adds a DEVMON=... prefix so the scripts reach the right server; a settings folder of its own
// (DEVMON_HOME) adds DEVMON_HOOK_KEY_FILE=..., because the agent doesn't have DevMon's environment and the hooks need
// the key in that folder to be believed (lib/auth.js).
const q = (f, agent) => (process.env.DEVMON_HOME ? `DEVMON_HOOK_KEY_FILE=${JSON.stringify(path.join(process.env.DEVMON_HOME, 'hook-key'))} ` : '')
  + (PORT !== 7777 ? `DEVMON=http://127.0.0.1:${PORT} ` : '') + JSON.stringify(path.join(DIR, f)) + (agent && agent !== 'claude' ? ` ${agent}` : '');
// ours = this folder's scripts, or DevMon's scripts from any other install (a clone named devmon*, ~/.devmon/app, an npm/npx copy)
const ours = (cmd) => typeof cmd === 'string' && /claude\/(statusline|pretool|prompt)\.sh"?( \w+)?$/.test(cmd) &&
  (cmd.includes(DIR) || /devmon[^/"]*\/(app\/)?claude\/(statusline|pretool|prompt)\.sh/.test(cmd));

// a matcher covers ours when it is '*' or empty (every tool), or lists at least every tool ours does
const covers = (m, ours) => m === '*' || m === '' || m == null || ours.split('|').every((t) => String(m).split('|').includes(t));
// the matcher of our current guard entry, if the user widened it by hand (kept when reconnecting)
const ourMatcher = (s, A) => ((s.hooks && s.hooks[A.guard.event]) || []).find((m) => (m.hooks || []).some((h) => ours(h.command)))?.matcher;
function install(remove, port, agent = 'claude') {
  const A = AGENTS[agent];
  if (!A) return { ok: false, msg: `Unknown agent "${agent}". Use one of: ${Object.keys(AGENTS).join(', ')}` };
  const FILE = A.file();
  PORT = +port || +process.env.PORT || portFromConfig() || 7777;
  let s = {};
  if (fs.existsSync(FILE)) {
    const text = fs.readFileSync(FILE, 'utf8');
    try { s = JSON.parse(text); } catch { return { ok: false, msg: `${FILE} isn't valid JSON; fix it first.` }; }
    fs.writeFileSync(FILE + '.bak', text);
  }
  s.hooks ||= {};
  const keep = ourMatcher(s, A), matcher = keep != null && covers(keep, A.guard.matcher) ? keep : A.guard.matcher;
  const events = [A.guard.event, A.prompt.event];
  // drop our old entries (wherever this folder was), then add the current ones
  for (const ev of events) {
    s.hooks[ev] = (s.hooks[ev] || []).map((m) => ({ ...m, hooks: (m.hooks || []).filter((h) => !ours(h.command)) }))
      .filter((m) => m.hooks.length);
  }
  const otherStatus = A.statusLine && s.statusLine && !ours(s.statusLine.command);
  if (!remove) {
    s.hooks[A.guard.event].push({ matcher, hooks: [A.entry(q('pretool.sh', agent), 'guard')] });
    s.hooks[A.prompt.event].push({ hooks: [A.entry(q('prompt.sh', agent), 'prompt')] });
    if (A.statusLine && !otherStatus) s.statusLine = { type: 'command', command: q('statusline.sh'), refreshInterval: 10 };
  } else if (A.statusLine && !otherStatus) delete s.statusLine;
  for (const ev of events) if (!s.hooks[ev].length) delete s.hooks[ev];
  if (!Object.keys(s.hooks).length) delete s.hooks;
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(s, null, 2) + '\n');
  const note = otherStatus && !remove ? ' Your own status line was kept; DevMon\'s was not added.' : '';
  return { ok: true, msg: (remove ? `Removed DevMon from ${A.name}.` : `${A.name} hooks installed. ${A.done}`) + note };
}

// Which of DevMon's hooks each agent has, and whether the agent looks installed (its settings folder exists)
function status() {
  const out = {};
  for (const [id, A] of Object.entries(AGENTS)) {
    const file = A.file();
    let t = ''; try { t = fs.readFileSync(file, 'utf8'); } catch {}
    const has = (f) => t.split('\n').some((line) => line.includes(`claude/${f}`) && (line.includes(DIR) || /devmon[^/"]*\/(app\/)?claude\//.test(line)));
    // DevMon scripts this agent runs that no longer exist (e.g. the folder was moved or an npx copy was cleaned up)
    let cmds = [], files = false;
    try { const j = JSON.parse(t); files = (j.hooks?.[A.guard.event] || []).some((m) => covers(m.matcher, A.guard.matcher) && (m.hooks || []).some((h) => ours(h.command))); cmds = [...Object.values(j.hooks || {}).flat().flatMap((m) => (m.hooks || []).map((h) => h.command)), j.statusLine && j.statusLine.command]; } catch {}
    const missing = [...new Set(cmds.filter(ours).map((c) => (c.match(/"([^"]+\.sh)"/) || [])[1]).filter(Boolean))].filter((p) => !fs.existsSync(p));
    out[id] = { name: A.name, present: fs.existsSync(path.dirname(file)), guard: has('pretool.sh'), files, prompt: has('prompt.sh'), ...(A.statusLine ? { statusLine: has('statusline.sh') } : {}), missing };
  }
  return out;
}

// the same config.json the server uses (see STATE_DIR in server.js)
function portFromConfig() {
  const app = path.dirname(DIR);
  const dir = process.env.DEVMON_HOME || (fs.existsSync(path.join(app, 'config.json')) ? app : path.join(home, '.devmon'));
  try { return +JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).port || 0; } catch { return 0; }
}

// every agent that is installed here (has a settings folder); on remove, every agent DevMon is connected to
function installAll(remove, port) {
  const msgs = Object.entries(status()).filter(([, a]) => (remove ? a.guard || a.prompt || a.statusLine : a.present)).map(([id]) => install(remove, port, id));
  if (!msgs.length) return { ok: true, msg: remove ? 'DevMon was not connected to any coding agent.' : 'No supported coding agent found (Claude Code, Codex, Gemini CLI).' };
  return { ok: msgs.every((r) => r.ok), msg: msgs.map((r) => r.msg).join('\n') };
}

module.exports = install;
module.exports.all = installAll;
module.exports.status = status;
module.exports.AGENTS = Object.keys(AGENTS);
if (require.main === module) {
  const agent = process.argv.slice(2).find((a) => !a.startsWith('-')) || 'claude';
  const remove = process.argv.includes('--remove');
  const r = agent === 'all' ? installAll(remove) : install(remove, undefined, agent);
  console.log(r.msg); process.exit(r.ok ? 0 : 1);
}
