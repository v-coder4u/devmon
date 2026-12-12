# DevMon security audit (Phase Zero)

Audited code: branch `fix/security-audit` (main at 0.5.0 plus the fixes in PR #32), December 2026.
Every statement below was checked against the source. File and line references are to that branch.

## 1. What DevMon is today

| Item | Finding |
|---|---|
| Language | JavaScript on Node ≥ 20, Swift for the menu-bar app, POSIX shell for hooks and installers |
| Dependencies | **None.** No `dependencies` in `package.json`, no lockfile, no build step. This is a stated design rule (CLAUDE.md). |
| Entry points | `server.js` (HTTP server on 127.0.0.1:7777, sampler every 5 s), `bin/devmon.js` (CLI: `start`, `run`, `install`, `uninstall`, `hooks`, `status`, `guard`, `doctor`), `index.html` (dashboard), `menubar/DevMonBar.swift`, `claude/*.sh` (agent hooks) |
| Size | `server.js` 2,741 lines, `index.html` 1,921, `lib/` 1,746 (6 security modules: 862) |
| Tests | 372 tests in 34 files (`node --test`), all passing. CI: macOS (Node 20/22/24) and Linux (Node 20/24). |
| Privileges | Runs entirely as the logged-in user. Installs as a **user** LaunchAgent / systemd user unit. No root component, no setuid, no system extension. Admin-only fixes are shown as `sudo` commands for the user to run; DevMon never runs them. |
| Platforms | macOS and Linux. Platform code is split into pure parsers (`lib/linux.js`, `lib/security/*.js`) and readers in `server.js` behind test hooks. |

## 2. Outbound network requests

Verified by searching for `http(s).get/request`, `fetch(`, `net`, `dns`, `tls`:

| Where | Destination | Purpose |
|---|---|---|
| `server.js:2620` `checkForUpdate()` | `api.github.com/repos/<repo>/releases/latest` | Once a day; shows an "update available" pill. Downloads no code. Off with `checkUpdates: false`. |
| `bin/devmon.js:62`, `lib/doctor.js:13` | `127.0.0.1:<port>` | The CLI talking to the local server. |

There is no telemetry and nothing else leaves the machine. Code reaches users through npm (`npx devmon-mac`), whose integrity is the registry's; **releases are not signed by DevMon** and there is no provenance attestation.

Commands that may contact the network on their own: `codesign --verify` and `spctl` can do an online revocation/notarization check. `lib/security/afterlink.js` deliberately avoids `spctl` for that reason (offline `codesign` and `pkgutil` only).

## 3. Existing security features (verified)

### 3.1 Step 1, what starts by itself: `lib/security/persistence.js`, `server.js:1072-1260`
- Reads `~/Library/LaunchAgents`, `/Library/LaunchAgents`, `/Library/LaunchDaemons` (macOS), `~/.config/systemd/user`, `~/.config/autostart`, `/etc/xdg/autostart` (Linux), the user crontab, and 7 shell startup files.
- Judges each with patterns (download piped to a shell, fetch then chmod +x, base64 decode and run, hidden folders, temp folders, missing program, unsigned program) and `codesign`.
- **Quarantine**: user-folder files move to `<state>/quarantine/<qid>/` with `record.json`; shell and crontab lines are commented out. LaunchAgents are booted out and systemd units disabled first. Restore refuses to overwrite.
- Trust: `config.securityTrust` by content hash (re-flags when the file changes).
- Tests: `test/security.test.js`, `test/security-scan.test.js`.

### 3.2 Step 2, coding-agent guard: `lib/security/agent.js`
- A **real-time, pre-execution** check: Claude Code, Codex and Gemini hooks send every shell command and file path to `/api/claude/pretool` before it runs. Groups: download-run, secrets, upload, wipe, persist, protections, tamper. 16 bypasses were closed in PR #32.
- This is the only place DevMon can block something before it happens, and only for coding agents.
- Tests: `test/agent-guard.test.js`, `test/guard.test.js`.

### 3.3 Step 3, running programs: `lib/security/programs.js`, `server.js:1296-1345`
- Groups processes by executable. Flags: running from temp folders, odd hidden folders, deleted executables (Linux), unsigned or rejected signatures outside the OS and home, listening on the network.
- Quit re-checks every pid before sending SIGTERM and never touches other users' processes or DevMon's own tree.
- Tests: `test/programs.test.js`, `test/programs-scan.test.js`.

### 3.4 Step 4, exposed secrets: `lib/security/secrets.js`, `server.js:1354-1530`
- Scans the user's own git projects for committed keys (masked; a whole key never leaves the module), key-file permissions and shell history.
- Fixes: chmod 600/700 (refuses if the file changed) and a `.gitignore` line opened with `O_NOFOLLOW`.
- Tests: `test/secrets.test.js`, `test/secrets-scan.test.js`.

### 3.5 Step 5, system protection: `lib/security/system.js`
- macOS: firewall, FileVault, Gatekeeper, SIP, automatic security updates (which include XProtect data).
- Linux: firewall (ufw/firewalld), automatic updates, and others.
- States are on/off/unknown/info; anything unrecognised is `unknown`, never `on`. DevMon only opens the matching Settings pane and never changes settings.
- Tests: `test/system.test.js`.

### 3.6 Step 6, after a bad link: `lib/security/afterlink.js`
- Browser extensions (broad host permissions, sideloaded, policy-installed) and site notification permissions.
- Recent downloads: scripts, unsigned or rejected apps, DMGs and PKGs, checked offline.
- Shell history: `curl | sh` from unknown hosts.
- Proxy, DNS, `/etc/hosts`, MDM enrolment, managed preferences and configuration profiles.
- Downloads can be moved to the Trash (`trashLinkItem` re-checks mtime, size and inode).
- Tests: `test/afterlink.test.js`, `test/afterlink-server.test.js`.

### 3.7 Platform hardening (PR #32)
- Host-header guard (DNS rebinding).
- POSTs must carry `X-DevMon: 1`.
- Cross-site requests are refused (`Sec-Fetch-Site`), and the page can't be framed (`frame-ancestors 'none'`, `X-Frame-Options: DENY`).
- `config.json` is written mode 600 with an atomic rename.
- Deletes are checked against the realpath.
- `/api/kill` only accepts real pids.
- git runs with `core.fsmonitor=false`.
- Copied commands are shell-quoted.

## 4. Capability matrix

| Feature | Existing | Missing | Needs improvement | Tests |
|---|---|---|---|---|
| Antivirus (file scanning) | Download check in afterlink: file kind by **extension** plus signature | A scanning engine: content-based file typing, hashing, folder/full/scheduled scans | Typing by extension is spoofable | afterlink tests only |
| Malware signatures (hashes) | None | SHA-256 database, publisher allow/deny lists | n/a | none |
| YARA | None | An engine, rules, versioning, validation | n/a | none |
| Real-time monitoring | Agent guard (agents only, pre-execution); 5 s process sampler (memory, not security) | File events, exec events, scan of new files | The sampler sees processes only if they live ≥ 5 s | guard tests |
| Process protection | Programs scan: unsigned, temp, hidden, deleted exe, listening | Parent/child chains, exec history, command-line rules, short-lived processes | Scan is on demand only | programs tests |
| Ransomware detection | None | File-change rate, renames, entropy, attribution | n/a | none |
| Persistence detection | LaunchAgents/Daemons, user systemd units, autostart, user crontab, shell rc files, browser extensions | macOS login items (Background Task Management), `/etc/systemd/system`, systemd **timers**, `/etc/cron.*`, `at`, fish config, `/etc/profile.d`, sudoers | System LaunchDaemons are read but can't be quarantined (correct: needs root) | security tests |
| Network monitoring | Listening ports per program; proxy, DNS, hosts, firewall state | Outbound connections per process, IoC lists, change history | One-off snapshots, no change detection | programs, afterlink, system tests |
| Rootkit indicators | Deleted-executable flag (Linux) | Kernel extension / module inventory, hidden-process cross-check (ps against /proc), SUID inventory | n/a | partial |
| Quarantine | Persistence items (move + record, comment out lines); Trash for downloads | Arbitrary files; integrity hash; expiry; audit history | **Folder is created with mode 755** (see F-1); `record.json` is trusted on restore (F-2); no SHA-256 check | security-scan tests |
| Tamper protection | Agent guard blocks agents editing DevMon config and hooks; config mode 600 | Integrity of DevMon's files, rules, logs; a tamper-evident audit log | A same-user process can do anything DevMon can (see threat model) | agent-guard tests |
| Threat intelligence | None (by design: one outbound request) | Opt-in signed updates, rollback protection | n/a | none |
| Incidents | `BLOCKED` list (agent guard, **in memory**, lost on restart); `data/events.jsonl` (crashes, not security) | Structured, persisted, tamper-evident incidents with review states | n/a | none |

## 5. Findings

Severity is the effect on a user if exploited, assuming an attacker who is **not** already running code as the user. Anything running as the user can already do what DevMon can.

| ID | Severity | Finding | Where | Fix (phase) |
|---|---|---|---|---|
| F-1 | Medium (fixed in Phase 1) | The state folder (`~/.devmon`, checked on this Mac: `drwxr-xr-x`) and `quarantine/` are created with the default umask (755). Other local accounts can read history, logs, quarantined files and their records. `config.json` itself is 600. | `server.js:24`, `server.js:1173` | Create both with mode 700 and chmod existing installs once (Phase 1) |
| F-2 | Low (fixed in Phase 1) | Restore trusts `record.json` for the destination (`rec.from`) and the file name (`rec.name`). Writing the record needs the user's own rights, so this isn't an escalation, but it becomes a path-traversal sink once quarantine handles arbitrary files. | `server.js:1222-1245` | Validate `name` as a basename, require `from` inside home, add a hash check (Phase 1) |
| F-3 | Low (fixed in Phase 1) | Quarantined content has no integrity check; a swapped file would be restored silently. | quarantine | SHA-256 stored at quarantine time and verified before restore (Phase 1) |
| F-4 | Medium (fixed: local token) | No local authentication: any other account on the Mac can call the API (it binds to loopback, which every local user can reach). Carried over from the #32 audit. | `server.js` HTTP | Token file mode 600 shared by the page, hooks, CLI and menu bar (Phase 4) |
| F-5 | Low (fixed: signed answers) | The hook scripts trust whatever answers on the port when DevMon is down. | `claude/common.sh` | Same token, verified in the response (Phase 4) |
| F-6 | Info | Releases are unsigned; no provenance. | npm publish | `npm publish --provenance` from CI (Phase 7) |
| F-7 | Info (fixed in Phase 1) | The agent guard's `BLOCKED` list is lost on restart, so there's no investigation history. | `server.js:2287` | Write it to the incident log (Phase 1) |
| F-8 | Low | Persistence coverage gaps (login items, system units and timers, `/etc/cron.*`). | §4 | Phase 3 |

## 6. Duplicate or reusable components

| Need | Reuse |
|---|---|
| Signature checks | `SEC.parseCodesign` (persistence.js) and `signatureOf` (afterlink.js) do similar work. The scanner should share one `signature` provider. |
| File kind | `kindOf` in afterlink.js (by extension) should be replaced by the scanner's content-based typer. |
| Quarantine | `newQuarantine` / `moveFile` / `restoreItem`: extend rather than build a second one. |
| Trust | `config.securityTrust` (content-hash ids) becomes the exclusion store, with an audit trail. |
| Process list, ports | `_progHooks.list`, `ports()`, and `listenersOf` / `listenersOfSs` feed the network module. |
| Test seams | The `_secHooks` / `_progHooks` / `_sysHooks` / `_linkHooks` pattern is how every new OS reader must be built. |
| Real-time prevention for agents | The agent guard already is one; ransomware and exec rules should be able to tell it about recent incidents. |

## 7. Privilege requirements found

| Capability | Needs |
|---|---|
| Everything DevMon does today | The user only |
| Reading other users' processes (Linux) | root |
| Quarantining `/Library/LaunchDaemons`, `/etc/systemd/system` | root (shown as sudo commands) |
| Reading Desktop, Documents, Downloads under launchd (macOS) | Full Disk Access for node (already handled by the disk map) |
| macOS exec/file events | Endpoint Security: either an Apple-approved entitlement in a signed system extension, or the built-in `/usr/bin/eslogger` (present on this Mac, macOS 26.5), which needs **root and Full Disk Access** and can observe but not block |
| Linux real-time file events with blocking | `fanotify` with `CAP_SYS_ADMIN` and native code (no Node binding exists) |
