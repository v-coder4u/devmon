# Smarter, step 2: explains slowdowns

**Why.** DevMon says *that* memory got tight; people want to know *why*, and what to do differently next time.

**What.** For the last 24 hours, find each stretch when free memory was below the "tight" level (`thresholds.warnFreePct`, 2+ points, gaps ≤ 3 min) and explain it from what started or grew between ~10 minutes before it and its worst moment. Crashes get a "Likely:" line the same way; the "memory critical" notification names the main cause when no Claude session or leak already explains it.

**Rules (lib/explain.js, pure).**
- A server that started counts its whole size; a server or app that grew counts the growth (≥ 200 MB). An app group already counted through its servers is not counted again.
- Using step 1: a saved server above 1.5× its usual (p95) memory says "N× its normal" and advises a restart.
- Biggest first, at most 4. When nothing grew ≥ 200 MB: "Nothing stands out", never a guess.
- Advice only: /compact for Claude growth, close tabs for browser growth, a work profile when servers started. Nothing changes on its own.

**Data.** Each 30-second history point (`data/history.jsonl`, 24 h) also keeps `top` (8 biggest app groups, [name, MB]) and `srv` (running servers, [name, MB, group]). Names and sizes only, on the Mac.

**Where.** `GET /api/explain`; Overview: "What happened" under the history chart (loaded at most once a minute); Coding agents → What crashed: "Likely: … · Next time: …".

**Non-goals.** No new background work beyond the history point; no outbound requests; no automatic actions.
