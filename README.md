# DevMon

**Keep a Mac with 8–16 GB of memory usable while it runs dev servers and AI coding agents.**

Run a Next.js app, a Spring Boot backend, Chrome and two Claude Code sessions at once, and the Mac starts swapping. Then something gets killed: usually the dev server or the Claude session you were in the middle of. DevMon watches memory, predicts when it will run out, and steps in before it does.

It is a single Node.js file with no dependencies. It runs only on your own machine, listens only on `127.0.0.1`, and sends nothing anywhere.

![DevMon dashboard: memory is getting tight, with a forecast, dev servers and their memory limits](docs/screenshot.png)

<sub>Screenshot from the demo, with made-up data. Run <code>node docs/demo/demo-server.js</code> to click around it yourself.</sub>

## What it does

- **Forecasts memory.** It tracks memory use and memory pressure, and estimates how many minutes are left at the current rate. You get a macOS notification before it runs out.
- **Manages dev servers.** Servers you start yourself are found automatically. Save one, and DevMon can start it with a memory limit (`--max-old-space-size` for Node, `-Xmx` for Java). Profiles switch between sets of servers, starting them one at a time. If a server keeps growing past its limit, DevMon can restart it automatically.
- **Guards Claude Code** (optional hooks):
  - When memory is low, Claude is stopped from starting builds, test suites or dev servers. It gets a short explanation of what to free first.
  - A note is added to your prompts when memory is tight, or when the session itself has grown large.
  - A status line shows memory, this chat's size and which dev servers are running.
- **Explains crashes.** When a dev server or Claude session disappears, DevMon checks whether macOS killed it for memory and saves the state just before. For Claude sessions it also gives you a `claude --resume` command.
- **Finds leaks.** Processes that grow fast over 10 minutes are flagged.
- **Shows where memory goes.** Usage is broken down by app group (Chrome, IDEs, Docker, MCP servers, test workers, …), with leftover Playwright browsers, duplicate Chrome tabs, Next.js caches, and Postgres, Redis and Docker usage.
- **Menu-bar icon.** Shows memory % in colour. Clicking it shows sessions, servers and the last crash.

## Install

Requires macOS and Node.js 18+. The menu-bar icon also needs `swiftc` (`xcode-select --install`).

```sh
# try it now (opens http://localhost:7777)
npx devmon-mac

# start at login, with the menu-bar icon, and optionally connect Claude Code
npx devmon-mac install
```

Or from a clone:

```sh
git clone https://github.com/v-coder4u/devmon.git && cd devmon
node server.js          # foreground, http://localhost:7777
./install.sh            # start at login + menu-bar icon
```

To remove it: `npx devmon-mac uninstall`, or `./uninstall.sh`. This removes the login items and DevMon's Claude Code hooks. Your settings stay in `~/.devmon`.

## Claude Code

```sh
npx devmon-mac hooks            # or: node claude/install-hooks.js
npx devmon-mac hooks --remove
```

This adds a `PreToolUse` hook (for Bash), a `UserPromptSubmit` hook and a status line to `~/.claude/settings.json`. A backup is saved first. If you already have your own status line, DevMon leaves it alone. You can also click **Connect Claude Code** on the dashboard.

The hooks fail open: if DevMon isn't running, they print nothing and Claude carries on as usual. To run a blocked command anyway, tell Claude to run it anyway; it will prefix the command with `DEVMON_FORCE=1`.

![What crashed and the Claude Code guard: a session macOS killed for memory, with a resume command, and builds that were held back](docs/claude-guard.png)

## Configuration

Settings live in `~/.devmon/config.json`. Change the location with `DEVMON_HOME`. The file is created on first run, and the dashboard writes to it when you save a server, change a limit or flip a setting. See [`config.example.json`](config.example.json).

| Key | Meaning |
|---|---|
| `services[]` | Servers DevMon can start: `id`, `name`, `cwd` (absolute or `~/…`), `port`, `capMb`, `kind` (`node` / `java` / `other`), `cmd` (`{cap}` is replaced by `capMb`), optional `env` |
| `profiles[]` | Named sets of service ids |
| `guardClaude` | Let the hook block heavy commands when memory is low (default `true`) |
| `notify` | macOS notifications (default `true`) |
| `autoCleanup` | When memory is critical, stop orphaned Playwright browsers and test workers (default `false`) |
| `autoRestart` | Restart a server that is well over its limit and still growing (default `false`) |
| `postgres` | Optional `user`, `db`, `password`, `port`, `psql` for the Postgres panel. `psql` is found automatically. `false` hides the panel |
| `root` | Optional folder to scan for `.next` caches |

Environment variables: `PORT` (default `7777`), `DEVMON_HOME`, `DEVMON_ROOT`.

## What DevMon will and won't do

- It only stops processes you start or confirm in the dashboard, plus (if `autoCleanup` is on) orphaned Playwright browsers and test workers, meaning those whose parent has already exited.
- Every action that changes something is a POST that requires an `X-DevMon` header. Other websites can't trigger it from your browser.
- "Purge cached memory" runs `sudo -n purge` and only works if you've allowed that without a password. It never asks for your password.
- The Chrome tabs panel uses AppleScript. macOS asks for Automation permission the first time you use it.

## Development

There are no dependencies and no build step. Edit `server.js` or `index.html` and restart the server (or just reload the page, for `index.html`).

- `npm run check` runs a syntax check on all scripts.
- `node docs/demo/demo-server.js` serves the dashboard with made-up data on port 7790, for UI work and screenshots. Nothing on your Mac is read or changed.
- `PORT=7788 DEVMON_HOME=/tmp/devmon-test node server.js` runs a second, separate copy. Add `DEVMON_SIMULATE_FREE=8` to fake low memory, which makes the Claude hooks fire.

## License

MIT
