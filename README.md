# Brynfort

**Autonomous security for developers and AI agents.** Formerly DevMon.

[![test](https://github.com/v-coder4u/brynfort/actions/workflows/test.yml/badge.svg)](https://github.com/v-coder4u/brynfort/actions/workflows/test.yml)

**Keep a Mac or Linux machine with 8–16 GB of memory usable while it runs dev servers and AI coding agents.**

Run a frontend dev server, a backend, a browser full of tabs and two AI coding sessions at once, and the machine starts swapping. Then something gets killed: usually the dev server or the Claude session you were in the middle of. Brynfort watches memory, warns you before it runs out, tells you what to stop, and keeps your coding agent from starting a 3 GB build at the worst moment.

```sh
npx brynfort            # try it: opens http://localhost:7777
```

![Brynfort's overview on one screen: a gauge at 21% available, "Memory is getting tight." with a "Do this now" list (compact a Claude session, restart a leaking Next.js server, stop a Spring Boot API), then memory, swap, processor and disk cards, a row of page tiles and the last 10 minutes](docs/screenshot.png?v=0.7.1)

<sub>Screenshot from the demo, with made-up data. Run <code>node docs/demo/demo-server.js</code> to click around it yourself.</sub>

## What it does

**Tells you before memory runs out, and what to do about it.**
A gauge shows how much memory is free and where the current trend leads. Under it, a "Do this now" list names the things that would free the most, each with a button: compact a Claude session that keeps growing, restart a leaking dev server, stop leftover test browsers or idle build daemons, close browser tabs. You get a desktop notification before things get critical, and on a Mac it carries the fix as a button: "Stop shop-web (1.4 GB)", "Restart api" for a server that's leaking, "Stop 3 leftovers", or "Quiet for 1 hour". The same buttons are in the menu-bar icon's menu for 15 minutes. Brynfort only offers your own dev servers and leftover test browsers there, never Claude, apps or databases, and checks again before it stops anything.

**Keeps your coding agent from making it worse.**
With the optional hooks, Claude Code, Codex and Gemini CLI can't start builds, test suites or dev servers while memory is low. The agent is told why and what to free first. It still runs the command if you tell it to. Claude Code also gets a status line with memory and the chat's size.

**Runs your dev servers with a memory limit.**
Servers you start yourself are found automatically, whatever the stack. Save one, and Brynfort starts it with a cap (`--max-old-space-size` for Node, `-Xmx` for Java), restarts it if it keeps growing past the cap, and switches between sets of servers with profiles.

**Learns what's normal for you, and warns before trouble.**
Brynfort keeps 14 days of what each dev server usually uses, when you run it, and which ones you run together (on your Mac, nothing leaves it). From that it flags a server that's unusually big for *it*, suggests memory limits and work profiles (you apply them), and before you start a server or a profile it estimates what it will use: if memory would end up tight, it offers to stop something first, start anyway, or cancel. Claude Code gets the same check before a heavy build.

**Answers questions.**
Press ⌘K and pick a question, or type to find one: "Why is my Mac slow?", "What can I close?", "Is it safe to clear Gradle?", "What is on port 3000?", "What is swap?", "Restart shop-web". The list is filled in with your own servers, ports and caches, so every question on it works. Brynfort answers from what it measures, in a sentence or two, with a button for the fix. The answers come from rules on your Mac, not from an AI service: nothing is sent anywhere, and nothing runs until you press the button.

<img src="docs/ask.png?v=0.7.1" alt="Ask Brynfort answering &quot;What can I close?&quot;: five things, biggest win first, each with a button: restart the leaking shop-web, show Chrome tabs, copy /compact, stop leftovers, stop shop-api" width="720">

**Tells a leak from a warm-up.**
A server that grows while it starts and then levels off is normal; one that climbs in a steady line for half an hour isn't. Brynfort watches 30 minutes of each server's memory and says which it is ("leaking 29 MB/min for 30 min; reaches its limit in about 25 min"), so builds and start-ups don't raise false alarms. A coding agent's session growing with its conversation is never called a leak.

**Shows your ports and network.**
The Ports page lists every port something of yours listens on, with the server or app behind it and how long it has run (macOS's own, like AirPlay on 5000 and 7000, are marked and never offered a Stop). The Network page shows download and upload now and for the last 10 minutes, which apps are using the connection, and who is connected to each dev server: one nobody is using may be one you forgot. Addresses are never looked up, so Brynfort itself sends nothing.

<img src="docs/network.png?v=0.7.1" alt="The Network page: download and upload now and over 10 minutes, apps on the network with their speeds and connections, and who's using each dev server, with a Stop button on one nobody is connected to" width="720">

**Fits how you work.**
The first time you open it, Brynfort asks what you build: Frontend, Backend, Mobile, DevOps & platform, Data & ML, Systems (Go & Rust) or AI-agent heavy, one or several. Your pages come first in the sidebar, the Overview's tiles follow (a DevOps setup shows Stacks, Docker, Ports, Network, Security and History), and the Stacks page shows the stacks that go with them. Every other page is under "More pages", and "Show everything" puts it all back. Change it any time from the chip under the status.

<img src="docs/roles.png?v=0.8.0" alt="The first-open role picker: Frontend, Backend, Mobile, DevOps &amp; platform, Data &amp; ML, Systems and AI-agent heavy, with Backend and DevOps picked" width="720">

**Knows your stack.**
The Stacks page has a card for each kind of development Brynfort finds on your computer, and you pick which ones show in Settings ("What do you build with?"):

- **Docker** (Docker Desktop, OrbStack, Colima, Podman): how much memory the VM holds against what your containers really use, and how to shrink it; containers about to be killed at their limit; build cache, dangling images and stopped containers to clear with a button. Volumes hold data, so Brynfort only shows the command.
- **Kubernetes** (kind, minikube, k3d, Docker Desktop, OrbStack, Rancher Desktop): pods killed for running out of memory with the `kubectl` command that raises the limit, crash loops with the command for their last log, pods near or without a limit. Read-only, and only local clusters: Brynfort never looks at a remote one.
- **Python & ML**: Jupyter kernels that hold gigabytes after you closed the tab (stop the idle ones), pytest-xdist starting a worker per core, big training scripts, pip/uv/Hugging Face caches.
- **iOS & Android**: booted simulators and what they use, Android emulators and the RAM they were given, Gradle and Kotlin daemons left from builds, simulator runtimes you haven't used in 90 days.
- **Go & Rust**: rust-analyzer and gopls (one per editor window), Rust's `target/` folders, Go's caches.
- **Java and Node**: a summary that points to their detail on the Servers page.

<img src="docs/stacks.png?v=0.8.0" alt="The Stacks page: cards for Java, JavaScript &amp; Node, Python &amp; ML (two Jupyter kernels holding 2.9 GB, Stop kernel buttons) and Docker (the VM holds 7.1 GB while containers use 2.2 GB; a container at 92% of its limit; Stop buttons)" width="720">

**Looks inside Java apps.**
For every JVM you run (Spring Boot, Gradle, Maven, IntelliJ…), the Servers page shows the heap in use against its limit, what survives garbage collection, how much of the time the app is paused for GC, and its threads. It says when an app is running out of heap, when what survives GC keeps growing (a leak) or the thread count keeps climbing, why the process uses more than its `-Xmx` (metaspace, thread stacks and compiled code live outside the heap), and when `-Xmx` is far bigger than the app ever needs. It reads the counters every JVM already publishes (what `jstat` reads), so it starts no Java tool. A thread dump, a class histogram or a GC are one click away (they use your JDK's `jcmd`), summarised in plain words: threads grouped by name, the classes filling the heap.

<img src="docs/java.png?v=0.8.0" alt="The Java card: a Spring Boot API and a Gradle daemon, each with heap in use against its limit, GC time, threads and memory outside the heap, plus Thread dump, Class histogram and Run GC buttons" width="720">

**Sums up your week.**
The History page opens with the last 7 days next to the 7 before: how long memory was tight and at what time of day, the worst day, crashes, how many commands your agents ran and what the guard held back, and the heaviest commands. On Monday morning one notification gives you the short version (turn it off in Settings). Ask Brynfort "How was my week?" for the same report.

<img src="docs/week.png?v=0.8.0" alt="This week on the History page: better than the week before, tight 2.1 h, worst day Tuesday, mostly 15:00–17:00, 412 agent commands with 6 held back, the hours memory was tight, and the heaviest commands" width="720">

**Explains slowdowns.**
The Overview lists each time memory got tight in the last 24 hours and why: what started or grew just before it ("shop-api started, +1.4 GB; Claude Code grew +1 GB"), and what would avoid it next time. Crashes and the "memory critical" notification name the likely cause too.

**Explains crashes.**
When a dev server or Claude session disappears, Brynfort checks whether the system killed it for memory and saves what was running just before. For a Claude session it gives you the `claude --resume` command to get it back.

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
Instructions hidden in a web page, an issue or a package can talk an agent into something harmful. With the hooks connected, Brynfort checks every command (and every file read or edit) before Claude Code, Codex or Gemini CLI runs it. It looks for running code downloaded on the spot, reading SSH keys or cloud logins, sending files to another computer, wiping your home folder or the disk, adding something that starts by itself, turning off Gatekeeper, SIP or the firewall, and changing Brynfort's own settings or the agent's hooks. Claude Code asks you first, with Brynfort's reason. Codex and Gemini CLI can't ask from a hook, so they're stopped and told to leave it to you. Everyday work (`rm -rf node_modules`, `curl localhost`, `ssh`, `git push`) isn't affected. It's a tripwire for the obvious moves, not a sandbox, and it can be turned off on the guard card.

**Helps after a bad link.**
"I clicked a bad link" on the Security page checks what a malicious link usually leaves on a Mac: browser extensions installed by a policy, in developer mode or by a program; sites allowed to send notifications (the fake "your Mac is infected" pop-ups); recent downloads that are scripts or unsigned apps and installers; commands you were talked into pasting (download-and-run, hidden base64, removing macOS's download warning, fake password prompts); a proxy, hand-set DNS or `/etc/hosts` faking a login site; configuration profiles. Then it lists the steps in order, starting with the one that matters most: change your passwords from another device. It reads only, and checks signatures offline. Nothing on a Mac can show a password typed into a fake page.

**Scans files for malware, when you ask.**
"Scan files" on the Security page (or `brynfort security scan`) checks Downloads, your Applications, the places malware usually lands (quick scan), a folder or file you pick, or everything (full scan). It recognises files by their contents, not their names, and looks for:
- files on a list of known bad SHA-256 hashes;
- what Brynfort's bundled rules describe: fake "enter your password" dialogs, downloaded code run on the spot, hidden (base64) commands, remote-control shells, keychain dumps, collectors of browser passwords and crypto wallets, files sent off to Telegram or Discord bots, hidden miners, and switching off Gatekeeper;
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
- **Trust this developer** (macOS) stops findings in apps signed by that developer, while the signature is intact. A copy changed after signing is still flagged, and so is an app named like another company's.
- **Skip a folder** (under "Skipped and trusted", or `brynfort security skip add PATH`) keeps a folder or file out of quick, Downloads, Applications and full scans. Scanning it on purpose still checks it.

Every finding goes into an incident log whose entries are chained together by hashes, so editing or deleting a line shows up. Agent-guard catches go there too. Nothing is ever run, uploaded or deleted. The rules are bundled with Brynfort and nothing is downloaded. Files unchanged since the last scan aren't read again, so a second scan takes seconds.

What it doesn't do:
- It doesn't watch new files as they arrive.
- It can't catch brand-new malware that no rule describes.
- Its list of known-bad hashes is tiny until signed rule updates arrive.

macOS's own XProtect keeps running alongside it.

**Checks what starts by itself.**
The Security card lists everything set to run on its own: launch agents and daemons, plus background items launchd has loaded from anywhere else (an app's own login-item helpers, or something loaded by hand from `/tmp`); systemd services, timers and autostart entries on Linux; your crontab, `/etc/crontab`, `/etc/cron.d` and the `cron.daily`-style scripts; and suspicious lines in shell startup files, your own (`~/.zshrc`, fish config) and system-wide (`/etc/profile.d`, `/etc/zshrc`) and explains anything that looks like something an attacker left behind: code downloaded and run on the spot, remote-control shells, hidden or temporary folders, unsigned programs, fake `com.apple` names. "Disable" stops it and moves it to a quarantine folder (a shell or crontab line is commented out instead; system-wide items and apps' own helpers get the command or the System Settings page instead of a button); Restore puts it back, and "Trust" stops it being flagged until it changes. Nothing is ever deleted, nothing leaves your machine, and it only runs when you click Scan. The same Scan also checks every program running right now: one running from a temporary folder or Downloads, named like part of macOS but living elsewhere, kept in a hidden folder, unsigned (outside your home folder, where your own builds live), or whose file was deleted after it started, and one level more serious if it also accepts network connections. You can show it in Finder, quit it (your own programs only; others get the `sudo kill` command) or trust it until it's updated. Every Scan also shows whether the system's own protection is on: the firewall, FileVault, Gatekeeper, System Integrity Protection and automatic security updates (on Linux: disk encryption, ufw/firewalld and unattended upgrades), plus sharing services like Remote Login that are worth knowing about. "Open Settings" takes you to the right page; Brynfort never changes these itself.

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
npx brynfort             # run it now
npx brynfort install     # start at login, and choose which coding agents to connect
```

Or from a clone:

```sh
git clone https://github.com/v-coder4u/brynfort.git && cd devmon
node bin/devmon.js         # run it now (opens the dashboard, signed in)
./install.sh               # start at login, then opens the dashboard
```

- **macOS:** the menu-bar icon is built during install and needs `swiftc` (`xcode-select --install`).
- **Linux:** install sets up a systemd user service. Notifications use `notify-send`. Crash explanations read the kernel log (`journalctl -k`), which may need your user in the `systemd-journal` or `adm` group. The menu-bar icon, the browser tabs panel and "purge cached memory" are macOS-only.

Something not working? `npx brynfort doctor` checks everything Brynfort depends on and prints the command that fixes each problem.

To remove it: `npx brynfort uninstall` (or `./uninstall.sh`). That removes the login items and Brynfort's hooks from every coding agent. Your settings stay in `~/.devmon`.

## Coding agents

```sh
npx brynfort hooks all        # every agent installed here
npx brynfort hooks            # just Claude Code
npx brynfort hooks codex      # just Codex
npx brynfort hooks gemini     # just Gemini CLI
npx brynfort hooks codex --remove
```

You can also connect and disconnect them from the dashboard.

| Agent | Settings file | Holds back heavy commands | Adds a note to your prompt | Status line |
|---|---|---|---|---|
| Claude Code | `~/.claude/settings.json` | `PreToolUse` (Bash) | `UserPromptSubmit` | yes |
| Codex | `~/.codex/hooks.json` | `PreToolUse` (Bash) | `UserPromptSubmit` | — |
| Gemini CLI | `~/.gemini/settings.json` | `BeforeTool` (`run_shell_command`) | `BeforeAgent` | — |

- Each file is backed up first, and everything else in it is kept, including a Claude status line you already have.
- **Codex** only runs new hooks after you trust them: open Codex and run `/hooks` once.
- The hooks never get in the way when Brynfort is off: if it isn't running, every command goes ahead.
- To run a held-back command anyway, tell the agent to run it anyway. It prefixes the command with `DEVMON_FORCE=1`.

### It learns what each command costs

The first time an agent runs a command, Brynfort goes by its name (a Next.js build needs about 3 GB, a test run about 1 GB). From then on it goes by what that command really used in that project. Brynfort follows everything the command starts and notes the most memory it used. The guard then decides by those numbers:

- `npm test` used 200 MB in this project, so it runs even when memory is tight.
- `npx next build` used 2.1 GB. With 1.8 GB available, it's held back, or Claude asks you first, even though memory looks fine.

The **What commands cost** card on the Learned page lists every command Brynfort has measured, and whether each fits right now, next to each server's usual size and the hours your servers run. You can also ask Brynfort (⌘K) *"Can I run npm run build now?"*. The numbers stay in `data/command-costs.json` on your computer.

<img src="docs/learned.png?v=0.7.1" alt="The Learned page: what commands cost (npx next build needs up to 2.1 GB and won't fit now; pnpm test 380 MB fits now), usual sizes of each server, and when your servers run" width="720">

![The Coding agents page: running sessions with their memory, the guard for coding agents with a download it asked about and a credentials read it refused, and what crashed](docs/claude-guard.png?v=0.4.1)

### Any other tool

For tools without hooks (Cursor, Aider, Makefiles, git hooks, your own scripts), put `brynfort guard` in front of the command:

```sh
brynfort guard -- npm run build             # runs it, or stops with the reason when memory is too low
brynfort guard 'make test && make e2e'      # one argument is run as a shell command line
brynfort guard --check -- ./gradlew build   # only check: exit 0 = fine, 2 = held back
brynfort guard --force -- npm run build     # skip the check

brynfort status                             # memory, running servers and agent sessions
brynfort status --json                      # the same, for scripts and status bars
```

`guard` uses the same rules as the agent hooks, passes on the command's exit code, and never blocks when Brynfort isn't running. In a Makefile: `build: ; brynfort guard -- ./gradlew build`. If you only use npx, write `npx brynfort guard …`.

## When memory counts as low

Brynfort uses the share of memory that is free or can be freed quickly (cached files included), the same measure macOS uses for memory pressure.

| | Free memory | or runs out in | What happens |
|---|---|---|---|
| Fine | over 25% | | Nothing. The trend is shown but never alarms. |
| Tight | under 25% | under 20 min | The gauge turns amber and "Do this now" appears. |
| Critical | under 12% | under 5 min | The gauge turns red. |

You get a notification (at most one every 5 minutes), and coding agents are held back from heavy commands, once free memory is under 12% or runs out in under 10 minutes. A command is also held back when it needs more memory than is available (a 2.5 GB build with 2 GB free) and free memory is under 30%.

A trend only counts once free memory is already getting low, so a short spike while plenty is free doesn't raise an alarm. Every number here can be changed in Settings.

## Questions

**Does Brynfort itself use much memory?**
40–60 MB for the server (the number Activity Monitor shows), with a dashboard open, measured after hours of running. It takes a reading every 5 seconds and uses around 2% of one CPU core. The macOS menu-bar icon adds about 12 MB.

**Does it send anything anywhere?**
No. It only listens on `127.0.0.1`. Its one internet request is a once-a-day check for a newer release on GitHub, which sends nothing about you or your machine. Turn it off in Settings.

**Will it stop something I care about?**
Only when you click Stop, or confirm a bulk action. The one exception is the optional auto-cleanup, which stops leftover Playwright browsers and test workers whose parent has already exited, and never touches your dev servers or agent sessions.

**Can a website trigger actions through it?**
No. Every action needs an `X-DevMon` header that other sites can't send, and requests addressed to any host other than `localhost` / `127.0.0.1` are refused, which also blocks DNS rebinding.

**Windows?**
Not yet.

**What happened to DevMon?**
It is the same tool, renamed Brynfort in 0.9.0. The old `devmon-mac` package points here, the `devmon` command still works, and your settings in `~/.devmon` carry over.

## Configuration

Everything is editable in the dashboard under **Settings**: servers (with their environment variables), profiles, thresholds, guarded commands, app groups, caches, the port and the Postgres login. Invalid values are rejected with a message.

Settings live in `~/.devmon/config.json` (move them with `DEVMON_HOME`). You can edit the file directly and restart Brynfort; see [`config.example.json`](config.example.json).

<details>
<summary>All settings</summary>

| Key | Meaning |
|---|---|
| `services[]` | Servers Brynfort can start: `id`, `name`, `cwd` (absolute or `~/…`), `port`, `capMb`, `kind` (`node` / `java` / `other`), `cmd` (`{cap}` is replaced by `capMb`), optional `env` |
| `profiles[]` | Named sets of service ids |
| `guardClaude` | Hold back heavy commands from coding agents when memory is low (default `true`) |
| `notify` | Desktop notifications (default `true`) |
| `port` | Dashboard and API port (default `7777`). Changing it in Settings restarts Brynfort on the new port and updates the agent hooks; the menu-bar icon follows on its own |
| `checkUpdates` | Daily check for a newer release on GitHub (default `true`) |
| `autoCleanup` | When memory is critical, stop leftover Playwright browsers and test workers (default `false`) |
| `autoRestart` | Restart a server that is well over its limit and still growing (default `false`) |
| `postgres` | Optional `user`, `db`, `password`, `port`, `psql` for the Postgres panel. `psql` is found automatically. `false` hides the panel |
| `thresholds` | `warnFreePct` 25, `criticalFreePct` 12, `warnMinutes` 20, `criticalMinutes` 5, `alertMinutes` 10 (see [When memory counts as low](#when-memory-counts-as-low)) |
| `guardCommands[]` | Extra commands to hold back, e.g. `{ "pattern": "\\bmake release\\b", "label": "a release build", "gb": 2 }`. `pattern` is a regular expression |
| `appGroups[]` | Your own "By app" groups, checked before the built-in ones: `{ "pattern": "acme-agent\|acme-sync", "name": "Acme tools" }` (regular expression, case-insensitive) |
| `extraCaches[]` | Your own caches to offer for clearing: `{ "path": "~/.cache/acme", "label": "Acme cache" }`. A `~/…` path is one shared folder; a plain path like `.acme-cache` is looked for in every project. Paths that could be a home or system folder are refused |
| `root` | Optional folder to scan for project caches. Without it, Brynfort scans the folders of your dev servers |

Environment variables: `PORT` (overrides `port`), `DEVMON_HOME`, `DEVMON_ROOT`, `CLAUDE_SETTINGS` (another Claude settings file, for testing).

</details>

## Good to know

- **Only you can use Brynfort.** It listens on your own computer only, and every request must also prove it comes from your account:
  - **The dashboard:** install opens it for you, and `devmon` (or `npx brynfort`) and the menu bar's "Open Brynfort" sign your browser in. It stays in for a year. Typing `localhost:7777` into a browser that isn't signed in shows a lock screen: run `devmon` instead, or paste the key from `~/.devmon/token`.
  - **Agent hooks, CLI and menu bar:** they sign every request, and they ignore an answer that doesn't prove it came from Brynfort. So a program that grabs Brynfort's port while it's off can't fake answers to your agents.
  - **From `curl`:** add `-H "X-DevMon-Token: $(cat ~/.devmon/token)"`.
  - **If the key leaks:** delete `~/.devmon/token` and restart Brynfort to get a new one.
  - **After updating from 0.6 or earlier:** run `brynfort install` again, so the menu-bar icon is rebuilt with the key.

- "Purge cached memory" runs `sudo -n purge`, which only works if you've allowed that without a password. Brynfort never asks for your password.
- The disk map measures your home folder with `du`, several folders at once, when you first open it (usually well under a minute; a whole disk can take several minutes). It keeps the last result, also across restarts, and shows it at once while a fresh one runs. On macOS, folders the system protects (Desktop, Documents, Downloads, iCloud Drive, and every app's own data) each need permission, and for app data macOS asks once per app. Rather than set off those prompts, Brynfort leaves them out until you give its Node **Full Disk Access** once: the map shows the steps (System Settings → Privacy & Security → Full Disk Access, add `/usr/local/bin/node` or wherever your Node is, restart Brynfort), and `brynfort doctor` says whether it's granted. "Move to Trash" moves the item into your Trash, where you can drag it back out (Finder's "Put Back" isn't available for it). "Delete" and "Empty Trash" can't be undone, and both ask first. Installed packages are only offered for deletion inside a project (next to its `package.json`, `Podfile` or Python venv), never inside apps, editors or Node version managers.
- The browser tabs panel (macOS) uses AppleScript. macOS asks for Automation permission the first time, once per browser.

## Development

No dependencies and no build step. Edit `server.js` and restart it, or edit `index.html` and reload the page.

- `npm test` runs the tests with Node's built-in runner. They use throwaway folders, so they never touch your Brynfort settings or your agents' settings files.
- `npm run check` checks the syntax of every script.
- `node docs/demo/demo-server.js` serves the dashboard with made-up data on port 7790, for UI work and screenshots. Nothing on your machine is read or changed.
- `PORT=7788 DEVMON_HOME=/tmp/devmon-test node server.js` runs a second, separate copy. Add `DEVMON_SIMULATE_FREE=8` to fake low memory and make the hooks fire.

Issues and pull requests are welcome. [CLAUDE.md](CLAUDE.md) describes how the code fits together.

## License

[MIT](LICENSE)
