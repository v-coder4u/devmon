# DevMon security architecture

## Principles

1. **Keep DevMon's shape.** It stays zero-dependency Node with pure, testable modules in `lib/security/` and OS readers in `server.js` behind `_…Hooks` seams. No rewrite.
2. **Pure analysis, injected I/O.** Every new module takes bytes or command output and returns findings. Tests never touch the real home, launchd, crontab or network.
3. **Never execute or load what is scanned.** Parsing is done in JS on bounded byte buffers. External tools (`codesign`, `pkgutil`, `xattr`, `hdiutil`) run with `execFile` (no shell), fixed arguments, a timeout and the path as one argument after `--` where supported.
4. **Unprivileged by default.** Root components are optional, separate, small, documented and installed only with explicit admin consent.
5. **Honest status.** Each capability reports `active`, `degraded`, `unavailable (needs …)` or `off`. There is no protection score.

## Layers

```
               ┌───────────── dashboard (index.html, Security page) ──────────┐
               │   CLI: devmon security …        menu bar: incident badge     │
               └──────────────▲───────────────────────────────▲──────────────┘
                              │ HTTP (127.0.0.1, token, X-DevMon)
┌─────────────────────────────┴───────────────────────────────┴──────────────┐
│ server.js                                                                   │
│  scan jobs (queue, cancel, progress) · incidents · quarantine · status      │
│  sources: on-demand · Downloads watch · fs.watch (ransomware) · sampler     │
│           · agent guard (existing) · optional privileged event helper       │
└───────┬──────────────────┬───────────────────┬─────────────────────────────┘
        │                  │                   │
  lib/scan/          lib/security/        lib/security/
  engine.js          behaviour.js         incidents.js
  filetype.js        ransomware.js        quarantine (in server.js, extended)
  hash.js            network.js           integrity.js
  macho.js elf.js    (+ existing 6)       updates.js (Phase 5)
  archive/zip.js tar.js
  yara.js (subset engine)
  providers/*        rules/*.yar  db/hashes.json  (bundled, MIT, versioned)
```

## Phase 1 core: the scanning engine

### `lib/scan/engine.js`
`scanFile(file, ctx) → { path, sha256, size, type, findings: [{ provider, rule, severity, confidence, evidence }] }`

- `ctx` carries limits and the I/O hooks: `open`/`read` (so tests feed buffers), `run` for external tools, and `now`.
- Opens with `O_NOFOLLOW`. Records `dev`, `ino`, `size` and `mtime` before and after reading; if they differ, the result is marked `changed during scan` and nothing acts on it.
- Providers run in order and are independent; each declares which `type`s it handles:

| Provider | Does | Needs |
|---|---|---|
| `hash` | Streaming SHA-256; matches `db/hashes.json` | none |
| `filetype` | Magic bytes: Mach-O (thin and fat), ELF, script shebangs, zip/jar, gzip, tar, xar (pkg), DMG (koly trailer), plist | none |
| `yara` | Bundled rules on the first N MB | none |
| `signature` | `codesign -dv --verbose=4` and `codesign --verify --strict` (macOS); offline notarization via `stapler validate` | macOS tools |
| `quarantine-xattr` | `com.apple.quarantine` (origin agent, time) | macOS |
| `script` | Embedded downloader, `osascript` password prompts, persistence writes, base64 blobs | none |
| `archive` | Lists and recursively scans zip/tar/gz members in memory | none |
| `bundle` | `.app` structure, scripts in Resources, team-id vs expected publisher | macOS |
| `pkg` | `pkgutil --expand` to a 700 temp dir, then scan the scripts | macOS |
| `dmg` | Signature always; mount read-only only if `scan.mountDmg` is on | macOS, opt-in |

### Limits (defaults, configurable)
- Max file read: 64 MB (bigger files get a hash and type only).
- Archive depth: 3. Members: 10,000. Expansion ratio: 100×. Total unpacked: 512 MB.
- Concurrency: 4.
- Per-file timeout: 10 s.
- YARA: per-rule regex time guard; rule count and string count caps.
- Symlinks are never followed during folder walks. One filesystem only (`dev` check), like `scanHome`.

### Cache
`<state>/scan-cache.jsonl` keyed by `dev:ino:size:mtimeNs` → `sha256` and verdict, with the rules version. It is invalidated when the rules or DB version changes. This makes repeat full scans incremental.

## YARA: the main trade-off

| Option | Pros | Cons |
|---|---|---|
| a. Native `libyara` binding | Full YARA | Breaks zero-dependency; native build on install; crashes in native code take DevMon down |
| b. System `yara` CLI if installed | Full YARA, separate process, crash-isolated | Not installed by default (not on this Mac); must be found and version-checked |
| c. **Pure-JS YARA subset** | Always available, testable, zero-dependency, crash-safe | No modules (`pe`, `math`, `hash` only partly); slower on big files |

**Chosen: c, with b as an optional provider.** The subset will support:
- text strings with `nocase`, `wide`, `ascii` and `fullword`;
- hex strings with wildcards, jumps and alternatives;
- regex strings, run with a time guard;
- conditions: `and`, `or`, `not`, `any of`, `all of`, `N of`, `#count`, `@offset`, `filesize`, `uint8/16/32` (be), `at`, `in`.

Real YARA rule files that fit the subset run unchanged. Rules that use unsupported features are **rejected at load**, never half-evaluated; if a `yara` binary is present, those rules go to it.

Bundled rules are written for DevMon under MIT, each with `meta: author, description, severity, source, version, false_positive_notes`. Third-party rules are added only after a licence (must be MIT, Apache-2.0 or BSD) and quality review, and pass the regression corpus (see Detection quality).

## Real-time sources

| Source | Platform | Privilege | What it gives | Default |
|---|---|---|---|---|
| Agent guard | both | U | Pre-execution allow/ask/deny for agent commands and file writes | on (existing) |
| Downloads watch (`fs.watch`) | both | U (+FDA on macOS) | New files, scanned when their size settles | on |
| Ransomware watch (`fs.watch`) | both | U (+FDA) | Change rate; no pid | on for chosen folders |
| Process sampler | both | U | New processes every 5 s | on (existing) |
| `eslogger` helper | macOS ≥ 13 | **R + FDA** | exec, fork, open, rename, unlink events with pid. **Observe only.** | off; opt-in install |
| Endpoint Security extension | macOS | **ES entitlement + Developer ID + notarization + user approval** | AUTH_EXEC / AUTH_OPEN blocking | unavailable until Apple grants the entitlement |
| `fanotify` helper (C, ~300 lines) | Linux ≥ 5.1 | **R (CAP_SYS_ADMIN)** | open/exec events with pid; permission events for blocking | off; opt-in install, with gcc at install time |
| inotify (`fs.watch`) | Linux | U | As the Downloads/ransomware watches | on |

The privileged helpers are separate processes that talk to `server.js` over a Unix socket in the state dir (mode 600), send newline-delimited JSON events, accept no commands except `ping`, and are rate-limited with a bounded queue (drop oldest, count drops, report "degraded"). They are installed by an explicit `sudo devmon security protection enable --helper` and removed by `uninstall`.

## Incidents: `lib/security/incidents.js`

- Stored in `<state>/incidents.jsonl`, append-only, one JSON per line.
- Each entry has: `id`, `at`, `category`, `severity` (info…critical), `confidence`, `path`, `sha256`, `pid`, `ppid`, `exe`, `signer`, `rule`, `evidence[]`, `recommended`, `action`, `status` (open, reviewed, false-positive, quarantined, restored, ignored + `reason`), `prev` (the previous entry's hash) and `hash`.
- Status changes are new entries that reference the incident, never edits.
- `verify()` walks the chain.
- Existing producers write here too: agent-guard catches (`BLOCKED`), persistence, programs and afterlink findings once acted on.

## Quarantine v2 (extends the existing one)
- The folder is 700; files are 600 under a random name, with original mode, owner, xattrs list, SHA-256 and the original path in `record.json`.
- Moves use `rename` (atomic on the same volume), else copy + fsync + verify the hash + unlink.
- The source is opened with `O_NOFOLLOW`, and `dev`/`ino` are re-checked just before the move.
- Restore validates the record (basename-only name, destination inside home, no `..`), verifies the hash, refuses to overwrite, and needs an explicit request (POST with token).
- Expiry: listed after 30 days with "Delete for good", never auto-deleted by default.

## Exclusions
- Kinds: hash, publisher (team id), path, and rule-for-path.
- Path exclusions go through a check like `cachePathProblem`: never home, Downloads, Desktop, Documents, `/Applications` as a whole, a writable app folder, or DevMon's own files.
- Exclusions never apply to the integrity checks of DevMon itself.
- Every add or remove is an incident-log entry.

## Updates (Phase 5, opt-in)
- An Ed25519-signed manifest `{ version, created, files: [{ name, sha256, size }] }`. The public key is bundled; the private key is held offline by the maintainer.
- Rejected if: signature invalid, version ≤ installed (rollback), `created` older than installed, or file hashes mismatch.
- Files download to a temp dir, are verified, then swapped atomically by renaming the directory; the previous version is kept for recovery.
- Node's built-in `crypto.verify` does Ed25519, so no dependency is needed.
- Nothing about the machine is sent; the request is a plain GET.

## Status model
`GET /api/security/status` returns a list of `{ id, name, state, needs?, since }` for every capability above, plus the rule and DB versions, last scan times, and counts of open incidents and quarantined items. The page and CLI render it as-is.
