# Security Phase 1: antivirus core

Implements Phase 1 of `docs/security/DEVMon_IMPLEMENTATION_ROADMAP.md`. The design is in `docs/security/DEVMon_ARCHITECTURE.md`.
Decisions confirmed by the user on 2026-12-12:
- a pure-JS YARA subset, plus the optional `yara` CLI later;
- root helpers are opt-in and come in Phase 2;
- online rule updates are opt-in and come in Phase 5.

## Scope

1. **Pure modules** (no I/O, tested on buffers):
   - `lib/scan/filetype.js`: type from magic bytes.
   - `lib/scan/yara.js`: parse and match a YARA subset. Unsupported features are refused at load.
   - `lib/scan/archive.js`: zip, gzip and tar listing and extraction, bounded.
   - `lib/scan/engine.js`: `scanBuffer` (hash, type, rules, hash DB, name tricks, archive recursion).
   - `lib/security/incidents.js`: an append-only log with a SHA-256 hash chain.
2. **Bundled data**:
   - `lib/scan/rules/devmon.yar`: written for DevMon, MIT, with `meta` on every rule.
   - `lib/scan/hashes.json`: versioned. It holds only EICAR's public hash; real malware hashes come with signed updates in Phase 5. DevMon does not make up hashes.
3. **Server** (`server.js`):
   - Scan jobs: file, folder, downloads, apps, quick, full. One job at a time, cancellable, with progress.
   - Files are read in a `worker_threads` worker with memory limits and a per-file watchdog, so a bad file can't hang or crash DevMon.
   - OS providers through `_scanHooks`: `codesign`, `pkgutil`, `xattr`, and a known-publisher team-id check for apps.
   - A cache keyed by dev, inode, size, mtime and rules version.
   - Findings become incidents.
   - Quarantine for any scanned file in home, with a SHA-256 check before restore.
   - Agent-guard catches are written to the incident log (F-7).
   - The state dir and quarantine are 700 (F-1). Restore validates the record (F-2). Quarantined files are hash-checked (F-3).
4. **API**:
   - `POST /api/security/scan-files {kind, path?}`
   - `GET /api/security/scan-files`
   - `POST /api/security/scan-files/cancel`
   - `GET /api/security/incidents`
   - `POST /api/security/incident {id, action, reason}`
   - `POST /api/security/quarantine-file {id}`
5. **CLI**: `devmon security status|scan|incidents|quarantine`.
6. **Dashboard**: a "Scan files" card on the Security page.

## Rules for behaviour

- Never execute, `require` or `import` scanned content. External tools run through `execFile` with fixed arguments and a timeout.
- Never follow symlinks while walking, never cross to another disk, and skip DevMon's own state folder.
- Limits:
  - 64 MB read per file; bigger files get a hash and type only.
  - Archive depth 3, 10,000 members, 100× ratio, 512 MB total.
  - Worker heap 256 MB; 15 s per file.
- A file that changes while it is being read is reported as "changed during scan" and never acted on.
- Quarantine moves; nothing is deleted. Restore refuses to overwrite and refuses on a hash mismatch.
- "False positive" stores `{sha256, rule}`. That pair is not reported again; other rules still apply.

## Not in Phase 1 (reported as such)

- Notarization checks: `spctl` may go online and `stapler` needs Xcode tools.
- Mounting DMGs.
- Real-time watching.
- Path and publisher exclusions.
- Updates.
