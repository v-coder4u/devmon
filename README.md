# DevMon

[![test](https://github.com/v-coder4u/devmon/actions/workflows/test.yml/badge.svg)](https://github.com/v-coder4u/devmon/actions/workflows/test.yml)

**Keep a Mac or Linux machine with 8–16 GB of memory usable while it runs dev servers and AI coding agents.**

Run a frontend dev server, a backend, a browser full of tabs and two AI coding sessions at once, and the machine starts swapping. Then something gets killed: usually the dev server or the Claude session you were in the middle of. DevMon watches memory, predicts when it will run out, and steps in before it does.

It is a small Node.js app with no dependencies. It runs only on your own machine and listens only on `127.0.0.1`. Its only internet request is a once-a-day check for a newer release on GitHub, which sends nothing about you or your Mac and can be turned off.

![DevMon dashboard: memory is getting tight, with a forecast, dev servers and their memory limits](docs/screenshot.png)

<sub>Screenshot from the demo, with made-up data. Run <code>node docs/demo/demo-server.js</code> to click around it yourself.</sub>

## What it does

- **Forecasts memory.** It tracks memory use and memory pressure, and estimates how many minutes are left at the current rate. You get a desktop notification before it runs out.
- **Manages dev servers.** Servers you start yourself are found automatically, whatever the stack: Next.js, Vite, Nuxt, Astro, Remix, SvelteKit, Angular, Spring Boot, Django, FastAPI, Flask, Rails, Laravel, Phoenix, ASP.NET, Flutter, Go, Rust, Bun, Deno and others. Save one, and DevMon can start it with a memory limit (`--max-old-space-size` for Node, `-Xmx` for Java). Profiles switch between sets of servers, starting them one at a time. If a server keeps growing past its limit, DevMon can restart it automatically.
- **Guards your coding agent** (optional hooks for Claude Code, Codex and Gemini CLI):
  - When memory is low, the agent is stopped from starting builds, test suites or dev servers: npm/pnpm/yarn/bun scripts, Maven, Gradle, sbt, Cargo, Go, .NET, Swift, Xcode, Flutter, Bazel, pytest, RSpec, PHPUnit, mix, `tsc`, Docker builds, plus any commands you add. It gets a short explanation of what to free first.
  - A note is added to your prompts when memory is tight, or when the session itself has grown large.
  - A status line (Claude Code) shows memory, this chat's size and which dev servers are running.
  - Sessions of Claude Code, Codex, Gemini CLI, Aider, opencode and other terminal agents are listed with their memory use.
- **Explains crashes.** When a dev server or Claude session disappears, DevMon checks whether the system killed it for memory (macOS memory log, or the Linux OOM killer) and saves the state just before. For Claude sessions it also gives you a `claude --resume` command.
- **Finds leaks.** Processes that grow fast over 10 minutes are flagged.
- **Shows where memory goes.** Usage is broken down by app group: browsers, IDEs, Docker, simulators, MCP servers, other AI agents (Codex, Gemini CLI, Aider, …), test workers, Gradle and Kotlin daemons, and more. It also shows:
  - leftover Playwright browsers and idle build daemons you can stop;
  - localhost and duplicate tabs in Chrome, Brave, Edge, Arc or Chromium;
  - Postgres, Redis and Docker usage.
- **Finds caches you can clear.** Per project: Next.js, Vite, Turborepo, Parcel, Angular, Nuxt, SvelteKit, Rust `target`, Gradle, Elixir `_build`, Swift `.build`, Flutter/Dart, Laravel, Rails, mypy and Ruff. Shared: npm, Yarn, pnpm, Bun, Deno, pip, uv, Hugging Face, Go, Gradle, Maven, Cargo, NuGet, Composer, CocoaPods, pub, Xcode DerivedData, Homebrew and browser caches, plus any folders you add. DevMon won't delete a dev server's cache while that server is running.
- **Your layout.** "Arrange" in the header reorders, hides or swaps parts of the dashboard; the choice is saved in your browser.
- **Menu-bar icon** (macOS). Shows memory % in colour. Clicking it shows sessions, servers and the last crash.
- **Light and dark.** The dashboard follows your system's appearance; the header button switches between Auto, Light and Dark. Keyboard shortcuts: `/` filter processes, `S` settings, `T` theme, `P` pause, `?` list them.

## Install

Requires macOS or Linux, and Node.js 20+.
- **macOS:** the menu-bar icon also needs `swiftc` (`xcode-select --install`).
- **Linux:** `install` sets up a systemd user service. Notifications use `notify-send` (libnotify), and crash explanations read the kernel log (`journalctl -k`), which may need your user in the `systemd-journal` or `adm` group. The menu-bar icon, browser tabs panel and "purge cached memory" are macOS-only.

```sh
# try it now (opens http://localhost:7777)
npx devmon-mac

# start at login (plus the menu-bar icon on macOS), and optionally connect your coding agents
npx devmon-mac install
```

Or from a clone:

```sh
git clone https://github.com/v-coder4u/devmon.git && cd devmon
node server.js          # foreground, http://localhost:7777
./install.sh            # start at login (+ menu-bar icon on macOS)
```

Something not working? `npx devmon-mac doctor` checks Node, the system tools DevMon reads, your settings file, the server (and whether an old copy is still running), start at login, and each coding agent's hooks, and prints the command that fixes each problem.

To remove it: `npx devmon-mac uninstall`, or `./uninstall.sh`. This removes the login items (or the systemd service on Linux) and DevMon's hooks from every coding agent. Your settings stay in `~/.devmon`.

## Coding agents (Claude Code, Codex, Gemini CLI)

```sh
npx devmon-mac hooks            # Claude Code   (or: node claude/install-hooks.js)
npx devmon-mac hooks codex      # OpenAI Codex CLI
npx devmon-mac hooks gemini     # Gemini CLI
npx devmon-mac hooks all        # every agent installed here
npx devmon-mac hooks codex --remove
```

| Agent | File | Guard before shell commands | Note added to your prompt | Status line |
|---|---|---|---|---|
| Claude Code | `~/.claude/settings.json` | `PreToolUse` (Bash) | `UserPromptSubmit` | yes |
| Codex | `~/.codex/hooks.json` | `PreToolUse` (Bash) | `UserPromptSubmit` | — |
| Gemini CLI | `~/.gemini/settings.json` | `BeforeTool` (`run_shell_command`) | `BeforeAgent` | — |

A backup of each file is saved first, and everything else in it is kept. If you already have your own Claude status line, DevMon leaves it alone. You can also connect agents from the dashboard's guard card. **Codex** runs new hooks only after you trust them: open Codex and run `/hooks` once.

The hooks fail open: if DevMon isn't running, the command goes ahead as usual. To run a blocked command anyway, tell the agent to run it anyway; it will prefix the command with `DEVMON_FORCE=1`.

## Any other tool: `devmon guard` and `devmon status`

For tools without hooks (Cursor, Aider, Makefiles, git hooks, your own scripts):

```sh
devmon guard -- npm run build          # runs it, or exits 2 with the reason when memory is too low
devmon guard 'make test && make e2e'   # one argument = a shell command line
devmon guard --check -- ./gradlew build   # only check (exit 0 = fine, 2 = held back)
devmon guard --force -- npm run build  # skip the check

devmon status          # memory, running servers and agent sessions
devmon status --json   # the same for scripts, prompts and status bars
```

`guard` uses the same rules as the agent guard (built-in heavy commands plus your own), passes on the command's exit code, and never blocks when DevMon isn't running. For example, in a Makefile: `build: ; devmon guard -- ./gradlew build`. (Installed with npx only? Use `npx devmon-mac guard …`.)

![What crashed and the Claude Code guard: a session the system killed for memory, with a resume command, and builds that were held back](docs/claude-guard.png)

## Configuration

Click **Settings** in the dashboard to change everything below: servers (including their environment variables), profiles, thresholds, guarded commands, the port and the Postgres login. Invalid values are rejected with a message.

Settings are saved in `~/.devmon/config.json` (change the location with `DEVMON_HOME`). You can also edit that file directly; restart DevMon afterwards. See [`config.example.json`](config.example.json).

| Key | Meaning |
|---|---|
| `services[]` | Servers DevMon can start: `id`, `name`, `cwd` (absolute or `~/…`), `port`, `capMb`, `kind` (`node` / `java` / `other`), `cmd` (`{cap}` is replaced by `capMb`), optional `env` |
| `profiles[]` | Named sets of service ids |
| `guardClaude` | Let the hook block heavy commands when memory is low (default `true`) |
| `notify` | Desktop notifications (default `true`) |
| `port` | Dashboard and API port (default `7777`). If you change it in Settings, DevMon restarts on the new port and updates the Claude hooks; the menu-bar icon (macOS) follows on its own |
| `checkUpdates` | Daily check for a newer release on GitHub (default `true`) |
| `autoCleanup` | When memory is critical, stop orphaned Playwright browsers and test workers (default `false`) |
| `autoRestart` | Restart a server that is well over its limit and still growing (default `false`) |
| `postgres` | Optional `user`, `db`, `password`, `port`, `psql` for the Postgres panel. `psql` is found automatically. `false` hides the panel |
| `thresholds` | When memory counts as tight or critical, and when to notify and hold back heavy commands. Defaults: `warnFreePct` 25, `criticalFreePct` 12, `warnMinutes` 20, `criticalMinutes` 5, `alertMinutes` 10 |
| `guardCommands[]` | Extra commands the coding-agent guard treats as heavy, e.g. `{ "pattern": "\\bmake release\\b", "label": "a release build", "gb": 2 }`. `pattern` is a regular expression |
| `appGroups[]` | Your own "By app" groups, checked before the built-in ones: `{ "pattern": "acme-agent|acme-sync", "name": "Acme tools" }` (regular expression, case-insensitive) |
| `extraCaches[]` | Your own caches to offer for clearing: `{ "path": "~/.cache/acme", "label": "Acme cache" }`. A `~/…` path is one shared folder; a plain path like `.acme-cache` is looked for in every project and never cleared while that project's server runs. Paths that could be a home or system folder are refused |
| `root` | Optional folder to scan for project caches. Without it, DevMon scans the folders of your dev servers |

Environment variables: `PORT` (overrides `port`), `DEVMON_HOME`, `DEVMON_ROOT`, `CLAUDE_SETTINGS` (another Claude settings file, for testing).

## What DevMon will and won't do

- It only stops processes you start or confirm in the dashboard, plus (if `autoCleanup` is on) orphaned Playwright browsers and test workers, meaning those whose parent has already exited.
- Every action that changes something is a POST that requires an `X-DevMon` header, and requests addressed to any host other than `localhost` / `127.0.0.1` are refused. Other websites can't trigger actions from your browser, including through DNS rebinding.
- "Purge cached memory" runs `sudo -n purge` and only works if you've allowed that without a password. It never asks for your password.
- The browser tabs panel (macOS) uses AppleScript. macOS asks for Automation permission the first time you use it, separately for each browser.

## Development

There are no dependencies and no build step. Edit `server.js` or `index.html` and restart the server (or just reload the page, for `index.html`).

- `npm test` runs the test suite (Node's built-in runner, no dependencies). It uses throwaway folders, so it never touches your DevMon settings or `~/.claude/settings.json`. The server tests (macOS and Linux) start real servers on spare ports.
- `npm run check` runs a syntax check on all scripts.
- `node docs/demo/demo-server.js` serves the dashboard with made-up data on port 7790, for UI work and screenshots. Nothing on your machine is read or changed.
- `PORT=7788 DEVMON_HOME=/tmp/devmon-test node server.js` runs a second, separate copy. Add `DEVMON_SIMULATE_FREE=8` to fake low memory, which makes the Claude hooks fire.

## License

MIT
