# Disk map, made generic — design

**Why:** the first disk map mostly knew npm, Xcode and the usual home folders, scanned only the home folder, and treated Linux as an afterthought. The user asked for it to be "more generic" and chose all four directions below, plus the review's leftovers.

## Goals
1. **More tools, one table.** Every folder rule lives in `lib/disk-rules.js`: a path (relative to home, `*` matches one folder) or a folder name with a marker file, its kind, its action, and one plain sentence of what it is. New: Android emulators/SDK images, Xcode Archives and device support, iPhone backups, virtual machines (Parallels, UTM, VirtualBox, Vagrant), Steam games, sandboxed apps' caches (`~/Library/Containers/*/Data/Library/Caches`), conda, Go module cache, JetBrains, Unity, Flatpak and Snap caches. New kinds: **games** and **backups** ("Backups & VMs"); `xcode` becomes **devtools** ("Developer tools").
2. **Any folder or disk.** A picker in the map: Home (default), this Mac's whole disk (Linux: `/`), each external drive (`/Volumes/*`; Linux `/media/$USER/*`, `/run/media/$USER/*`, `/mnt/*`), or a folder path the user types. **Outside the home folder the map is view-only**: Show in Finder/Files, no remove buttons (system files, other users' files and drives' own Trash folders work differently).
3. **Linux first-class.** Linux names (Videos), XDG caches, Flatpak (`~/.var/app/*/cache`), Snap (`~/snap/*/*/.cache`), Steam's Linux paths; rules carry `os` so each platform sees only its own; unit tests cover both on any OS.
4. **Your own rules.** `config.diskRules: [{ path, as, label }]`, `as` ∈ `cache` (Delete), `files` (Move to Trash), `keep` (never any button). `path` is `~/…` or a bare folder name matched anywhere in home. Cache rules pass `cachePathProblem()`; all must be inside home. User rules win over built-in ones. Edited in Settings → "Disk map rules"; sent by `/api/config` and the demo.
5. **Leftovers.** The map stays in the folder you were in after a remove; descriptions match exact paths only (no `~/Documents/Trash` mix-up); `~/.ssh`, `~/.gnupg`, `~/Library/Keychains`, `~/.password-store`, `~/.kube`, `~/.aws` never get buttons; the README mentions macOS privacy prompts on first scan; the partial-scan test checks `du` really failed.

## Non-goals / anti-goals
- No deleting outside the home folder. No Docker image management (Docker Desktop does it). Games and VMs are never "Delete": Trash only, or no action where an app must uninstall them (Steam).
- Removal safety from the first version stays intact: `removeProblem()` re-checks everything on the server.

## Approaches
- **Rules table (chosen)** vs. more `if`s in `kindOf`: the table is what makes user rules and per-OS rules the same mechanism.
- **Typed path for a custom folder (chosen)** vs. a native folder picker: browsers can't return a real path; typing/pasting is the only zero-dependency option.

## Left to the builder
Exact rule list wording; scan cache size for non-home places (keep a few); how long scanning `/` may take (warn "can take several minutes").
