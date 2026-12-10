# Security, step 3: suspicious running programs

## Why
Step 1 checks what is set to start by itself. Step 3 checks what is running right now, so the person can spot a program that shouldn't be there and stop it.

## Decided with the user
- The checks: running from a temporary folder or Downloads; named like a system process but not part of the OS; its program file was deleted after it started (Linux); in an unusual hidden folder; not signed by a known developer (Homebrew is fine); accepting network connections bumps a finding one level.
- Actions: Show in Finder/Files, Quit (confirm first; only your own programs; others get the command), Trust (until the program changes). No delete or quarantine.
- On demand only, nothing sent anywhere, no antivirus signatures, nothing inside app bundles.

## My calls (developer machines must not drown in alarms)
- **Your own builds:** a program inside the home folder that is outside hidden folders (project builds, `node_modules/.bin` tools, `target/debug/app`), or in a usual tool folder (`~/.cargo/bin`, `~/.local/bin`, `~/.nvm`…), is not flagged for being unsigned. Nearly everything a developer compiles is ad-hoc signed or unsigned.
- **Where signatures are checked:** only for programs outside the home folder and outside the OS: `/Applications`, `/Library`, `/usr/local` (not Homebrew's own folders), `/opt` (not `/opt/homebrew`), and other non-system paths. On macOS, OS paths are skipped entirely: `/System`, `/usr/bin`, `/usr/sbin`, `/usr/libexec`, `/bin`, `/sbin`, `/Library/Apple`, `/System/Volumes/Preboot/Cryptexes`. On Linux, everything under `/usr`, `/bin`, `/sbin`, `/lib*` and `/snap` is treated as the OS's own, and there are no signature checks.
- **Deleted program files** are **medium**, not high. Rebuilding or upgrading a running program does this all the time; the reason says so.
- **Temporary folders** are `/tmp` and `/var/tmp`. Go's `go run` builds (`$TMPDIR/go-build…`) and the per-user `$TMPDIR` (`/var/folders/…`) are not flagged by location, because installers and developer tools run from there routinely.
- **System names** checked: `kernel_task, launchd, WindowServer, loginwindow, mds, mds_stores, mdworker, syslogd, coreaudiod, trustd, securityd, distnoted, cfprefsd, softwareupdated, bluetoothd, sharingd, Finder, Dock, SystemUIServer, ControlCenter` (macOS) and `systemd, sshd, cron, crond, dbus-daemon, kworker, kthreadd, init, Xorg, gnome-shell, polkitd` (Linux). One is flagged only when its program is not in an OS path.
- **Trust** reuses `config.securityTrust`. The id is `sha1(path + size + modified time)`, which is cheap and changes when the program is rebuilt or updated. Hashing a 200 MB app binary would not be.
- **One card:** it becomes "Security", with two parts ("What starts by itself", "Running programs"), and one Scan button runs both.

## Reading
- macOS: `ps -axo pid=,uid=,comm=` gives the full program path without arguments, so paths with spaces stay whole.
- Linux: `/proc/<pid>/exe` gives the path, and whether it was deleted.
- `codesign` runs once per unique program, a few at a time.
- Listening ports come from the existing `ports()` reading.
- Processes without a program path (kernel threads) are skipped.

## Quit
SIGTERM, only for the person's own processes. Before sending it, DevMon checks that the pid still runs the same program, because pids get reused. For processes owned by others, the card shows `sudo kill <pid>`.
