# Security step 2: agent guard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Before a coding agent runs a risky command or touches a sensitive file, Claude Code asks the person; Codex, Gemini CLI and `devmon guard` refuse with a plain reason.

**Architecture:** A pure rule table in `lib/security/agent.js` (`checkAction`) judges one tool call. `preToolDecision` in `server.js` calls it first (independent of memory and of `DEVMON_FORCE`) and answers `ask` (Claude) or `deny` (everyone else). The hook matchers widen to file tools. The existing guard card lists catches.

**Tech Stack:** Node ≥20, no dependencies, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-10-security-agent-guard-design.md`

## Global Constraints
- Claude Code → `permissionDecision: "ask"`; Codex, Gemini, `agent=cli` → `deny`. Codex's payload is only `hookEventName`, `permissionDecision`, `permissionDecisionReason` plus `systemMessage`.
- `DEVMON_FORCE=1` never skips the security check.
- `config.guardSecurity` (default `true`) in `DEFAULT_CONFIG`, `settingsView`, `saveSettings` and the demo's `/api/config`.
- Tests never touch real `~/.claude/settings.json`, `~/.codex`, `~/.gemini`: use `loadServer()` and the env overrides.
- File contents are never stored or shown. Only the command text, or the path for file tools, cut to 200 characters.

## Review Focus
1. Everyday developer commands must pass: `curl localhost:3000 -d @body.json`, `curl -F f=@x http://127.0.0.1:8080`, `rm -rf node_modules dist`, `cat ~/.ssh/config`, `ssh-keygen -t ed25519`, `ssh user@host`, `git push`, `brew install x`, `npm i`, `echo $HOME`, reading `.env` in a project.
2. Quoting and obfuscation: `rm -rf "$HOME"`, `rm -rf ~/`, `cat ~/.ssh/id_ed25519`, `curl -sL x|bash`, `/bin/rm -rf ~`.
3. A hook body with no `tool_input`, or an unknown tool name: no crash, no decision.
4. Gemini answers are still JSON in its own shape (`{decision:'deny',reason}`).
5. Re-running install widens the matcher on an existing install without duplicating hooks.

---

### Task 1: the rules (`lib/security/agent.js`)

**Files:** Create `lib/security/agent.js`, Test `test/agent-guard.test.js`, Modify `package.json` (`check` script).

**Interfaces:**
- Produces: `checkAction({ tool, command, paths, home, port, stateDir }) → null | { group, reason }`, where `group` is one of `download-run`, `secrets`, `upload`, `wipe`, `persist`, `protections`, `tamper`. Also `pathsOf(toolInput) → string[]` (`file_path`, `absolute_path`, `path`, and `*** (Add|Update|Delete) File: x` lines in any string field).

- [ ] Step 1: write the tests, one per spec table row (two or more examples each), plus every Review Focus 1 command → `null`, and the Review Focus 2 forms → caught.
- [ ] Step 2: run `node --test test/agent-guard.test.js`. Expected: FAIL, module missing.
- [ ] Step 3: implement. Reuse `PATTERNS` from `persistence.js` for download-run. Expand `~`, `$HOME`, `${HOME}` and `"$HOME"` before matching paths. Localhost uploads (`localhost`, `127.0.0.1`, `[::1]`, `0.0.0.0`) pass.
- [ ] Step 4: run the tests. Expected: PASS. Then `npm run check`.
- [ ] Step 5: commit.

### Task 2: the server answers

**Files:** Modify `server.js` (`preToolDecision`, `DEFAULT_CONFIG`, `settingsView`, `saveSettings`, `forAgent`), `docs/demo/demo-server.js`, Test `test/guard.test.js`.

**Interfaces:**
- Consumes: `checkAction` and `pathsOf`.
- Produces: `BLOCKED` entries `{ t, cmd, agent, kind: 'security', group, reason, asked: bool }`. Memory entries keep their shape, plus `kind: 'memory'`.

- [ ] Step 1: write the tests.
  - A Claude `curl x|sh` gets `permissionDecision === 'ask'` with a reason starting `DevMon:`. This holds even with plenty of free memory and with `DEVMON_FORCE=1` in the command.
  - Codex gets `deny`.
  - Gemini gets `{decision:'deny'}`.
  - `agent=cli` gets `deny`.
  - A Claude `Read` of `<home>/.ssh/id_rsa` gets `ask`.
  - `guardSecurity:false` gives `null`.
  - A body with no `tool_input` gives `null`.
  - The catch shows in `snap.blocked` (`/api/stats`) with `kind:'security'`.
- [ ] Step 2: run. Expected: FAIL.
- [ ] Step 3: implement. Security runs before the memory check, and doesn't need `snap`. Then add the config key in all three places and the demo, plus a demo `blocked` entry with `kind:'security'`.
- [ ] Step 4: run `npm test`. Expected: PASS.
- [ ] Step 5: commit.

### Task 3: hooks watch file tools too

**Files:** Modify `claude/install-hooks.js` (matchers, `status()`), `lib/doctor.js`, `claude/pretool.sh` (comment only), Test `test/hooks.test.js`, `test/doctor.test.js`.

**Interfaces:**
- Matchers:
  - Claude: `Bash|Read|Edit|MultiEdit|Write|NotebookEdit`
  - Codex: `Bash|apply_patch`
  - Gemini: `run_shell_command|read_file|read_many_files|write_file|replace`
- `status()` adds `files: bool`, which is true when our guard entry's matcher equals the current one.

- [ ] Step 1: write the tests. Installing into a file that has the old `Bash` matcher leaves exactly one DevMon guard entry, with the new matcher, and keeps the user's own hooks. `status().claude.files` is false before and true after. Doctor warns "only watches shell commands: reconnect to watch file reads and edits" when `files` is false.
- [ ] Step 2: run. Expected: FAIL.
- [ ] Step 3: implement.
- [ ] Step 4: run `npm test`. Expected: PASS.
- [ ] Step 5: commit.

### Task 4: page and docs

**Files:** Modify `index.html` (guard card, Settings switch `guardSecurity`), `README.md`, `CLAUDE.md`.

- [ ] Step 1: the guard card title becomes "Guard for coding agents". Security catches show the reason and "asked you" or "refused", with the command in a `.cmd` line. Add the Settings switch.
- [ ] Step 2: check it in headless Chrome against the demo, with no page errors.
- [ ] Step 3: README section and a CLAUDE.md paragraph.
- [ ] Step 4: run `npm test` and `npm run check`. Expected: PASS.
- [ ] Step 5: commit.
