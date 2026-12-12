# DevMon threat model

## Trust boundary

DevMon runs as the logged-in user. Its core limit follows from that: **anything already running as the user can read, stop, edit or delete DevMon**, its rules, logs and quarantine. No user-space product can stop that. Root-owned components could stop it, but they need administrator consent and (on macOS) Apple approval.

So DevMon aims to:
1. **Prevent** what it can see before it happens: today, coding-agent actions; later, file opens on Linux with fanotify, and exec on macOS only with an approved Endpoint Security extension.
2. **Detect** quickly and **explain** with evidence.
3. **Make tampering visible** (tamper-evident), never claim tamper-proof.
4. **Never** claim protection against unknown malware, firmware or kernel compromise, or anything outside its view.

Attackers considered:
- **A1**: a malicious download or link the user opens. This is the friend's case and the most common on Macs.
- **A2**: a tricked coding agent.
- **A3**: a malicious website in the browser.
- **A4**: another local account.
- **A5**: code already running as the user.
- **A6**: root or kernel. Out of scope for prevention.

Privilege levels:
- **U**: the user, as DevMon runs today.
- **U+FDA**: the user with Full Disk Access.
- **R**: root, through an optional helper.
- **ES**: an Apple-entitled system extension.

## A. Malware (trojans, stealers, backdoors, RATs, droppers, miners, scripts, installers, PUAs)

| Aspect | Design |
|---|---|
| Detection | On-demand and new-file scans: content type, SHA-256 against a bundled list, YARA-subset rules, signature and notarization (`codesign`, offline `stapler validate`), quarantine xattr, embedded scripts in `.app`/`.pkg`, archive contents. Running programs: the existing programs scan plus parent chain and command line. Miners: sustained CPU by an unsigned program, from the existing sampler. |
| Privileges | U (FDA for protected folders) |
| Prevention | Agent guard for agents. For people: a warning *before* opening, on the Downloads new-file scan. True exec blocking needs ES (macOS) or fanotify (Linux, R). |
| Response | Incident; quarantine file (move, hash, 700 folder); quit program (existing, re-checks pids) |
| Limitations | Static rules miss new or packed samples. Signatures prove who signed, not that it's safe. Stealers that run once and exit within 5 s are only seen through their leftovers. |
| Tests | EICAR string built from pieces at test time; synthetic Mach-O/ELF headers; scripts with `curl | sh` and `osascript` password prompts; a benign corpus (system binaries' headers, real npm package files) for false positives |

## B. Ransomware

| Aspect | Design |
|---|---|
| Detection | `fs.watch` (FSEvents/inotify) on Documents, Desktop, Pictures and user-chosen folders. Scores writes and renames per minute, new-extension rate, Shannon entropy of a 4 KB sample before and after (only for formats where it means something: not zip/jpg/mp4), ransom-note filenames, `tmutil delete` / `vssadmin`-like commands in the process list. |
| Privileges | U (FDA for protected folders on macOS) |
| Prevention | None without ES/fanotify. The optional response is to stop the attributed process. |
| Response | Critical incident and notification. If the user has turned on "stop it", SIGSTOP (pausing, reversible) the top writer, never a system or other-user process. |
| Limitations | `fs.watch` gives **no pid**. Attribution is by `lsof` on the changed files right after the burst; it's best effort, and with ES (`eslogger`, R) exact. Entropy misleads on compressed formats. Only watched folders are covered. |
| Tests | Synthetic: a test writer rewrites 200 random files in a temp dir with random bytes and renames them `.locked`; benign: `git checkout` of a big repo, `npm install`, photo export. The test never touches real user files. |

## C. Credential attacks

| Aspect | Design |
|---|---|
| Detection | Existing: secrets scan and key permissions; agent guard (agents reading keys). New: processes with `~/.ssh`, Keychain DB, browser `Login Data`/`Cookies` open (`lsof`, periodic), by a program that isn't the owner app; changes to `~/.ssh/authorized_keys`, `/etc/pam.d`, `sshd_config` (integrity baseline). |
| Privileges | U for own files; R for `/etc` |
| Prevention | Agents only (existing) |
| Response | Incident with process, file and time; advise key rotation (bad-link checklist) |
| Limitations | A stealer reading a file in under a second between polls is invisible without ES/fanotify. Keychain access through the API isn't file access. |
| Tests | A fake key in a temp home opened by a test process; authorized_keys change detection |

## D. Persistence

| Aspect | Design |
|---|---|
| Detection | Existing (§3.1 of the audit). Add: login items via `sfltool dumpbtm` (R) or the BTM notification fallback, `/etc/systemd/system` + timers, `/etc/cron.*`, `at`, fish, `/etc/profile.d`. New: a **baseline diff**, so new items since the last scan are surfaced first. |
| Privileges | U; R for some reads |
| Prevention | Agent guard `persist` group (existing) |
| Response | Existing quarantine (user items) or sudo commands (system items) |
| Limitations | Root-level persistence can be hidden from a user-level reader |
| Tests | Extend `security-scan.test.js` with timers, cron.d and baseline diff |

## E. System compromise

| Aspect | Design |
|---|---|
| Detection | Existing system checks. New: SUID/SGID inventory diff on Linux (`find -perm -4000` over system dirs); sudoers readability and `NOPASSWD`; unexpected root listeners (`netstat`); kernel extensions (`kmutil showloaded`) and modules (`/proc/modules`, compared with the distro's package files); hidden-pid cross-check (`/proc` vs `ps`) on Linux; changed system binaries (hashes of a small fixed list). |
| Privileges | Mostly U (read-only). sudoers content needs R. |
| Prevention | None; DevMon never changes system settings |
| Response | Incident and the exact command to inspect or fix |
| Limitations | **A kernel-level rootkit can lie to every check here.** Reported as "indicators", never "no rootkit". |
| Tests | Parsers with real-format output; inventory diff with fixtures |

## F. Network

| Aspect | Design |
|---|---|
| Detection | Process-to-connection table (`lsof -i -n -P`, `ss -tnp`), new listeners, connections by unsigned programs or ones from temp folders, DNS/proxy/firewall change history, optional IoC lists (IPs and domains) only in online mode. |
| Privileges | U (own processes); R for all |
| Prevention | None (no interception, no VPN: out of scope) |
| Response | Incident; quit program |
| Limitations | No packet or DNS-query visibility; short connections between polls are missed; CDNs make IP IoCs noisy |
| Tests | Parser fixtures; correlation tests with stubbed `lsof` |

## G. Application attacks

| Aspect | Design |
|---|---|
| Detection | DMG: signature on the image and, opt-in, a read-only `hdiutil attach -nobrowse -noautoopen -readonly` mount to scan the app inside. PKG: `pkgutil --expand` to a 700 temp dir (extracts, runs nothing) and scan `preinstall`/`postinstall`. Apps: signature, notarization ticket, team id against the expected publisher for well-known names (fake "Zoom.app" not signed by Zoom's team), scripts in `Contents/Resources`. Browser extensions: existing. |
| Privileges | U |
| Prevention | Warning before opening (new-file scan in Downloads) |
| Response | Quarantine or Trash |
| Limitations | Mounting an untrusted disk image exposes the kernel's filesystem parser: off by default. The publisher list is small and curated. |
| Tests | A fixture `.pkg` built with `pkgbuild` in CI (macOS); a fake app bundle with a mismatched team id |

## H. Attacks on DevMon itself

| Aspect | Design |
|---|---|
| Detection | A manifest of SHA-256s for DevMon's own files, rules and DB, checked at start and hourly. An append-only incident log with a **hash chain** (each entry includes the previous hash), whose head is also kept in the menu-bar app's memory and in macOS Keychain / Linux keyring when available. An unexpected stop is detected at the next start (no clean-shutdown marker). |
| Privileges | U |
| Prevention | Agent guard `tamper` group (existing); state dir 700 (F-1); API token (F-4) |
| Response | Critical incident, "DevMon's files changed" notice, reinstall instructions |
| Limitations | Same-user malware can stop DevMon and rewrite everything, including the chain. That will be detected only if a copy of the chain head survives elsewhere. No hidden persistence and no un-uninstallable mode: by design and by the request. |
| Tests | Modify a rule file, then integrity incident; truncate the log, then chain break detected; kill without marker, then "stopped unexpectedly" |

## What DevMon will never claim

- To detect all or unknown malware.
- Protection from firmware, boot, kernel or hypervisor compromise.
- Real-time blocking where the OS hasn't granted it.
- That a clean scan means a clean machine.
