# Security step 4: exposed secrets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans.

**Goal:** On demand, find keys in tracked files, unignored or readable `.env` files, readable credential files and keys in shell history; fix permissions or `.gitignore` in one click.

**Spec:** `docs/superpowers/specs/2026-12-10-security-secrets-design.md`

## Global Constraints
- No full secret ever leaves `lib/security/secrets.js`. Only masked forms do.
- Tests use temp homes with real `git init` repos (git is on CI), and never the real home.
- New config key `secretsRoot` goes in `DEFAULT_CONFIG`, `settingsView`, `saveSettings` (inside home, an existing folder) and the demo.

## Review Focus
1. Placeholders and lockfiles: no findings.
2. Binary files, files over 1 MB, symlinks pointing outside the repo: skipped.
3. Fix permissions on a file that changed since the scan: refused.
4. Add to `.gitignore` twice: one line, not two.
5. A full secret string never appears in the API response or on the dashboard.

### Task 1: rules (`lib/security/secrets.js`, `test/secrets.test.js`)
`findSecrets(text) → [{ rule, name, line, masked, rotate }]`, `mask(s)`, `isPlaceholder(s)`, `isEnvFile(name)`, `othersCanRead(mode)`.

### Task 2: server (`server.js`, `test/secrets-scan.test.js`, demo, settings)
- `secretsScan()` (shared while running), `fixSecret(id)`, `ignoreSecret(id)`.
- Routes: `POST /api/security/secrets-scan`, `/api/security/fix`, `/api/security/ignore`. `GET /api/security` includes `secrets`.
- `trustItem` and `revealSecurityItem` accept secret ids.

### Task 3: page and docs
A "Secrets" part with its own Scan button; a Settings field for `secretsRoot`; README; CLAUDE.md; screenshot.
