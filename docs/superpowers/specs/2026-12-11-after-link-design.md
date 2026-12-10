# Security step 6: after a bad link

**Why.** A friend clicked a malicious link and was hacked. DevMon can't be an antivirus (no definitions download: DevMon makes no outbound requests; XProtect does that job) and nothing on the Mac can show a password typed into a fake page. But the common traces a bad link leaves on a Mac can be read, and the steps after one can be put in order.

**Checks (read only, on demand with the Security scan; never in the sampler).** Pure rules in `lib/security/afterlink.js`; `afterLinkScan()` reads through `_linkHooks` (tests: a temp home, stubbed commands).
- **Browser extensions** (Chrome, Brave, Edge, Arc, Vivaldi, Chromium; every profile): installed by a policy (can't be removed in the browser), loaded from a folder (developer mode), or added from outside the store; worse when it can read every site. From the store and reading every site: worth knowing. Built-in ones are skipped.
- **Notifications** allowed in those browsers: allowed in the last 30 days is "to look at" (pop-ups after a link come from here), older is worth knowing.
- **Recent downloads** (~/Downloads, 30 days): scripts (.command, .sh, .scpt, …) are high; apps, disk images and installers Gatekeeper rejects or that aren't signed are medium; where it came from (kMDItemWhereFroms) is shown.
- **Shell history** (zsh/bash, last 3000 lines): a command that downloads and runs code (the agent guard's own rule), decoding base64 into a shell, removing the quarantine mark, a password prompt from osascript. Well-known installers (Homebrew, nvm, rustup, …) are skipped. Long tokens are masked.
- **Network:** a web proxy or proxy auto-config; DNS servers set by hand that aren't private or a well-known DNS service (DHCP-given ones are not judged); /etc/hosts sending a well-known login domain elsewhere (high), other redirects (medium), blocking update/security sites (high). Plain ad-blocking entries are fine.
- **Configuration profiles:** installed profiles; MDM enrollment; profiles that manage a browser. Fine on a work Mac, serious on a personal one; the text says both.

Item shape: `{ id, group, level: high|medium|info, label, file?, why: [], how, settings?, trash? }`. Trust works like the other steps (`config.securityTrust`, id includes what would change). Actions: Show in Finder, Move to Trash (downloads; through the disk map's checks), Open Settings (profiles, network), Trust. Nothing is changed without a click; extensions, proxies, profiles are never changed by DevMon.

**"I clicked a bad link".** A button on the Security card: runs the full scan, then shows the steps in order, with what the scan found filled in: (1) passwords, two-factor sign-in, sign out other sessions — from another device; (2) remove what was found; (3) if you typed your Mac password into something the link opened, or ran a command it gave you, assume saved passwords were taken: change them all, consider reinstalling macOS; (4) updates and protection (step 5's results); (5) scan again in a few days.

**Non-goals.** Virus signatures, real-time protection, changing browser or system settings, Safari/Firefox extensions (named as not checked).
