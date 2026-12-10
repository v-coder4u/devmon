# Smarter, step 1: learns your patterns

## Why
DevMon only knows the last 10 minutes in detail, and it uses fixed thresholds. Step 1 gives it a memory of what is normal for *you*. It then suggests things from that memory and from this Mac's setup. Steps 2–4 (explain slowdowns, act before trouble, ask in plain words) build on it.

## Decided with the user
- It learns each dev server's normal memory (typical and peak), when you run what, and which servers you run together. It keeps 14 days, stored in `data/baselines.json`.
- It uses that to:
  - warn about memory that is **unusual for you**;
  - **suggest memory limits** from real use and this Mac's total memory;
  - **suggest profiles** for servers you run together.
- **DevMon suggests; you decide.** Every change waits for your click and a confirmation. It never changes a setting by itself.
- Nothing is sent anywhere. It stores only names, sizes and times.

## How
- **Recording:** every 5 minutes, one data point for each running dev server, saved or detected (by folder).
  - Per server and day: its memory readings in MB, the hours it ran, and the minutes it ran alongside each other server.
  - Days older than 14 are dropped.
- **Normal for a server:** p50, p95 and max over the days it ran. A server needs **3 or more days** of data before anything is suggested.
- **Unusual:** current memory above max(p95 × 1.5, p95 + 512 MB), with at least 3 days of data. It shows in "Do this now", worded as "normally under …", with a Restart button.
- **Suggested limit:**
  - Start from p95 × 1.25, rounded up to 256 MB. The floor is 512 MB, or 768 MB for Java.
  - No single server is suggested more than 50% of this Mac's memory.
  - When the servers you usually run together would add up to more than 60% of memory, their suggestions are scaled down together and the reason is shown.
  - A suggestion only appears when it differs from the current limit by at least 20% and at least 256 MB.
- **Suggested profile:** a set of 2 or more saved servers that ran together for 30 minutes or more on at least 3 different days, and isn't already a profile.
- **Where it shows:**
  - a **Suggestions** card on the Servers page: limits with **Apply** and profiles with **Save as profile**, each confirmed;
  - "Learning from N days" on that card;
  - unusual memory in "Do this now".
