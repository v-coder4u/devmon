# Security step 1 (persistence) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** a Security card that lists what starts by itself, explains anything suspicious, and can quarantine, restore or trust it.
**Architecture:** `lib/security/persistence.js` (pure: parsers and `judge`) → `server.js` (`securityScan`, `quarantineItem`, `restoreItem`, `trustItem`, routes) → `index.html` (card) + demo.
**Tech Stack:** Node ≥20, no dependencies, `node:test`.
**Spec:** docs/superpowers/specs/2026-12-10-security-persistence-design.md

## Global Constraints
- Never deletes; nothing outside the allowed user locations is moved; every POST needs `X-DevMon: 1`.
- Tests never touch the real home, launchd, crontab or `~/.claude/settings.json`: `DEVMON_SEC_HOME` points the scan at a temp home, `_secHooks` replaces `codesign`, `launchctl`, `systemctl`, `crontab`.
- New config key `securityTrust` in `DEFAULT_CONFIG`, `settingsView`, `saveSettings` (read-only there: only `POST /api/security/trust` adds) and the demo.

## Review Focus
1. A finding id the server didn't produce, or one pointing outside the allowed folders: quarantine refused. (Task 2 `quarantine only takes current findings in user folders`.)
2. Restoring over a file that came back meanwhile: refused, nothing overwritten. (Task 2 `restore never overwrites`.)
3. A plist that isn't valid / binary plist: read through `plutil`, unreadable ones listed as "couldn't read", not crashing. (Task 2 `broken plist`.)
4. Commenting out a shell line when the file changed since the scan: refused. (Task 2 `shell line changed since scan`.)
5. Trusted item edited later: flagged again. (Task 1 `trust is tied to content`.)

---
### Task 1: Parsers and judgement (`lib/security/persistence.js`, `test/security.test.js`)
Produces: `parseCodesign(text) → { signed, adhoc, apple, team, name }`; `parseUnit(text) → { exec, description }` (systemd and .desktop); `commandOf(plistJson) → string`; `shellFindings(text, file) → [{ line, text, reasons }]`; `cronLines(text) → [{ line, text }]`; `judge(item) → { level: 'high'|'medium'|'low'|null, reasons: [] }` where item = `{ kind, file, label, command, program, signature, programExists, ageDays, system }`; `itemId(item, content) → sha1`.
Tests: codesign samples (Apple, Developer ID, ad-hoc, unsigned); each High/Medium/Low reason; signed developer item → null; `com.apple.` label outside /System → high; trust is tied to content.

### Task 2: Server (`server.js`, `test/security-scan.test.js`)
`securityScan()` (cached, one at a time), `quarantineItem(id)`, `restoreItem(qid)`, `trustItem(id)`; routes `GET /api/security`, `POST /api/security/scan|quarantine|restore|trust`; reveal reuses `open -R`. Tests: scan of a temp home with a bad LaunchAgent, a fine one, a broken plist, a shell file with a curl|sh line, a crontab line; quarantine + restore round trip for each kind; the Review Focus cases.

### Task 3: Page and demo (`index.html`, `docs/demo/demo-server.js`, `test/http.test.js`)
Folded "Security" card (new block `security` at the end), Scan button, findings grouped by level with reasons and buttons, "Looks fine" list collapsed, quarantine list with Restore. Demo `/api/security` with made-up findings. Verify in headless Chrome.

### Task 4: Docs
README section, CLAUDE.md paragraph, `docs/security.png` from the demo.
