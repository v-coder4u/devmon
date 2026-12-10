# Disk map: see where disk space goes, and free it

## Why

Dev machines with 8–16 GB of RAM often have small disks too (the maintainer's: 13 GB free of 228 GB). macOS swaps to disk, so a nearly full disk makes memory problems worse. DevMon already clears known caches; users also want to see everything else that takes space and remove it from the same place.

## What

Clicking the **Disk** card opens a floating panel with a treemap of the disk:

- One rectangle per folder or kind of storage, sized by space used and coloured by kind (developer caches, `node_modules`, Xcode, Docker, apps, your files, system).
- Clicking a block goes into it, and a breadcrumb leads back up.
- A side panel describes the selected block (path, size, what it is, what deleting it costs) and offers the actions it allows.
- The first scan of the home folder takes about 20 s and shows progress. The result is reused until **Rescan**.

### Deleting, by kind

| Kind | Action | Effect |
|---|---|---|
| Safe: known caches, `node_modules` of projects whose server isn't running, Xcode DerivedData, unavailable simulators | **Delete** | Removed right away; the existing cache safety rules apply |
| Your own files and folders anywhere in your home folder | **Move to Trash** | Can be undone from the Trash |
| The Trash | **Empty Trash** (confirmed) | Space comes back |
| macOS, system data, apps outside home | none | Shown so the total adds up |

Every action needs a confirmation that names the path and size. Paths go through `cachePathProblem`-style checks: inside home, no `..`, never the home folder or a top-level folder (Documents, Desktop, …) as a whole.

## Goals and non-goals

- **Goals:** see the big things fast; one-click removal of safe things; nothing irreversible without a clear confirmation; no new dependencies.
- **Non-goals:** a full Finder replacement, duplicate-file finding, scanning other volumes.
- **Anti-goals:** deleting anything outside home, or anything at all without confirmation.

## Approaches

- **Treemap in the page (chosen):** dense and at a glance, zero dependencies, and it reuses DevMon's existing delete safety checks.
- **Sunburst:** hard to read for deep trees.
- **Sorted bar list:** loses the at-a-glance picture the user asked for.

## Left to the builder

- Scan depth and the size cut-off for small items.
- Colours: theme variables, status colours never used for kinds.
- Docker: shown if found, with no deletion beyond what the existing panels offer.
- Linux: the same, with Trash in `~/.local/share/Trash`.
