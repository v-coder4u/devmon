# Security step 3: running programs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** On demand, list running programs that look suspicious, with Show, Quit (own only) and Trust.

**Architecture:** Pure `lib/security/programs.js` (`parsePsComm`, `judgeProgram`). In `server.js`, `programsScan()` reads processes, signatures and ports through `_progHooks`, and `quitProgram(pid, exe)` stops one. The Security card shows both scans.

**Spec:** `docs/superpowers/specs/2026-12-10-security-programs-design.md`

## Global Constraints
- Tests never read real processes, never kill anything, and never run codesign: every reading and action goes through `_progHooks`.
- Trust shares `config.securityTrust`. No new config keys.

## Review Focus
1. A pid reused by another program between scan and Quit: refused.
2. Quit for another user's process: refused, with the sudo command.
3. A noisy developer Mac (go run, cargo builds, node_modules binaries, Homebrew services): no findings.
4. Paths with spaces (`/Applications/Google Chrome.app/...`): judged whole.
5. Scan while a scan runs: shared, not doubled.

### Task 1: rules (`lib/security/programs.js`, `test/programs.test.js`)
- Produces: `parsePsComm(text) → [{ pid, uid, exe }]`, and `judgeProgram({ exe, deleted, signature, listening, home, platform }) → { level, reasons }`. `signature` is undefined when not checked.
- Tests: each rule in the spec, plus a "quiet" list that must give a null level (go-build in `$TMPDIR`, `~/code/x/target/debug/app` ad-hoc, `~/.cargo/bin/rg`, `/opt/homebrew/bin/redis-server` ad-hoc, `/Applications/Slack.app/...` signed, `/System/...`, `/usr/libexec/...`). Also: deleted gives medium, listening bumps a level, and a fake `kernel_task` in `~/Library/x/` gives high.

### Task 2: server (`server.js`, `test/programs-scan.test.js`, demo)
- `programsScan()` is shared while it runs and checks signatures for `needsSignature(exe)` only. `programsView()`, `quitProgram(pid, exe)`, `trustItem` accepting program ids, and `revealSecurityItem` for programs.
- Routes: `GET /api/security` includes `programs`; `POST /api/security/scan` runs both scans; `POST /api/security/quit {pid, exe}`.
- Demo: a `programs` list with one finding of each level, plus a quiet list.
- Tests cover all five Review Focus items.

### Task 3: page and docs
- The card is renamed "Security", with a "Running programs" part: findings with Show, Quit and Trust, and a "Looks fine (N)" count.
- Checked in headless Chrome. README paragraph, CLAUDE.md line.
