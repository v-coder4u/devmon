# Smarter, step 3: acts before trouble

**Why.** Steps 1 and 2 learn what's normal and explain a slowdown afterwards. On an 8 GB Mac the cheaper moment is before: starting one more server is usually what tips memory over.

**What.**
- **Starting from DevMon** (Start, a profile): before starting, DevMon estimates what it will use — step 1's learned usual size (p95), else what it used last time, else its limit, else a typical size for its kind — and projects free memory afterwards (a profile counts the servers it stops as freed). If the result would be below "tight" (`thresholds.warnFreePct`), it doesn't start; it asks: **Stop X and start** (the fewest running servers, biggest first, that make it fit; none if nothing would), **Start anyway**, or Cancel. If even stopping every other server wouldn't make it fit, it says so.
- **Coding agents**: when a command the guard knows as heavy would leave memory below tight — using the learned size of the project it runs in when there is one — Claude Code gets `ask` (the person decides) with what to stop. Agents whose hooks can't ask (Codex, Gemini, the CLI) are not blocked while memory is still fine. The existing deny when memory is already low is unchanged.
- Nothing is stopped or started without a click; "Stop X and start" stops only what it names, waits for it to exit, then starts.

**Rules** live in `lib/forecast.js` (pure): `expectedMb`, `projectStart`.

**Non-goals.** Predicting from time of day, stopping anything automatically, changing limits.
