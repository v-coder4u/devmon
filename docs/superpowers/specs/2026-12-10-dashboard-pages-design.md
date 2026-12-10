# Dashboard: a sidebar and separate pages

## Why
The dashboard is one page: 17 cards, 108 buttons, about 6,200 px tall (seven screens at 1440×900). What you need right now (memory, "Do this now", the security count) shares the scroll with reference tables. The user asked for "the best, easy and modern" and picked approach A: a sidebar with separate pages.

## Goals
- Everything urgent fits on one screen (Overview), without scrolling, at 1440×900.
- Each area is one click away, with a count in the sidebar when it needs attention.
- Nothing that works today is lost: every card, button, setting, fold and the Arrange customisation.
- It stays one zero-dependency `index.html`, with the same instrument-deck look, colours and theme.

## Non-goals
- No new features or data. Same `/api/*` routes; no server changes, except the demo if it needs a field.
- No framework, router library or build step.

## Anti-goals
- A page that needs more clicks for common actions than today. Stop a server, Free memory now and Restart must stay one click from where you see the problem.
- Losing the user's Arrange order or folds without a migration.

## Approaches (decided: A)
- **A. Sidebar plus pages.** Chosen. It fixes the length, keeps the look, and makes the urgent things the first screen.
- B. One page, tidied. Easier, but still long.
- C. New look only. Modern, but not easier.

## The pages
Each page is a URL hash, so reload, back/forward and bookmarks work. The menu-bar app keeps opening `/`, which is the Overview.

| Page | Hash | Cards (existing, unchanged inside) |
|---|---|---|
| Overview | `#/` | runway (gauge + Do this now), vitals (Memory, Swap, CPU, Disk), the history chart, and summary tiles (see below) |
| Servers | `#/servers` | Dev servers, Growing fast, Databases & containers |
| Coding agents | `#/agents` | Coding agent sessions, Guard for coding agents, What crashed, Recent Claude sessions |
| Disk | `#/disk` | the disk map, on the page instead of in a pop-up; Caches you can clear |
| Security | `#/security` | the Security card |
| Apps & processes | `#/processes` | By app, Top processes, Browser tabs |

Summary tiles on the Overview, one per page:
- Servers: "3 running · 3.0 GB"
- Agents: "3 sessions · guard on"
- Disk: "103 GB free · map"
- Security: "1 to look at", or "not scanned yet"
- Processes: "biggest: Chrome 2.1 GB"

Clicking a tile goes to its page. The tile turns warn/bad when something there needs attention, using the same rules as today: a growing server, a crash in the last hour, a security finding, low disk.

## Layout
- **Sidebar**, about 200 px:
  - the app name and status pill at the top;
  - one row per page with an icon, the name and a count: running servers, agents, "to look at", crashes;
  - Settings and Arrange at the bottom.
  - The current page is highlighted. Keyboard: ↑/↓ and Enter; the number keys 1–6 jump to a page.
- **Top bar**, kept slim: page title, then Free memory now, Pause/Auto, and the notifications and auto-cleanup switches on the right.
- **Narrow windows** (under 900 px): the sidebar becomes an icon rail. Under 640 px it becomes a scrollable tab bar across the top.
- The existing header section bar (`renderJump`) is replaced by the sidebar.

## Behaviour
- `/api/stats` keeps polling every 5 s for every page, because the sidebar counts and the Overview need it. Only the visible page's cards render, which saves work.
- Cards that load on demand (sessions, browser tabs, databases, security) load when their page is first opened, as their folds do today.
- **Disk page:** the disk map renders into the page and is no longer a modal. The Disk vitals tile and the Disk summary tile link to `#/disk`. The modal stays for process details, logs and Settings.
- **Arrange** now orders, hides and swaps the Overview's summary tiles and history chart, and each page's cards within that page. Existing `devmon-layout` order and hidden lists are mapped onto the new pages: a block hidden today stays hidden on its page. Folds (`devmon-folded`) and the theme carry over unchanged.
- **Deep links that exist today move to the new page:**
  - "Do this now" → Show tabs goes to `#/processes`, then opens tabs;
  - "See what uses it" → `#/disk`.

## Look (frontend-design pass)
Same palette and variables, the plotting grid and the mono readouts. The sidebar uses the panel colour with the accent only on the current page. One orchestrated moment stays (the gauge lighting up on load). Page changes cross-fade quickly, and not at all under reduced motion.

## Testing
- Headless Chrome against the demo:
  - every page renders with no page errors;
  - Overview has no vertical scroll at 1440×900;
  - every old `sec-*` card exists on exactly one page;
  - narrow widths at 1024, 800 and 390.
- `npm test`. The demo/real field parity test stays.
- Old layout in localStorage: migrated as described above.
- README screenshots re-taken from the demo: overview, the disk page, the guard card, security.

## Left to the builder
Exact icons (inline SVG), tile copy, spacing values, and the transition timing.
