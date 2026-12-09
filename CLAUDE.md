# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

DevMon is a local macOS memory/CPU monitor and dev-server manager for an 8 GB Mac. It has **no dependencies and no build step**. It has no package.json, tests or linter. It has three parts:

- State (config, logs, history) lives in `STATE_DIR`: `$DEVMON_HOME`, else next to `server.js` if a `config.json` is already there (older installs), else `~/.devmon`.
- `bin/devmon.js`: the npm CLI (`devmon`, `run`, `install`, `uninstall`, `hooks`). An `install` run under npx first copies the app to `~/.devmon/app`, because the npx cache is temporary.
- `server.js`: a single-file Node HTTP server on `127.0.0.1:7777`. It is the backend for everything else.
- `index.html`: the dashboard. It is one file with inline JS/CSS, read from disk on every `GET /`, so you only need to reload the browser to see changes.
- `menubar/DevMonBar.swift`: a menu-bar icon that polls `/api/stats` every 5 s.
- `claude/*.sh`: Claude Code hooks and a status line that call the server.

## Commands

- Run in the foreground: `node server.js` (`PORT` and `DEVMON_ROOT` env vars override the defaults)
- Start in the background and open the dashboard: `./start.sh` (logs to `/tmp/devmon.log`)
- Install as login items: `./install.sh` compiles the Swift app with `swiftc -O` and registers the LaunchAgents `local.devmon.server` and `local.devmon.bar`, logging to `logs/<label>.log`. Undo with `./uninstall.sh`.
- After editing `server.js` while the LaunchAgent is running, restart it with `launchctl kickstart -k gui/$(id -u)/local.devmon.server`.
- After editing the Swift file, rerun `./install.sh`, or run just the `swiftc` line from it.
- Checks (there are no tests): `npm run check` (runs `node --check` on each script and `sh -n` on the shell scripts)
- Preview the npm package contents: `npm pack --dry-run`

## Architecture (server.js)

- **Config**: `config.json` is merged over `DEFAULT_CONFIG`, which is deliberately generic (no services, a single "Stop all" profile, Postgres auto-detected). If the file is missing, it is recreated from the defaults. The UI rewrites it through `saveConfig()` (service caps, settings toggles, saved servers). Keep project-specific values out of `DEFAULT_CONFIG`; the local `config.json` is git-ignored and may hold a developer's own setup. A service `cwd` may be absolute, `~/…`, or relative to the optional `config.root` (see `svcDir`). Profiles are named sets of service ids.
- **Detected servers**: `detectServers()` finds the user's own listening processes on ports ≥1024 that aren't configured services. It keeps those whose cwd has a project marker (package.json, pom.xml, …) and climbs from the listener up to its launcher (for example `npm run dev`), stopping at an interactive shell or Claude. These go in `snap.detected` (ids `auto-<pid>`), not `snap.services`, because many functions assume a service has a config entry. Stop works on them, and `adoptService` ("Save" in the UI) copies one into `config.services`.
- **Sampler**: `sample()` runs every 5 s whether or not a page is open. It combines `memory()`, `psList()`, `ports()` (lsof) and `disk()` into the global `snap`, which `/api/stats` returns. Each sample also does the following:
  - Appends to in-memory history: `SYS_HIST` covers 1 h, and `PROC_HIST` keeps per-pid RSS for 10 min, which is used for growth slopes.
  - Persists a point every 30 s to `data/history.jsonl` (24 h, trimmed hourly).
  - Detects exits and jetsam kills and records them in `data/events.jsonl`.
  - Runs `guard()`, which handles notifications and `autoCleanup`, and `autoRestartCheck()`.
- **Services**: `startService` spawns `/bin/zsh -lc <cmd>` detached, as its own process group, with output to `logs/<id>.log`. The `{cap}` placeholder in `cmd` is replaced by `capMb`, and `node` services get `NODE_OPTIONS=--max-old-space-size`. A service's status is found by port listener plus the process tree (`treeOf`), so servers started outside DevMon are detected as well. `managed` means DevMon itself spawned it. Stopping sends SIGTERM to the group and the user's own pids, then SIGKILL after 8 s.
- **HTTP**: one hand-rolled router in `http.createServer`. GET routes are inline. POST routes require the header `X-DevMon: 1`, which blocks cross-origin pages through CORS preflight. Most POST routes are in the `routes` map and trigger a re-sample 500 ms later. Any new POST client (UI fetch, hooks, curl) must send that header.
- **Postgres panel**: `findPsql()` looks in PATH and the usual install locations. The panel only queries when something is listening on the Postgres port. user/db/password in config are optional overrides.
- **macOS integrations**: notifications and Chrome tab listing/closing go through `osascript`/JXA (`jxa()`). Caches and Claude session discovery read the filesystem under `~`. The databases panel shells out to `psql` using `config.postgres`.

## Claude Code integration

`claude/statusline.sh`, `pretool.sh` and `prompt.sh` source `common.sh`. That script finds the calling Claude process's pid by walking up the parent chain, and the hooks pass it as `?pid=` to:

- `/api/claude/statusline`: ANSI text for the status line.
- `/api/claude/pretool` (`preToolDecision`): when memory is low, it denies Bash commands that match the `HEAVY` regex table (Maven/Gradle/Next builds, dev servers, test runners, Docker). The denial reason suggests ways to free memory. A command containing `DEVMON_FORCE=1` bypasses the check. This is controlled by `config.guardClaude`.
- `/api/claude/prompt` (`promptContext`): adds `additionalContext` that warns about low memory or a large session.

`claude/install-hooks.js` adds the hooks to `~/.claude/settings.json` (`--remove` undoes it). It writes a `.bak` first, can be rerun safely, and keeps a status line the user already has. Run it from `install.sh` or the dashboard's "Connect Claude Code" button (`POST /api/claude/install`). To test it against a different file, set `CLAUDE_SETTINGS=/path/settings.json`.

Every hook script exits 0 and prints nothing if the server is down, so DevMon never blocks Claude when it is off. `claudeHooksInstalled()` checks `~/.claude/settings.json` for this folder's absolute `claude/<script>.sh` paths. It also accepts any path containing `devmon/claude/<script>.sh`.

UI work: `node docs/demo/demo-server.js` serves the real `index.html` with made-up data on port 7790. If you add a field the page reads from `/api/stats`, add it to the demo's `stats()` too, or the demo will break. The README images (`docs/screenshot.png`, `docs/claude-guard.png`) were taken from the demo with headless Chrome; never take them from a real instance, because it shows real paths, processes and Claude prompts.

Testing tips: run a second copy from a scratch folder (`PORT=7788 node server.js`, which creates a fresh generic `config.json` there). Set `DEVMON_SIMULATE_FREE=8` to fake low memory, which makes the pretool and prompt hooks fire.
