# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

DevMon is a local macOS memory/CPU monitor and dev-server manager for an 8 GB Mac. It has **no dependencies and no build step**. It has no package.json, tests or linter. It has three parts:

- State (config, logs, history) lives in `STATE_DIR`: `$DEVMON_HOME`, else next to `server.js` if a `config.json` is already there (older installs), else `~/.devmon`.
- `bin/devmon.js`: the npm CLI (`devmon`, `run`, `install`, `uninstall`, `hooks`, `status`, `guard`, `doctor`). `doctor` lives in `lib/doctor.js` (read-only checks that take `home`/`stateDir`/`port` so tests use temp folders); add a check there when you add something users can misconfigure. `guard` posts to `/api/claude/pretool?agent=cli` (the same decision as the hooks, worded for a terminal), exits 2 on deny, and fails open when the server is down. An `install` run under npx first copies the app to `~/.devmon/app`, because the npx cache is temporary.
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
- Tests: `npm test` (`node --test`, no dependencies). Run one file with `node --test test/guard.test.js`, or one test with `node --test --test-name-pattern="DEVMON_FORCE" test/guard.test.js`
- Syntax checks: `npm run check` (`node --check` on each script, `sh -n` on the shell scripts)
- CI: `.github/workflows/test.yml` runs both on macOS (Node 20/22/24, and compiles the Swift app) and runs the platform-independent tests on Linux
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
- **Platforms**: macOS and Linux. Each macOS-specific reading has an `IS_LINUX` branch backed by `lib/linux.js`:

  | Reading | macOS | Linux |
  |---|---|---|
  | memory | `vm_stat` / `memory_pressure` | `/proc/meminfo`, with `freePct` = MemAvailable/MemTotal |
  | ports | `lsof` | `ss -Htlnp` |
  | working folders | `lsof` | `/proc/<pid>/cwd` |
  | processes | `ps` | `ps -e -o …,uid=` (compared to the uid, not the user name) |
  | notifications | `osascript` | `notify-send` |
  | crash cause | `log show` (jetsam) | `journalctl -k` / `dmesg` (OOM killer) |
  | start at login | LaunchAgent | systemd user unit |

  Purge, the browser tabs panel and the menu bar are macOS-only. The `lib/linux.js` parsers take plain text and are tested on any OS with real-format output (`test/linux.test.js`); CI's Linux job runs the live server too. Keep new platform code in that same parse-then-read shape.
- **Classification**: `classify()` puts every process in a group, and the first matching rule wins, so order matters (for example, the Simulator is checked before Xcode because it lives inside `Xcode.app`). Groups drive a lot: `NOT_DEV` excludes groups from server auto-detection, `STOPPABLE_GROUPS`/`ORPHAN_GROUPS` decide what may be stopped in bulk, and `frameworkOf()` names detected servers.
- **Thresholds and guard**: `config.thresholds` is the single source for warn/critical levels. It is used by `level()`, `guard()` and `preToolDecision()`, and sent in `snap.thresholds` so the page and the menu bar use the same numbers. The guard checks `config.guardCommands` (user regexes) first, then the built-in `HEAVY` list.
- **Caches**: `PROJECT_CACHES` (per project; `live` = refuse to delete while that project's server runs), `HOME_CACHES`, and the user's `config.extraCaches` via `userCaches()`. Clearing deletes a folder, so every user path goes through `cachePathProblem()` (inside home, ≥2 levels deep, no `..`, not a top-level folder like Documents); keep that check if you touch it.
- **Disk map**: clicking the Disk card opens a treemap (`openDiskMap()` in `index.html`, laid out by `lib/treemap.js`, served at `/treemap.js`). `scanDisk()` runs `du -k -d 3 -x` on `DISK_HOME` once and caches it; `?path=` measures one folder deeper. Folder knowledge lives in one table, `lib/disk-rules.js` (`at` path relative to home with `*`, `os`, `kind`, `action` for the folder, `inner` for its contents, `what` sentence); add tools there, not as `if`s. `PROTECTED` folders (keys, passwords) beat everything, then the user's `config.diskRules` (`as`: cache/files/keep, validated by `diskRuleProblem()`), then the most specific built-in rule. `lib/disk-map.js` turns that into each block's `kind` (colour), `action` (`delete` for caches/packages/DerivedData, `trash` for the user's own files, `empty-trash`, `simctl`, or none) and `what`, and `removeProblem()` re-checks every remove on the server: inside home, realpath inside home, not DevMon's own folders, the same action `actionFor()` gives, and nothing deleted under a running server. Keep the page from offering anything the server would refuse (scan sets `blocked`). Other places (`diskPlaces()`: whole disk, drives, a typed folder via `scanPlace()`, `?root=`) are view-only: actions always use the real home. A package folder counts as `deps` only next to its marker (`package.json`, `Podfile`, `pyvenv.cfg`) and never inside apps, editors or Node version managers. Tests use `DEVMON_DISK_HOME` and `DEVMON_TRASH` temp folders, never the real home or Trash; the demo builds its tree from the same rules.
- **User groups**: `config.appGroups` regexes are checked by `customGroup()` before the built-in rules in `classify()`.
- **Trend vs alarm**: `snap.forecast.trendMinutes` is the raw "runs out in N min"; `minutesLeft` is it only when free % is below `warnFreePct + TREND_MARGIN` (`minsLeft()`), so a short burst with lots free doesn't warn, notify or block. Everything that alarms reads `minutesLeft`.
- **Browser tabs**: `browserTabs()`/`closeTabs()` use JXA with any running Chromium browser (`TAB_BROWSERS`), picking the one using the most memory. The old `/api/chrome/*` routes remain as aliases.
- **Settings**: `GET /api/config` (`settingsView`, which never returns the Postgres password, only `hasPassword`) and `POST /api/config` (`saveSettings`, which validates everything and builds the new config before saving). The UI is `openSettings()`/`drawSettings()` in `index.html`; inputs bind through `data-k="a.b.c"` paths into the `SET` object. If you add a config key, add it to both functions and to the demo's `/api/config`.
- **Page layout**: the top "runway" (`renderRunway`) shows free % against the tight/critical zones, plus a "Do this now" list from `doList(d, lv)`: each item is `{ mb, text, detail, btn, run }`, sorted by memory it would free, max 4. Put new suggestions there, not in a banner. Cards run in the order you use them: runway, vitals (Memory, Swap & compression, CPU, Disk), act now (servers, agents, growing fast, crashes, guard), history chart, Claude sessions, reference (apps, caches, processes), then the folded Browser tabs and Databases; keep new cards in the matching band. Every band after the runway is a `<div class="blk" data-blk=…>` (`display:contents`, so the cards stay in the main grid); add a new one to `BLOCKS` too. Users reorder, hide and swap pairs in the "Arrange" dialog (`openArrange`), saved in `localStorage['devmon-layout']`; `applyLayout()` moves the blocks, and `renderJump` follows page order and skips hidden blocks. The header's section bar (`renderJump`) links to `sec-*` card ids; cards with `data-fold` fold away and remember it in `localStorage['devmon-folded']`. Headings are sentence case; `fmt()` drops trailing zeros.
- **Visual style ("instrument deck")**: deep-navy panels over a faint plotting grid (`--plot`), status colours used only for status, `--acc` only for things you can act on. Readouts (big numbers, the gauge, nav counts) use the mono face with tabular digits. Glow is scaled by `--glow` (0 in light mode) and only applied to live data: the gauge's current segment, chart lines, the primary button. The gauge is 50 segments (`rwCells`) with a zone strip under it; segments light in sequence once on load, skipped under reduced motion. Use `color-mix()` with theme variables rather than hex for tints.
- **Theme**: all colours are CSS variables in `index.html`: dark in `:root`, light in the `prefers-color-scheme` block and `[data-theme=light]`. Use a variable, not a hex value, for any new neutral colour; canvas drawing reads them with `cssVar()`. The choice is kept in `localStorage['devmon-theme']`.
- **Server env**: `saveSettings` keeps a server's saved `env` when a request leaves it out, and clears it when the request sends `{}`. For node servers, `startService` adds `--max-old-space-size` to the user's `NODE_OPTIONS` rather than replacing it.
- **Port**: `config.port` (`PORT` env overrides). When it changes, `saveSettings` rewrites the Claude hooks (`install-hooks.js` adds a `DEVMON=http://127.0.0.1:<port>` prefix when the port isn't 7777) and calls `restartSelf()`. Under launchd that just exits and KeepAlive restarts it; otherwise it starts a fresh copy, then exits. The menu-bar app reads the port from `<state dir>/config.json`; `install.sh` passes the state dir as its argument.
- **Security**: every request must have `Host` set to localhost/127.0.0.1/::1 (the DNS-rebinding guard), and every POST needs `X-DevMon: 1`. Settings can change the commands DevMon runs, so keep both checks.
- **Update check**: `checkForUpdate()` asks the GitHub releases API once a day, for the repo named in `package.json`. The result is `snap.update`, shown as a pill in the header. It is DevMon's only outbound request; `checkUpdates: false` turns it off.
- **Postgres panel**: `findPsql()` looks in PATH and the usual install locations. The panel only queries when something is listening on the Postgres port. user/db/password in config are optional overrides.
- **Notifications**: `notify()` adds to `NOTICES` (sent as `snap.notices`). On macOS the menu-bar app posts them itself (clicking opens the dashboard) when it polls `/api/stats?client=bar&notify=granted`; otherwise terminal-notifier, else osascript (whose notifications open Script Editor when clicked). macOS only allows notifications from the bar when it is started through LaunchServices, so its LaunchAgent runs `open -W -a DevMonBar.app`, not the binary; install/uninstall `pkill` the app because it outlives its agent. `snap.notifyVia` says which path is in use.
- **macOS integrations**: notifications and Chrome tab listing/closing go through `osascript`/JXA (`jxa()`). Caches and Claude session discovery read the filesystem under `~`. The databases panel shells out to `psql` using `config.postgres`.

## Coding-agent integration (Claude Code, Codex, Gemini CLI)

The same `claude/*.sh` scripts and `/api/claude/*` endpoints serve all three agents. `pretool.sh` and `prompt.sh` take the agent as `$1` (default `claude`) and pass `?agent=`; `forAgent()` turns the Claude-format answer into Gemini CLI's (`{decision:'deny',reason}` / `BeforeAgent` `additionalContext`, and `{}` instead of empty output, which the scripts also print when the server is down). Codex uses Claude's format unchanged. `install-hooks.js` has an `AGENTS` table (file, event names, matcher, timeout units: Gemini is milliseconds) plus `status()` and `all()`. `snap.agentHooks` reports each agent; `snap.agents` lists non-Claude agent sessions (group `Other AI agents`). Tests must point `CODEX_HOOKS` and `GEMINI_SETTINGS` at temp files too (`loadServer()` does).

### Claude Code details

`claude/statusline.sh`, `pretool.sh` and `prompt.sh` source `common.sh`. That script finds the calling Claude process's pid by walking up the parent chain, and the hooks pass it as `?pid=` to:

- `/api/claude/statusline`: ANSI text for the status line.
- `/api/claude/pretool` (`preToolDecision`): when memory is low, it denies Bash commands that match the `HEAVY` regex table (Maven/Gradle/Next builds, dev servers, test runners, Docker). The denial reason suggests ways to free memory. A command containing `DEVMON_FORCE=1` bypasses the check. This is controlled by `config.guardClaude`.
- `/api/claude/prompt` (`promptContext`): adds `additionalContext` that warns about low memory or a large session.

`claude/install-hooks.js` adds the hooks to `~/.claude/settings.json` (`--remove` undoes it). It writes a `.bak` first, can be rerun safely, and keeps a status line the user already has. Run it from `install.sh` or the dashboard's "Connect Claude Code" button (`POST /api/claude/install`). To test it against a different file, set `CLAUDE_SETTINGS=/path/settings.json`.

Every hook script exits 0 and prints nothing if the server is down, so DevMon never blocks Claude when it is off. `claudeHooksInstalled()` checks `~/.claude/settings.json` for this folder's absolute `claude/<script>.sh` paths. It also accepts any path containing `devmon/claude/<script>.sh`.

UI work: `node docs/demo/demo-server.js` serves the real `index.html` with made-up data on port 7790. If you add a field the page reads from `/api/stats`, add it to the demo's `stats()` too, or the demo will break. The README images (`docs/screenshot.png`, `docs/claude-guard.png`) were taken from the demo with headless Chrome; never take them from a real instance, because it shows real paths, processes and Claude prompts.

Tests: requiring `server.js` does not start anything; `start()` runs only when it is the main module, and the file exports its functions for `test/`. Tests must load it through `test/helpers.js` `loadServer()`, which points `DEVMON_HOME` and `CLAUDE_SETTINGS` at throwaway folders first. Set `CLAUDE_SETTINGS` before requiring `claude/install-hooks.js` too; a test that skips this edits the developer's real Claude settings. `test/http.test.js` also checks that the demo server sends every field the real `/api/stats` and `/api/config` do, so the demo can't silently fall behind.

Keep DevMon light: it runs on the machines it is meant to save memory on. `sessions()` remembers each transcript in `SESS_FILES` and re-reads only files that changed (a grown file only from its old end), because re-reading ~/.claude/projects every 30 s used to grow the heap past 150 MB. Measure with `vmmap --summary <pid>` (Physical footprint, what Activity Monitor shows); RSS also counts shared system libraries. `CLAUDE_PROJECTS` points session reading at another folder (`loadServer()` sets a temp one).

Testing tips: run a second copy from a scratch folder (`PORT=7788 node server.js`, which creates a fresh generic `config.json` there). Set `DEVMON_SIMULATE_FREE=8` to fake low memory, which makes the pretool and prompt hooks fire.
