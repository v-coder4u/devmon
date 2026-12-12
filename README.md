# DevMon

[![test](https://github.com/v-coder4u/devmon/actions/workflows/test.yml/badge.svg)](https://github.com/v-coder4u/devmon/actions/workflows/test.yml)

**Keep a Mac or Linux machine with 8–16 GB of memory usable while it runs dev servers and AI coding agents.**

Run a frontend dev server, a backend, a browser full of tabs and two AI coding sessions at once, and the machine starts swapping. Then something gets killed: usually the dev server or the Claude session you were in the middle of. DevMon watches memory, warns you before it runs out, tells you what to stop, and keeps your coding agent from starting a 3 GB build at the worst moment.

```sh
npx devmon-mac            # try it: opens http://localhost:7777
```

![DevMon's overview: a sidebar of pages with counts, the memory gauge at 21% free with a "Do this now" list, memory, swap, CPU and disk, and one tile per page (servers, coding agents, disk, security, apps)](docs/screenshot.png?v=0.4.1)

<sub>Screenshot from the demo, with made-up data. Run <code>node docs/demo/demo-server.js</code> to click around it yourself.</sub>

## What it does

**Tells you before memory runs out, and what to do about it.**
A gauge shows how much memory is free and where the current trend leads. Under it, a "Do this now" list names the things that would free the most, each with a button: compact a Claude session that keeps growing, restart a leaking dev server, stop leftover test browsers or idle build daemons, close browser tabs. You get a desktop notification before things get critical.

**Keeps your coding agent from making it worse.**
With the optional hooks, Claude Code, Codex and Gemini CLI can't start builds, test suites or dev servers while memory is low. The agent is told why and what to free first. It still runs the command if you tell it to. Claude Code also gets a status line with memory and the chat's size.

**Runs your dev servers with a memory limit.**
Servers you start yourself are found automatically, whatever the stack. Save one, and DevMon starts it with a cap (`--max-old-space-size` for Node, `-Xmx` for Java), restarts it if it keeps growing past the cap, and switches between sets of servers with profiles.

**Learns what's normal for you, and warns before trouble.**
DevMon keeps 14 days of what each dev server usually uses, when you run it, and which ones you run together (on your Mac, nothing leaves it). From that it flags a server that's unusually big for *it*, suggests memory limits and work profiles (you apply them), and before you start a server or a profile it estimates what it will use: if memory would end up tight, it offers to stop something first, start anyway, or cancel. Claude Code gets the same check before a heavy build.

**Explains slowdowns.**
The Overview lists each time memory got tight in the last 24 hours and why: what started or grew just before it ("shop-api started, +1.4 GB; Claude Code grew +1 GB"), and what would avoid it next time. Crashes and the "memory critical" notification name the likely cause too.

**Explains crashes.**
When a dev server or Claude session disappears, DevMon checks whether the system killed it for memory and saves what was running just before. For a Claude session it gives you the `claude --resume` command to get it back.

**Shows where memory and disk go.**
Memory per app (browsers, IDEs, Docker, simulators, MCP servers, test workers, …), processes growing fast, open tabs per browser, Postgres and Docker, and caches you can clear, each with a plain explanation of what clearing it costs. Project packages lists `node_modules` across your projects: the ones you haven't touched for 90+ days can go in one click (with the command that brings them back), and "Check for duplicates" shows how much the same package versions take in several projects.

**Maps your disk.**
Click the Disk card to see your home folder as coloured blocks, sized by the space each folder takes and coloured by what it is: caches, installed packages, developer tools (Xcode, Android emulators and SDKs, simulators), iPhone backups and virtual machines, games, your own files, the Trash. Click a block to see what it is in plain words; open it to go inside.

- **What can go:** caches and a project's installed packages can be deleted; your own files, backups and virtual machines can only be moved to the Trash. A running server's `node_modules` is never deleted, and keys and passwords (`~/.ssh`, `~/.gnupg`, `~/.aws`, Keychains) never get a button.
- **Any folder or drive:** pick your whole disk, an external drive, or type any folder. Outside your home folder the map only measures (view only), and "Show in Finder" takes you there.
- **Your own rules:** in Settings → Disk map rules, mark a folder (`~/work/datasets`, or a name like `.terraform`) as a cache, as your files, or as never to be touched.
- **Linux too:** Flatpak and Snap caches, XDG folders, Steam and the Linux Trash are recognised.

<img src="docs/disk-map.png?v=0.4.1" alt="The Disk page: the home folder as coloured blocks sized by space, with what each kind is and the disk's free space" width="720">

**Stops a tricked coding agent.**
Instructions hidden in a web page, an issue or a package can talk an agent into something harmful. With the hooks connected, DevMon checks every command (and every file read or edit) before Claude Code, Codex or Gemini CLI runs it. It looks for running code downloaded on the spot, reading SSH keys or cloud logins, sending files to another computer, wiping your home folder or the disk, adding something that starts by itself, turning off Gatekeeper, SIP or the firewall, and changing DevMon's own settings or the agent's hooks. Claude Code asks you first, with DevMon's reason. Codex and Gemini CLI can't ask from a hook, so they're stopped and told to leave it to you. Everyday work (`rm -rf node_modules`, `curl localhost`, `ssh`, `git push`) isn't affected. It's a tripwire for the obvious moves, not a sandbox, and it can be turned off on the guard card.

**Helps after a bad link.**
"I clicked a bad link" on the Security page checks what a malicious link usually leaves on a Mac: browser extensions installed by a policy, in developer mode or by a program; sites allowed to send notifications (the fake "your Mac is infected" pop-ups); recent downloads that are scripts or unsigned apps and installers; commands you were talked into pasting (download-and-run, hidden base64, removing macOS's download warning, fake password prompts); a proxy, hand-set DNS or `/etc/hosts` faking a login site; configuration profiles. Then it lists the steps in order, starting with the one that matters most: change your passwords from another device. It reads only, and checks signatures offline. Nothing on a Mac can show a password typed into a fake page.

**Scans files for malware, when you ask.**
"Scan files" on the Security page (or `devmon security scan`) checks Downloads, your Applications, the places malware usually lands (quick scan), a folder or file you pick, or everything (full scan). It recognises files by their contents, not their names, and looks for:
- files on a list of known bad SHA-256 hashes;
- what DevMon's bundled rules describe: fake "enter your password" dialogs, downloaded code run on the spot, hidden (base64) commands, remote-control shells, keychain dumps, collectors of browser passwords and crypto wallets, files sent off to Telegram or Discord bots, hidden miners, and switching off Gatekeeper;
- names that hide what a file is (`invoice.pdf.app`, right-to-left characters);
- archives, opened in memory: zip, tar, gzip and installer packages (`.pkg`, including their install scripts). Decompression bombs, and members that climb out of their folder or link to your keys, are findings too.

On macOS it also checks code signatures:
- an app or program from the internet that nobody signed;
- an app changed after it was signed;
- an app named like Chrome, Microsoft's apps, 1Password, VLC or Sublime Text that isn't signed by their real developer.

What to do with a finding:
- **Quarantine** moves the file into a private folder where it can't run. **Restore** checks it is unchanged, then puts it back.
- **Move to Trash** is offered for whole apps.
- **Not a problem** stops that rule flagging that exact file again.

Every finding goes into an incident log whose entries are chained together by hashes, so editing or deleting a line shows up. Agent-guard catches go there too. Nothing is ever run, uploaded or deleted. The rules are bundled with DevMon and nothing is downloaded. Files unchanged since the last scan aren't read again, so a second scan takes seconds.

What it doesn't do:
- It doesn't watch new files as they arrive.
- It can't catch brand-new malware that no rule describes.
- Its list of known-bad hashes is tiny until signed rule updates arrive.

macOS's own XProtect keeps running alongside it.

**Checks what starts by itself.**
The Security card lists everything set to run on its own (launch agents and daemons, systemd services and autostart entries on Linux, crontab, and suspicious lines in shell startup files like `~/.zshrc`) and explains anything that looks like something an attacker left behind: code downloaded and run on the spot, remote-control shells, hidden or temporary folders, unsigned programs, fake `com.apple` names. "Disable" stops it and moves it to a quarantine folder (a shell or crontab line is commented out instead); Restore puts it back, and "Trust" stops it being flagged until it changes. Nothing is ever deleted, nothing leaves your machine, and it only runs when you click Scan. The same Scan also checks every program running right now: one running from a temporary folder or Downloads, named like part of macOS but living elsewhere, kept in a hidden folder, unsigned (outside your home folder, where your own builds live), or whose file was deleted after it started, and one level more serious if it also accepts network connections. You can show it in Finder, quit it (your own programs only; others get the `sudo kill` command) or trust it until it's updated. Every Scan also shows whether the system's own protection is on: the firewall, FileVault, Gatekeeper, System Integrity Protection and automatic security updates (on Linux: disk encryption, ufw/firewalld and unattended upgrades), plus sharing services like Remote Login that are worth knowing about. "Open Settings" takes you to the right page; DevMon never changes these itself.

A separate "Scan for secrets" looks through your own git projects (ones you've committed to) for API keys and tokens in files git tracks (AWS, GitHub, Slack, Stripe, Google, OpenAI, Anthropic, private keys), `.env` files git would commit or already tracks, key and credential files other users can read (`~/.ssh`, `~/.aws/credentials`, `.env`…) and keys pasted into your shell history. "Make private" sets the permissions to 600 and "Add to .gitignore" adds the line; a key that's already committed gets a link to replace it with its provider. Keys are only ever shown masked. It isn't an antivirus: macOS's own XProtect still does that.

<img src="docs/security.png?v=0.3.1" alt="The Security card with two high findings, a quarantined item and the list of items that look fine" width="720">

**Works the way you do.**
The dashboard is a few pages in a sidebar: an Overview that fits on one screen (the memory gauge, what to do now, the vitals, and a tile per page saying what needs you there), then Servers, Coding agents, Disk, Caches, Security, and Apps & processes, each with a count when something needs a look. Light and dark themes, cards you can reorder and hide on each page ("Arrange" in the sidebar), keyboard shortcuts (1–7 switch pages, `?` lists the rest), and a menu-bar icon on macOS that shows memory in colour.

<details>
<summary>Stacks, commands and caches it knows</summary>

- **Dev servers:** Next.js, Vite, Nuxt, Astro, Remix, SvelteKit, Angular, Spring Boot, Django, FastAPI, Flask, Rails, Laravel, Phoenix, ASP.NET, Flutter, Vapor, Go, Rust, Bun, Deno and others. Anything listening on a port from a folder with a project file (package.json, pom.xml, Cargo.toml, go.mod, …) is found.
- **Commands the guard holds back:** npm/pnpm/yarn/bun builds and dev servers, Maven, Gradle, sbt, Cargo, Go, .NET, Swift, Xcode, Flutter, Bazel, pytest, Jest/Vitest, RSpec, PHPUnit, mix, `tsc`, Docker builds, plus any you add.
- **Agent sessions listed:** Claude Code, Codex, Gemini CLI, Aider, opencode and other terminal agents.
- **Project caches:** Next.js, Vite, Turborepo, Parcel, Angular, Nuxt, SvelteKit, Rust `target`, Gradle, Elixir `_build`, Swift `.build`, Flutter/Dart, Laravel, Rails, mypy, Ruff. A cache is never cleared while its project's server is running.
- **Shared caches:** npm, Yarn, pnpm, Bun, Deno, pip, uv, Hugging Face, Go, Gradle, Maven, Cargo, NuGet, Composer, CocoaPods, pub, Xcode DerivedData, Homebrew and browser caches, plus any folders you add.

</details>

## Install

Needs macOS or Linux and Node.js 20 or newer. Nothing else.

```sh
npx devmon-mac             # run it now
npx devmon-mac install     # start at login, and choose which coding agents to connect
```

Or from a clone:

```sh
git clone https://github.com/v-coder4u/devmon.git && cd devmon
node server.js             # run it now
./install.sh               # start at login
```

- **macOS:** the menu-bar icon is built during install and needs `swiftc` (`xcode-select --install`).
- **Linux:** install sets up a systemd user service. Notifications use `notify-send`. Crash explanations read the kernel log (`journalctl -k`), which may need your user in the `systemd-journal` or `adm` group. The menu-bar icon, the browser tabs panel and "purge cached memory" are macOS-only.

Something not working? `npx devmon-mac doctor` checks everything DevMon depends on and prints the command that fixes each problem.

To remove it: `npx devmon-mac uninstall` (or `./uninstall.sh`). That removes the login items and DevMon's hooks from every coding agent. Your settings stay in `~/.devmon`.

## Coding agents

```sh
npx devmon-mac hooks all        # every agent installed here
npx devmon-mac hooks            # just Claude Code
npx devmon-mac hooks codex      # just Codex
npx devmon-mac hooks gemini     # just Gemini CLI
npx devmon-mac hooks codex --remove
```

You can also connect and disconnect them from the dashboard.

| Agent | Settings file | Holds back heavy commands | Adds a note to your prompt | Status line |
|---|---|---|---|---|
| Claude Code | `~/.claude/settings.json` | `PreToolUse` (Bash) | `UserPromptSubmit` | yes |
| Codex | `~/.codex/hooks.json` | `PreToolUse` (Bash) | `UserPromptSubmit` | — |
| Gemini CLI | `~/.gemini/settings.json` | `BeforeTool` (`run_shell_command`) | `BeforeAgent` | — |

- Each file is backed up first, and everything else in it is kept, including a Claude status line you already have.
- **Codex** only runs new hooks after you trust them: open Codex and run `/hooks` once.
- The hooks never get in the way when DevMon is off: if it isn't running, every command goes ahead.
- To run a held-back command anyway, tell the agent to run it anyway. It prefixes the command with `DEVMON_FORCE=1`.

![The Coding agents page: running sessions with their memory, the guard for coding agents with a download it asked about and a credentials read it refused, and what crashed](docs/claude-guard.png?v=0.4.1)

### Any other tool

For tools without hooks (Cursor, Aider, Makefiles, git hooks, your own scripts), put `devmon guard` in front of the command:

```sh
devmon guard -- npm run build             # runs it, or stops with the reason when memory is too low
devmon guard 'make test && make e2e'      # one argument is run as a shell command line
devmon guard --check -- ./gradlew build   # only check: exit 0 = fine, 2 = held back
devmon guard --force -- npm run build     # skip the check

devmon status                             # memory, running servers and agent sessions
devmon status --json                      # the same, for scripts and status bars
```

`guard` uses the same rules as the agent hooks, passes on the command's exit code, and never blocks when DevMon isn't running. In a Makefile: `build: ; devmon guard -- ./gradlew build`. If you only use npx, write `npx devmon-mac guard …`.

## When memory counts as low

DevMon uses the share of memory that is free or can be freed quickly (cached files included), the same measure macOS uses for memory pressure.

| | Free memory | or runs out in | What happens |
|---|---|---|---|
| Fine | over 25% | | Nothing. The trend is shown but never alarms. |
| Tight | under 25% | under 20 min | The gauge turns amber and "Do this now" appears. |
| Critical | under 12% | under 5 min | The gauge turns red. |

You get a notification (at most one every 5 minutes), and coding agents are held back from heavy commands, once free memory is under 12% or runs out in under 10 minutes. A command is also held back when it needs more memory than is available (a 2.5 GB build with 2 GB free) and free memory is under 30%.

A trend only counts once free memory is already getting low, so a short spike while plenty is free doesn't raise an alarm. Every number here can be changed in Settings.

## Questions

**Does DevMon itself use much memory?**
40–60 MB for the server (the number Activity Monitor shows), with a dashboard open, measured after hours of running. It takes a reading every 5 seconds and uses around 2% of one CPU core. The macOS menu-bar icon adds about 12 MB.

**Does it send anything anywhere?**
No. It only listens on `127.0.0.1`. Its one internet request is a once-a-day check for a newer release on GitHub, which sends nothing about you or your machine. Turn it off in Settings.

**Will it stop something I care about?**
Only when you click Stop, or confirm a bulk action. The one exception is the optional auto-cleanup, which stops leftover Playwright browsers and test workers whose parent has already exited, and never touches your dev servers or agent sessions.

**Can a website trigger actions through it?**
No. Every action needs an `X-DevMon` header that other sites can't send, and requests addressed to any host other than `localhost` / `127.0.0.1` are refused, which also blocks DNS rebinding.

**Windows?**
Not yet.

**Why is it called `devmon-mac` if it runs on Linux?**
It started on the Mac. The package name stays so existing installs keep working.

## Configuration

Everything is editable in the dashboard under **Settings**: servers (with their environment variables), profiles, thresholds, guarded commands, app groups, caches, the port and the Postgres login. Invalid values are rejected with a message.

Settings live in `~/.devmon/config.json` (move them with `DEVMON_HOME`). You can edit the file directly and restart DevMon; see [`config.example.json`](config.example.json).

<details>
<summary>All settings</summary>

| Key | Meaning |
|---|---|
| `services[]` | Servers DevMon can start: `id`, `name`, `cwd` (absolute or `~/…`), `port`, `capMb`, `kind` (`node` / `java` / `other`), `cmd` (`{cap}` is replaced by `capMb`), optional `env` |
| `profiles[]` | Named sets of service ids |
| `guardClaude` | Hold back heavy commands from coding agents when memory is low (default `true`) |
| `notify` | Desktop notifications (default `true`) |
| `port` | Dashboard and API port (default `7777`). Changing it in Settings restarts DevMon on the new port and updates the agent hooks; the menu-bar icon follows on its own |
| `checkUpdates` | Daily check for a newer release on GitHub (default `true`) |
| `autoCleanup` | When memory is critical, stop leftover Playwright browsers and test workers (default `false`) |
| `autoRestart` | Restart a server that is well over its limit and still growing (default `false`) |
| `postgres` | Optional `user`, `db`, `password`, `port`, `psql` for the Postgres panel. `psql` is found automatically. `false` hides the panel |
| `thresholds` | `warnFreePct` 25, `criticalFreePct` 12, `warnMinutes` 20, `criticalMinutes` 5, `alertMinutes` 10 (see [When memory counts as low](#when-memory-counts-as-low)) |
| `guardCommands[]` | Extra commands to hold back, e.g. `{ "pattern": "\\bmake release\\b", "label": "a release build", "gb": 2 }`. `pattern` is a regular expression |
| `appGroups[]` | Your own "By app" groups, checked before the built-in ones: `{ "pattern": "acme-agent\|acme-sync", "name": "Acme tools" }` (regular expression, case-insensitive) |
| `extraCaches[]` | Your own caches to offer for clearing: `{ "path": "~/.cache/acme", "label": "Acme cache" }`. A `~/…` path is one shared folder; a plain path like `.acme-cache` is looked for in every project. Paths that could be a home or system folder are refused |
| `root` | Optional folder to scan for project caches. Without it, DevMon scans the folders of your dev servers |

Environment variables: `PORT` (overrides `port`), `DEVMON_HOME`, `DEVMON_ROOT`, `CLAUDE_SETTINGS` (another Claude settings file, for testing).

</details>

## Good to know

- **Only you can use DevMon.** It listens on your own computer only, and every request must also prove it comes from your account:
  - **The dashboard:** `devmon` and the menu bar's "Open DevMon" sign your browser in once, and it stays in for a year. Elsewhere it shows a lock screen, where you can paste the key from `~/.devmon/token`.
  - **Agent hooks, CLI and menu bar:** they sign every request, and they ignore an answer that doesn't prove it came from DevMon. So a program that grabs DevMon's port while it's off can't fake answers to your agents.
  - **From `curl`:** add `-H "X-DevMon-Token: $(cat ~/.devmon/token)"`.
  - **If the key leaks:** delete `~/.devmon/token` and restart DevMon to get a new one.
  - **After updating from 0.6 or earlier:** run `devmon install` again, so the menu-bar icon is rebuilt with the key.

- "Purge cached memory" runs `sudo -n purge`, which only works if you've allowed that without a password. DevMon never asks for your password.
- The disk map measures your home folder with `du`, several folders at once, when you first open it (usually well under a minute; a whole disk can take several minutes). It keeps the last result, also across restarts, and shows it at once while a fresh one runs. On macOS, folders the system protects (Desktop, Documents, Downloads, iCloud Drive, and every app's own data) each need permission, and for app data macOS asks once per app. Rather than set off those prompts, DevMon leaves them out until you give its Node **Full Disk Access** once: the map shows the steps (System Settings → Privacy & Security → Full Disk Access, add `/usr/local/bin/node` or wherever your Node is, restart DevMon), and `devmon doctor` says whether it's granted. "Move to Trash" moves the item into your Trash, where you can drag it back out (Finder's "Put Back" isn't available for it). "Delete" and "Empty Trash" can't be undone, and both ask first. Installed packages are only offered for deletion inside a project (next to its `package.json`, `Podfile` or Python venv), never inside apps, editors or Node version managers.
- The browser tabs panel (macOS) uses AppleScript. macOS asks for Automation permission the first time, once per browser.

## Development

No dependencies and no build step. Edit `server.js` and restart it, or edit `index.html` and reload the page.

- `npm test` runs the tests with Node's built-in runner. They use throwaway folders, so they never touch your DevMon settings or your agents' settings files.
- `npm run check` checks the syntax of every script.
- `node docs/demo/demo-server.js` serves the dashboard with made-up data on port 7790, for UI work and screenshots. Nothing on your machine is read or changed.
- `PORT=7788 DEVMON_HOME=/tmp/devmon-test node server.js` runs a second, separate copy. Add `DEVMON_SIMULATE_FREE=8` to fake low memory and make the hooks fire.

Issues and pull requests are welcome. [CLAUDE.md](CLAUDE.md) describes how the code fits together.

## License

[MIT](LICENSE)
