# Security, step 1: what keeps running on your Mac — design

**Why:** the user wants DevMon to spot files an attacker could use and take them out of action, built one kind of attack at a time. Step 1 covers persistence (how malware survives a reboot), because that is where most Mac malware shows itself and antivirus on a developer's Mac often stays quiet. Approach A was chosen: DevMon's own checks, no installs, nothing leaves the machine.

## Goals
- On demand (a Scan button, never in the 5 s sampler), list everything set to start by itself:
  - macOS: `~/Library/LaunchAgents`, `/Library/LaunchAgents`, `/Library/LaunchDaemons` (read with `plutil -convert json`), the user's crontab, and suspicious lines in shell startup files (`~/.zshrc`, `~/.zprofile`, `~/.zshenv`, `~/.bash_profile`, `~/.bashrc`, `~/.profile`).
  - Linux: `~/.config/systemd/user/*.service`, `~/.config/autostart/*.desktop`, `/etc/xdg/autostart/*.desktop`, crontab, the same shell files.
- Judge each item and give plain reasons. **High:** downloads and runs code (`curl|wget … | sh`), a reverse shell (`/dev/tcp/`, `nc -e`, `bash -i >&`), decodes and runs hidden code (`base64 -d … | sh`, `eval "$(…)"` of a download), runs from `/tmp` or Downloads, calls itself `com.apple.*` outside `/System`, `DYLD_INSERT_LIBRARIES`/`LD_PRELOAD`, an `alias sudo=`. **Medium:** program unsigned or ad-hoc signed, runs a script from a hidden folder. **Low:** the program it points to is missing; added in the last 7 days. Items signed by Apple or a named developer with no other reason are listed as fine.
- Each finding: **Show in Finder**, **Disable & quarantine**, **Trust this**. Quarantine never deletes:
  - a user launch item / systemd unit / autostart entry: unload it (`launchctl bootout gui/<uid>/<label>`; `systemctl --user disable --now`), move its file to `<state dir>/quarantine/<id>/` with a `record.json` (where from, what, when);
  - a shell-file line or crontab line: comment it out (`# disabled by DevMon: …`), keeping a copy of the original file in the quarantine record.
  - **Restore** puts it back exactly and reloads it.
- System-level items (`/Library/…`, `/etc/…`) need admin rights: no button, show the exact `sudo` commands instead.
- **Trust this** stores the item's path and a hash of its content in `config.securityTrust`; if the file changes, it is flagged again.

## Non-goals / anti-goals
- Not an antivirus: no signature database, no online lookups, no automatic removal, ever.
- No login items (needs an Automation prompt or root on recent macOS) — noted in the card.
- Never touch `/System`.

## Approaches
A (chosen): DevMon's own checks. B (scanners like ClamAV) and C (VirusTotal) were set aside: installs / data leaving the machine.

## Left to the builder
Exact wording; card placement (end of the page, folded like Browser tabs); test seams for `codesign`, `launchctl`, `crontab`.
