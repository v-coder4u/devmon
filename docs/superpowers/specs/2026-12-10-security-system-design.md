# Security, step 5: system protection

## Decided with the user
A "System protection" part at the top of the Security card, refreshed by every Scan. It checks, without admin rights:
- the firewall;
- FileVault;
- Gatekeeper;
- SIP;
- automatic security updates and XProtect/data updates;
- Remote Login, Screen Sharing and File Sharing, shown as "worth knowing", not as wrong.

Each check shows on, off or "couldn't check", with one line on why it matters. When something is off, "Open Settings" opens the right System Settings page. SIP gets Recovery instructions instead. DevMon never changes any of these. On Linux it checks disk encryption, the firewall (ufw or firewalld) and automatic updates where they can be read without root.

## How each is read (macOS)
| Check | Command | On when |
|---|---|---|
| Firewall | `socketfilterfw --getglobalstate` | "enabled" (State 1 or 2) |
| FileVault | `fdesetup status` | "FileVault is On" |
| Gatekeeper | `spctl --status` | "assessments enabled" |
| SIP | `csrutil status` | "status: enabled" |
| Updates | `defaults read /Library/Preferences/com.apple.SoftwareUpdate <key>` for `AutomaticCheckEnabled`, `AutomaticDownload`, `CriticalUpdateInstall`, `ConfigDataInstall` | a missing key counts as macOS's default (on); `0` is off |
| Sharing | `netstat -an -p tcp`, listening on port 22 (Remote Login), 5900 (Screen Sharing) or 445 (File Sharing) | — |

`lsof` can't see root's sockets without admin rights; `netstat` can.

## Linux
| Check | How | On when |
|---|---|---|
| Disk encryption | `lsblk -s -ln -o TYPE` of the device behind `/` (`findmnt -no SOURCE /`) | it includes `crypt` |
| Firewall | `/etc/ufw/ufw.conf` | `ENABLED=yes` |
| | `systemctl is-active firewalld` | `active` |
| | neither readable | couldn't check |
| Automatic updates | `/etc/apt/apt.conf.d/20auto-upgrades` | `Unattended-Upgrade "1"` |
| | `systemctl is-enabled dnf-automatic.timer` (or `dnf5-automatic.timer`) | enabled |
| | neither found | couldn't check |
| Remote Login | `ss -Htln` | listening on port 22 |

## My calls
- **Settings links come from a fixed table.** The page sends a check id, never a URL. Links are pane-level `x-apple.systempreferences:` URLs, and each check also shows its path in words, in case a macOS version lands on the wrong pane.
- **XProtect/data updates** (`ConfigDataInstall`) and **security responses** (`CriticalUpdateInstall`) are shown as one check, "Security updates", which is off if either is off. "Check for updates" and "download" are a second check, "Software updates".
- **The firewall's stealth mode** is not a check. It's a refinement, and its absence isn't a risk on its own.
- **Sharing rows are informational** ("on: anyone on your network who has your password can log in"), and never count towards the "to look at" total.
