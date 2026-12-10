# Disk map, made generic — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** a rules-table disk map that knows many more tools, maps any folder or drive (view-only outside home), treats Linux as first-class, and takes the user's own rules.
**Architecture:** `lib/disk-rules.js` (data) → `lib/disk-map.js` (`ruleFor`, `kindOf`, `actionFor`, `whatOf`, `removeProblem`) → `server.js` (places, per-root scans, `config.diskRules`) → `index.html` (picker, settings section).
**Tech Stack:** Node ≥20, no dependencies, `node:test`.
**Spec:** docs/superpowers/specs/2026-12-10-disk-map-generic-design.md

## Global Constraints
- No dependencies; every POST needs `X-DevMon: 1`; tests never touch the real home, Trash or `~/.claude/settings.json`.
- Nothing outside the home folder gets a remove action.
- New config key `diskRules` goes in `DEFAULT_CONFIG`, `settingsView`, `saveSettings` and the demo's `/api/config`.

## Review Focus
1. A user rule that makes a home or system folder deletable (`~/Documents` as cache): refused by validation. (Task 2 test `diskRules are validated`.)
2. A protected folder under a cache rule (`~/.ssh` inside a user `keep`/cache overlap): `keep` and protected rules always win. (Task 1 test `protected folders never get buttons`.)
3. A custom folder path that is relative, missing, a file, or has `..`: refused with a message. (Task 2 test `places and custom folders`.)
4. Linux rules on macOS and vice versa never apply. (Task 1 test `rules apply per platform`.)
5. Remove requested for a path seen only in a non-home scan: refused. (Task 2 test `nothing outside home can be removed`.)

---
### Task 1: Rules table
**Files:** Create `lib/disk-rules.js`; modify `lib/disk-map.js`; test `test/disk-map.test.js`.
**Produces:** `RULES` (array of `{ at|name, marker?, os?, kind, action: 'delete'|'trash'|'none', self?: action for the folder itself, what }`); `ruleFor(p, ctx)` → most specific matching rule (user rules first, then built-in; protected rules always win); `kindOf`, `actionFor`, `whatOf(p, ctx)`; `ctx.platform` ('darwin'|'linux', default process.platform), `ctx.userRules`.
Tests: new tools (Android avd → devtools/trash, Archives → trash, iPhone backup child → backups/trash and the Backup folder itself → none, Steam → games/none, Containers/*/Data/Library/Caches → cache/delete, conda pkgs → delete, go/pkg/mod → none with a how-to); `rules apply per platform`; `protected folders never get buttons`; user rules `cache`/`files`/`keep`; `whatOf` exact-path only (`~/Documents/Trash` gets no Trash text). Existing tests keep passing with `xcode` → `devtools`.
Commit: "Disk map: one rules table, many more tools, Linux rules, protected folders".

### Task 2: Server — places, any folder, user rules
**Files:** `server.js`, `test/disk-scan.test.js`, `test/settings.test.js` (or the existing settings test file), `docs/demo/demo-server.js`.
**Produces:** `diskPlaces()` → `[{ id, name, path, kind: 'home'|'disk'|'drive', total, avail }]`; `scanDisk(root, depth)` caches per place root (home + last 3 others); `GET /api/disk-map?root=` (place path or typed folder) and `?path=` (drill, inside that root); `GET /api/disk-map/places`; `decorate` adds `what`, uses `ctx.home` for actions so non-home roots get none; reveal allowed inside any scanned root; `config.diskRules` validated (`diskRuleProblem`).
Tests: `places and custom folders`; `a folder outside home is view-only`; `nothing outside home can be removed`; `diskRules are validated`; `user rules change kinds and actions in a scan`.
Commit: "Disk map: any folder or drive, and your own rules".

### Task 3: Page
**Files:** `index.html`, `docs/demo/demo-server.js`, `test/http.test.js`.
Picker above the map (places + "Other folder…" input); "view-only" note outside home; `what` text from the server; new kind colours (devtools, games, backups) in all theme blocks; after a remove the map stays in place (client-side shrink); Settings "Disk map rules" section. Demo: places and a view-only drive tree. Test: `demo serves disk map places`. Verify in headless Chrome (picker, drive view has no remove buttons, stays in folder after remove, settings section).
Commit: "Disk map: place picker, rule descriptions, settings section".

### Task 4: Docs and leftovers
README (what it recognises, any folder/drive view-only, your own rules, privacy prompts), CLAUDE.md (rules table), strengthen `scan keeps partial du output`, refresh `docs/disk-map.png` from the demo.
Commit: "Disk map: docs for the generic version".
