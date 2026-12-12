# DevMon security roadmap

Each phase is its own PR (or a few), built test-first. Every phase follows the same steps: spec, failing tests, code, an independent review, a real-Mac read-only check, and an honest list of what works and what doesn't.

## Phase 1: antivirus core (no new privileges)

1. Fix F-1, F-2 and F-3: state dir and quarantine 700; record validation; hash on quarantine and restore.
2. `lib/scan/filetype.js`, `hash.js`, `macho.js`, `elf.js`: content typing and streaming SHA-256.
3. `lib/scan/yara.js`: the subset parser and matcher, with rules rejected at load when they use anything unsupported.
4. `lib/scan/archive/zip.js`, `tar.js`: in-memory, bounded (bomb, depth, member and ratio limits).
5. Providers: signature, quarantine xattr, script, bundle, pkg (macOS), dmg (signature only).
6. `rules/*.yar` (MIT, with metadata) and `db/hashes.json` (versioned), plus an EICAR rule.
7. `lib/security/incidents.js`: the hash-chained log. Agent-guard catches are persisted (F-7).
8. Scans: file, folder, Downloads, Applications, quick, full; a job queue with progress and cancel; the cache.
9. Quarantine for any scanned file; restore with verification.
10. API: `POST /api/security/scan-files`, `GET /api/security/jobs/:id`, `GET /api/security/incidents`, `POST /api/security/incident` (review, false positive, ignore + reason).
11. CLI: `devmon security status | scan --file/--folder/--downloads/--quick/--full | incidents | quarantine list | quarantine restore <id>`.
12. Dashboard: a "Scan files" card on the Security page.

**Tests**:
- EICAR built at runtime;
- synthetic Mach-O, ELF and scripts;
- zip bomb, deep nesting, malformed zip and tar;
- symlink and path-traversal members;
- a file swapped during a scan;
- quarantine tamper (hash mismatch on restore);
- restore over an existing file;
- incident chain break;
- benign corpus with no findings.

**Done when**: all of the above pass on macOS and Linux CI, and a real-Mac Downloads scan runs read-only with no false highs.

### Phase 1 status (2026-12-12)

**Done**, with tests:
- Content typing.
- SHA-256 hashing.
- The YARA-subset engine (refuses unsupported rules at load).
- zip, tar, gzip, cpio and xar (`.pkg`) readers with bomb, depth and size limits.
- 15 bundled rules.
- The hash list: EICAR only, because DevMon does not invent hashes.
- Misleading-name checks.
- macOS signature checks: unsigned downloads, broken seals, impersonated apps (only verified team ids), unsigned `.pkg`.
- Scan jobs (file, folder, downloads, apps, quick, full) in a worker with a watchdog, cancel and progress.
- The fingerprint cache.
- The hash-chained incident log, with agent-guard catches persisted (F-7).
- File quarantine and restore with hash checks.
- Record validation (F-2, F-3).
- The private state dir (F-1).
- Move to Trash for apps.
- `devmon security …`.
- The "Scan files" card.

**Not done in Phase 1:**
- Path and publisher exclusions (only per-file false positives).
- Scheduled scans.
- Notarization checks (`spctl` may go online; `stapler` needs Xcode tools).
- DMG contents (they are only typed).
- bzip2, xz and 7z (typed, not unpacked).
- Rule updates.

**Measured on a real Mac** (M-series, macOS 26.5; read-only, state in a temp folder):

| Scan | Files seen / read | Time | Peak memory (process) | Memory 4 s after |
|---|---|---|---|---|
| DevMon idle (server loaded, no scan) | n/a | n/a | 52 MB | n/a |
| Quick (Downloads, Desktop 2 levels, startup folders, /tmp; /tmp held 30k temp files that day) | 36,098 / 20,115 | 18 s | 151 MB | ~105 MB |
| Applications (/Applications + ~/Applications) | 100,392 / 52,586 | 55 s | 194 MB | ~85 MB |
| Quick again (cache) | 5,061 / 0 | 0.3 s | 99 MB | 73 MB |
| Applications again (cache) | 100,392 / 0 | 1.0 s | 79 MB | 80 MB |

Findings on that Mac:**
- One true finding: a locally created helper app whose Info.plist changed after it was signed. It is reported as medium, with the harmless explanation.
- The first run found false positives in Chrome's own `install.sh`, the helpers inside Android File Transfer, and Maven `-sources.jar` files. All three were fixed, and each has a regression test.

## Phase 2: real-time adapters
- Downloads watch (U) with a settle delay and dedupe via the cache.
- macOS `eslogger` helper (R + FDA, opt-in, observe only) behind a Unix socket; status `unavailable` until installed.
- Endpoint Security extension source in `menubar/`-style Swift with the entitlement plist. **Can't be activated** until the maintainer has an Apple Developer ID and Apple grants `com.apple.developer.endpoint-security.client`. Status says so.
- Linux fanotify helper in C (R, opt-in, built at install with gcc); falls back to inotify.

## Phase 3: behaviour, persistence, ransomware
- Persistence gaps (F-8) and the baseline diff.
- `lib/security/behaviour.js`: correlates events within a time window, e.g.:
  - a new persistence item plus an unsigned program;
  - a download, then exec, then a key-file open;
  - DevMon files changed.
- `lib/security/ransomware.js`: scoring, thresholds, attribution, optional SIGSTOP (user opt-in, never system or other users).
- Synthetic ransomware fixture in a temp dir.

## Phase 4: network, integrity, tamper
- Process-to-connection correlation; listener and DNS/proxy/firewall change history.
- System integrity inventories: SUID, kexts and modules, sudoers, sshd, PAM.
- DevMon self-integrity manifest; unclean-stop detection.
- The local API token (F-4, F-5).

## Phase 5: signed threat intelligence (opt-in)
- Manifest format, Ed25519 verification, rollback refusal, atomic swap, recovery.
- **Needs the maintainer** to create and safely store a signing key and pick the hosting (GitHub releases).
- Licence and quality review for any third-party rules or IoC feeds.

## Phase 6: dashboard, CLI, reports
- Security overview with honest capability states, an incident stream (SSE or polling), scan progress, quarantine management with "Delete for good" confirmation.
- `devmon security report` exports incidents as JSON and Markdown.

## Phase 7: hardening and release
- Benchmarks: idle CPU, memory (`vmmap` footprint), scan throughput (MB/s, files/s), event latency.
- Detection-quality corpus (true and false positive rates) run in CI.
- `npm publish --provenance` from CI (F-6); an SBOM, which is trivial with zero dependencies.
- Install and uninstall tests for the helpers.

## Needs someone other than the code

| Item | Who |
|---|---|
| Apple Developer Program membership and the Endpoint Security entitlement request | Maintainer; Apple decides, often weeks |
| Developer ID signing and notarization of the system extension | Maintainer |
| `sudo` to install the `eslogger` or fanotify helper | Each user, explicitly |
| Update signing key | Maintainer, kept offline |
| Online intelligence mode | Each user opts in |

## Decisions to confirm before Phase 1

1. **YARA approach**: a pure-JS subset plus the optional `yara` CLI, to keep zero dependencies (recommended), or a native binding.
2. **Privileged helpers** (Phase 2) are acceptable as opt-in, separate, documented processes.
3. **Online intelligence** stays off by default and lands only in Phase 5.
