# Security step 5: system protection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans.

**Spec:** `docs/superpowers/specs/2026-12-10-security-system-design.md`

## Global Constraints
- Tests never run the real commands: readings go through `_sysHooks.read()` (raw text per command).
- No URL ever comes from the page. Settings links come from a fixed table keyed by check id.

## Review Focus
1. A command that fails or prints something unexpected → "couldn't check", never "on".
2. A missing `defaults` key → on (macOS default); a `0` → off.
3. A Linux machine with neither ufw nor firewalld → couldn't check, not off.
4. "Open Settings" with an unknown id → refused.
5. Sharing rows never raise the "to look at" count.

### Task 1: `lib/security/system.js` + `test/system.test.js`
`judgeMac(readings) → [check]`, `judgeLinux(readings) → [check]`, where check = `{ id, name, state: 'on'|'off'|'unknown'|'info', why, how, url? }`. Readings are the raw command outputs, keyed by name.

### Task 2: server, page, demo, docs
`systemProtection()` (shared while it runs; part of `securityScanAll`), `openSettings(id)`, `POST /api/security/open-settings`, `GET /api/security` gains `system`. The page shows a "System protection" part at the top of the card. Demo, README, CLAUDE.md.
