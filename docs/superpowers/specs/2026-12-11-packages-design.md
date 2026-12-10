# Project packages (Caches page)

**Why.** On an 8 GB / small-disk Mac, node_modules across projects adds up (4.3 GB on the author's Mac, most of it in projects untouched for months), and the same package versions are stored again in every project.

**What.**
- Find projects below home (depth ≤ 6; skip hidden folders, Library, Applications, media folders, `*.app`, node_modules, build output) with a package.json next to a node_modules. On demand (opening the Caches page, Rescan), cached 10 minutes; never in the sampler.
- Per project: size, package manager from the lockfile (and the command that restores it: `npm ci`, `pnpm install`, `yarn install`, `bun install`; no lockfile: `npm install`, with a warning that versions may differ), days since anything in the project folder changed (a whole top-level folder like ~/Downloads counts only its package files), "two lockfiles".
- **Idle**: unchanged for 90+ days and not blocked. One "Remove all" with every project and its restore command in the confirm box; or one at a time.
- **Duplicates**: only on "Check for duplicates": reads each top-level package's package.json, measures one copy of every name@version found in 2+ projects; shows the total and the biggest. Offers to copy the pnpm switch commands for in-use npm/yarn projects; never runs them (it changes lockfiles).

**Safety.** Listing and removing use the disk map's rules (`DM.actionFor` must say `delete`, `DM.removeProblem`, `removeDiskItem`): only a node_modules next to its package.json, never an app's, editor's or Node version manager's, never DevMon's own, never while that project's server runs (shown as the reason, no button). `POST /api/packages/remove` accepts only a path whose basename is node_modules.

**Non-goals.** Changing package managers, deleting lockfiles, anything automatic.
