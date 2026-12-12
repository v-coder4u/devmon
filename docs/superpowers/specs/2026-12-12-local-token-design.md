# Local token: only you can control DevMon

This fixes F-4 and F-5 in `docs/security/DEVMon_SECURITY_AUDIT.md`. The user asked for it on 2026-12-12 ("add the token").

## Problem

- **F-4.** DevMon listens on 127.0.0.1, which every account on the computer can reach. Another local user could call its API: stop processes, read history, change the commands it runs.
- **F-5.** When DevMon is down, anything else can take the port. The hooks then trust its answers, which lets it inject text into an agent's prompt or status line.

## Design

**Keys.** These live in the state folder and are created by the server at start, mode 600:
- `token`: 32 random bytes, hex. It gives full access.
- `hook-key`: HMAC(token, "hook"), derived. It is only good for the three hook routes: `GET /api/claude/statusline`, and `POST /api/claude/pretool` and `/api/claude/prompt`. The hooks pass it to `openssl` on the command line, which can be visible to other users on Linux, so it can only do what a hook does.
- Deleting `token` and restarting DevMon makes new keys. Every old key, cookie and signed request stops working.

**Ways to authenticate a request:**
1. A signed request: `X-DevMon-Auth: v1.<unix seconds>.<nonce>.<hex HMAC-SHA256(key, "<ts>.<nonce>.<METHOD>.<path and query>")>`, with the key being the token or the hook key.
   - Valid for 120 s either side.
   - The nonce is 16–64 hex characters and is never accepted twice within the window.
   - The answer carries `X-DevMon-Proof: hex HMAC(key, "proof.<nonce>")`, so the caller knows it reached DevMon and not something pretending to be it.
   - Used by the CLI, `devmon doctor`, the menu bar app and the hooks.
2. The raw token: `X-DevMon-Token: <token>`. Full access, no proof. It's for people using `curl`.
3. A browser cookie: `devmon_<port>` = HMAC(token, "browser.<port>"), set `HttpOnly; SameSite=Strict; Path=/`, kept for a year.

**No authentication needed for:**
- `GET /`, `/treemap.js` and `/favicon.ico`. The page holds no data until the API answers.
- `POST /api/session`.

Everything else answers `401 {ok:false, locked:true, msg}`. The Host and cross-site checks run first and still answer 403.

**Signing in the browser:**
- `POST /api/login-code` (authenticated) returns a one-time code, valid for 60 s.
- Openers (`devmon`, the menu bar's "Open DevMon", a notification click) open `http://localhost:<port>/#login=<code>`, so the token itself never appears in a URL or in a process list.
- The page sends the code to `POST /api/session {code}` and gets the cookie, then strips the code from the address bar.
- A page with no cookie shows a lock screen with two ways in: open DevMon from the menu bar or with `devmon`, or paste the key from the file. Pasting sends `POST /api/session {token}`.
- After 10 failed session attempts in a minute, `/api/session` answers 429.

**Clients:**
- `lib/auth.js`: the shared code. It creates and reads the keys, signs, verifies, makes proofs, makes the cookie value, and offers a `client(stateDir, port)` that signs and checks the proof.
- CLI and doctor: they sign every call. A missing or wrong proof means "something else is on DevMon's port"; the CLI says so and treats DevMon as not running.
- Hooks (`claude/common.sh`): they sign with `hook-key` through `openssl` and check the proof. With no key, no `openssl` or a bad proof, they behave exactly as if DevMon were off: they print nothing (`{}` for Gemini), exit 0, and never block the agent.
  - The key file is `$DEVMON_HOOK_KEY_FILE`, else `$DEVMON_HOME/hook-key`, else the app folder's `hook-key` when a `config.json` sits there (older installs), else `~/.devmon/hook-key`. That is the same order the server uses to pick its state folder.
- Menu bar (Swift): it reads `token` from the state folder, signs with CryptoKit, and opens the dashboard with a login code.
- Notifications through terminal-notifier open the plain URL. A code would have expired by the time anyone clicks, and the cookie is usually already set.
- Demo server: unchanged. It answers everything, and the page never sees a 401 there.

## Not covered (stated in the docs)

- Root, and anything running as you. Either can read the token file.
- An attacker who takes the port while DevMon is down, at the moment you open the dashboard. Their page would receive the browser cookie. The CLI, hooks and menu bar are protected by the proof.
- `/tmp`-style local port squatting beyond that is outside this change.
