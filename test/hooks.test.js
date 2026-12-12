const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir, ROOT } = require('./helpers');

// point at a throwaway file BEFORE loading the installer, and refuse to run against the real one
const dir = tempDir('hooks');
const file = path.join(dir, 'settings.json');
process.env.CLAUDE_SETTINGS = file;
process.env.CODEX_HOOKS = path.join(dir, 'codex', 'hooks.json');
process.env.GEMINI_SETTINGS = path.join(dir, 'gemini', 'settings.json');
const install = require('../claude/install-hooks.js');
test.beforeEach(() => { assert.equal(process.env.CLAUDE_SETTINGS, file); assert.ok(process.env.CODEX_HOOKS.startsWith(dir) && process.env.GEMINI_SETTINGS.startsWith(dir)); });
const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const commands = (s) => Object.values(s.hooks || {}).flat().flatMap((m) => m.hooks.map((h) => h.command));

test('installs into an empty settings file', () => {
  fs.rmSync(file, { force: true });
  assert.equal(install(false, 7777).ok, true);
  const s = read();
  assert.equal(s.hooks.PreToolUse[0].matcher, 'Bash|Read|Edit|MultiEdit|Write|NotebookEdit|Grep');
  assert.ok(s.statusLine.command.endsWith(`${path.join(ROOT, 'claude', 'statusline.sh')}"`));
  assert.equal(commands(s).length, 2);
});

test('running it again changes nothing', () => {
  const once = fs.readFileSync(file, 'utf8');
  install(false, 7777);
  assert.equal(fs.readFileSync(file, 'utf8'), once);
});

test("keeps the user's own hooks and status line, and replaces DevMon entries from an old install", () => {
  fs.writeFileSync(file, JSON.stringify({
    model: 'opus',
    statusLine: { type: 'command', command: '~/.claude/my-statusline.sh' },
    hooks: { PreToolUse: [
      { matcher: 'Edit', hooks: [{ type: 'command', command: 'my-lint.sh' }] },
      { matcher: 'Bash', hooks: [{ type: 'command', command: '"/Users/old/devmon/claude/pretool.sh"' }] },
    ] },
  }));
  const r = install(false, 7777);
  assert.match(r.msg, /own status line was kept/);
  const s = read();
  assert.equal(s.model, 'opus');
  assert.equal(s.statusLine.command, '~/.claude/my-statusline.sh');
  const cmds = commands(s);
  assert.ok(cmds.includes('my-lint.sh'));
  assert.equal(cmds.filter((c) => c.includes('/Users/old/')).length, 0);
  assert.equal(cmds.filter((c) => c.includes('pretool.sh')).length, 1);
  assert.ok(fs.existsSync(file + '.bak'));
});

test('points the hooks at another port when DevMon is not on 7777', () => {
  install(false, 7801);
  assert.ok(commands(read()).every((c) => c === 'my-lint.sh' || c.startsWith('DEVMON=http://127.0.0.1:7801 ')));
  install(false, 7777);
  assert.ok(commands(read()).every((c) => !c.startsWith('DEVMON=')));
});

test("removing takes out only DevMon's entries", () => {
  install(true);
  const s = read();
  assert.deepEqual(commands(s), ['my-lint.sh']);
  assert.equal(s.statusLine.command, '~/.claude/my-statusline.sh');
});

test('refuses to touch a settings file that is not valid JSON', () => {
  fs.writeFileSync(file, '{ not json');
  assert.equal(install(false, 7777).ok, false);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ not json');
});

test('installs into Codex hooks.json with the agent named, and removes cleanly', () => {
  const f = process.env.CODEX_HOOKS;
  assert.equal(install(false, 7777, 'codex').ok, true);
  const s = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(s.hooks.PreToolUse[0].matcher, 'Bash|apply_patch');
  assert.match(s.hooks.PreToolUse[0].hooks[0].command, /pretool\.sh" codex$/);
  assert.match(s.hooks.UserPromptSubmit[0].hooks[0].command, /prompt\.sh" codex$/);
  assert.equal(s.hooks.PreToolUse[0].hooks[0].timeout, 5); // seconds
  assert.equal(s.statusLine, undefined); // Codex has no status line hook
  const st = install.status().codex;
  assert.equal(st.guard && st.prompt, true);
  install(true, 7777, 'codex');
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), {});
});

test('installs into Gemini CLI settings with its own event names and millisecond timeouts, keeping other settings', () => {
  const f = process.env.GEMINI_SETTINGS;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ theme: 'Dracula', hooks: { BeforeTool: [{ matcher: 'write_file', hooks: [{ type: 'command', command: 'my-check.sh' }] }] } }));
  install(false, 8123, 'gemini');
  const s = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(s.theme, 'Dracula');
  assert.equal(s.hooks.BeforeTool.length, 2);
  const ours = s.hooks.BeforeTool[1];
  assert.equal(ours.matcher, 'run_shell_command|read_file|read_many_files|write_file|replace|search_file_content');
  assert.equal(ours.hooks[0].timeout, 5000);
  assert.match(ours.hooks[0].command, /^DEVMON=http:\/\/127\.0\.0\.1:8123 ".*pretool\.sh" gemini$/);
  assert.match(s.hooks.BeforeAgent[0].hooks[0].command, /prompt\.sh" gemini$/);
  install(true, 7777, 'gemini');
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { theme: 'Dracula', hooks: { BeforeTool: [{ matcher: 'write_file', hooks: [{ type: 'command', command: 'my-check.sh' }] }] } });
});

test('refuses an unknown agent', () => {
  assert.equal(install(false, 7777, 'nope').ok, false);
});

test('"all" connects only the agents installed here, and removes from every connected one', () => {
  for (const f of [process.env.CODEX_HOOKS, process.env.GEMINI_SETTINGS]) fs.rmSync(path.dirname(f), { recursive: true, force: true });
  fs.rmSync(file, { force: true });
  fs.mkdirSync(path.dirname(process.env.GEMINI_SETTINGS), { recursive: true }); // only Gemini CLI (and Claude, whose folder exists) are "installed"
  install.all(false, 7777);
  const st = install.status();
  assert.equal(st.gemini.guard && st.claude.guard, true);
  assert.equal(fs.existsSync(process.env.CODEX_HOOKS), false);
  install.all(true, 7777);
  const after = install.status();
  assert.equal(after.gemini.guard || after.claude.guard || after.claude.statusLine, false);
});

test('reports hooks that point at scripts which no longer exist', () => {
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '"/Users/old/devmon/claude/pretool.sh"' }] }] } }));
  assert.deepEqual(install.status().claude.missing, ['/Users/old/devmon/claude/pretool.sh']);
  install(false, 7777);
  assert.deepEqual(install.status().claude.missing, []); // reinstalling fixes it
});

test('an older install that only watched Bash is widened to file tools, once', () => {
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [
    { matcher: 'Edit', hooks: [{ type: 'command', command: 'my-lint.sh' }] },
    { matcher: 'Bash', hooks: [{ type: 'command', command: `"${path.join(ROOT, 'claude', 'pretool.sh')}"` }] }] } }));
  assert.equal(install.status().claude.files, false);
  install(false, 7777);
  const pre = read().hooks.PreToolUse;
  const ours = pre.filter((m) => m.hooks.some((h) => h.command.includes('pretool.sh')));
  assert.equal(ours.length, 1);
  assert.equal(ours[0].matcher, 'Bash|Read|Edit|MultiEdit|Write|NotebookEdit|Grep');
  assert.ok(pre.some((m) => m.matcher === 'Edit' && m.hooks[0].command === 'my-lint.sh'), "the user's own hook stays");
  assert.equal(install.status().claude.files, true);
});

test('Codex watches apply_patch too', () => {
  fs.rmSync(process.env.CODEX_HOOKS, { force: true });
  install(false, 7777, 'codex');
  const j = JSON.parse(fs.readFileSync(process.env.CODEX_HOOKS, 'utf8'));
  assert.equal(j.hooks.PreToolUse[0].matcher, 'Bash|apply_patch');
  assert.equal(install.status().codex.files, true);
  install(true, 7777, 'codex');
});

test('minor: Claude also watches Grep; a hand-widened matcher counts as current and is kept', () => {
  fs.rmSync(file, { force: true });
  install(false, 7777);
  assert.match(read().hooks.PreToolUse[0].matcher, /(^|\|)Grep(\||$)/);
  const s = read(); s.hooks.PreToolUse[0].matcher = '*'; fs.writeFileSync(file, JSON.stringify(s));
  assert.equal(install.status().claude.files, true, "'*' covers everything");
  install(false, 7777);
  assert.equal(read().hooks.PreToolUse[0].matcher, '*', "reconnecting keeps the user's wider matcher");
  const t = read(); t.hooks.PreToolUse[0].matcher = 'Bash|Read|Edit|MultiEdit|Write|NotebookEdit|Grep|Glob|WebFetch'; fs.writeFileSync(file, JSON.stringify(t));
  assert.equal(install.status().claude.files, true, 'a superset counts');
  const u = read(); u.hooks.PreToolUse[0].matcher = 'Bash'; fs.writeFileSync(file, JSON.stringify(u));
  assert.equal(install.status().claude.files, false);
});

test('with a settings folder of its own (DEVMON_HOME), the hooks are told where the key is', () => {
  fs.rmSync(file, { force: true });
  const home = path.join(dir, 'state dir');
  process.env.DEVMON_HOME = home;
  try {
    install(false, 7777);
    const cmds = commands(read()).concat(read().statusLine.command);
    for (const c of cmds) assert.ok(c.startsWith(`DEVMON_HOOK_KEY_FILE=${JSON.stringify(path.join(home, 'hook-key'))} `), c);
    const once = fs.readFileSync(file, 'utf8');
    install(false, 7777);
    assert.equal(fs.readFileSync(file, 'utf8'), once, 'still recognised as ours: nothing added twice');
  } finally { delete process.env.DEVMON_HOME; }
  install(false, 7777);
  assert.ok(commands(read()).every((c) => !c.includes('DEVMON_HOOK_KEY_FILE')), 'the usual folder needs no prefix');
});
