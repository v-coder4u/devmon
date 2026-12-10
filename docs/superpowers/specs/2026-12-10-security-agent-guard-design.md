# Security, step 2: watch what coding agents run

## Why
An agent (Claude Code, Codex, Gemini CLI) reads web pages, issues and packages. A prompt hidden in any of them can tell it to run something harmful. DevMon already sees every shell command these agents are about to run (the memory guard's PreToolUse hook). Step 2 uses that same hook to stop risky actions until the person agrees.

## Decided with the user
- When an agent tries something risky, **ask the person each time** rather than block outright.

## What a platform allows (researched)
- Claude Code: PreToolUse can answer `permissionDecision: "ask"`, which shows its normal approval prompt with DevMon's reason. → **ask**.
- Codex: `ask` is parsed but not supported (the hook is marked failed and the call goes ahead). Only `deny` works. → **deny**, with a reason telling the agent to stop, explain what it wanted to do, and leave it to the person to run it themselves.
- Gemini CLI: official docs list only `allow` and `deny`. → **deny**, same wording.
- `devmon guard` (terminal): exit 2 with the reason; `--force` still runs it, because a person typed it.

## What counts as risky
Each rule has a plain reason, shown in the prompt and on the dashboard.

| Group | Examples |
|---|---|
| Runs downloaded code | `curl … \| sh`, `bash <(curl …)`, `curl -o x && chmod +x x`, `exec(b64decode(…))`, `osascript … do shell script curl` (reuses step 1's patterns) |
| Reads keys or credentials | `~/.ssh/id_*`, `~/.aws/credentials`, `~/.config/gh/hosts.yml`, `~/.netrc`, `~/.git-credentials`, `~/.docker/config.json`, `~/.kube/config`, `~/Library/Keychains`, `security find-generic-password`/`dump-keychain` |
| Sends files elsewhere | `curl`/`wget` uploading a file (`-d @f`, `-F f=@x`, `-T`, `--data-binary @`) to anything but localhost; `scp`/`rsync` to `host:`; `nc host port <` |
| Wipes a lot | `rm -rf` of `/`, `~`, `$HOME`, `/Users`, `/home`, or a top-level home folder; `diskutil erase*`; `mkfs`; `dd of=/dev/…` |
| Adds something that starts by itself | writing to `LaunchAgents`/`LaunchDaemons`, `launchctl load/bootstrap`, `crontab <file>`/`crontab -`, `systemctl --user enable`, `~/.config/autostart`, appending to `.zshrc`/`.bashrc`/`.profile` and the rest of step 1's shell files |
| Turns off protections | `spctl --master-disable`/`--global-disable`, `csrutil disable`, removing the quarantine flag (`xattr -d com.apple.quarantine`, `xattr -cr`), turning the firewall off (`socketfilterfw --setglobalstate off`, `ufw disable`), `setenforce 0` |
| Tampers with DevMon or the agent's own guard | POSTing to DevMon's API, editing DevMon's config, or the agent's hooks/settings file |

Besides shell commands, Claude Code's `Read`, `Edit` and `Write` (and Codex's `apply_patch`) are checked by path: reading a credential file, or writing a startup location or a hooks/settings file, asks too. That needs the hooks' matcher widened (Claude `Bash|Read|Edit|Write`, Codex `Bash|apply_patch`). Re-running install (or "Connect" on the dashboard) updates it; `doctor` reports an old matcher.

## Rules of the check
- It runs before the memory check and doesn't depend on memory.
- `DEVMON_FORCE=1` does **not** skip it. A tricked agent would add that itself. In Claude the person answers the prompt; elsewhere the person runs the command.
- When DevMon is off, the hooks still do nothing (unchanged).
- A setting `guardSecurity` (on by default) turns it off. It goes in `DEFAULT_CONFIG`, `settingsView`, `saveSettings` and the demo.
- Everything stays on the machine.

## On the page
The existing guard card lists what was held back. It gains security catches with their reason, the agent, and whether the person was asked (Claude) or it was refused (Codex/Gemini). It shows the command text only, never file contents.

## Non-goals
- Not a sandbox: an agent determined to get around a pattern check can. This catches the common, obvious moves of a tricked agent.
- No "allow once" button: the agent could press it itself through the API.
- No network monitoring and no reading of file contents.

## Left to the builder
The exact regexes, the wording of reasons, and test cases, including false-positive cases a developer hits daily (`curl localhost:3000 -d @body.json`, `rm -rf node_modules`, `cat ~/.ssh/config`, `ssh-keygen`, `brew install`, `npm i`).
