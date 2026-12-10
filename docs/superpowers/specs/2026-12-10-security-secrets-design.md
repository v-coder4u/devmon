# Security, step 4: exposed secrets

## Why
A key in a committed file, a `.env` git will happily commit, a private key other users can read, a token pasted into a shell: each is how a leak starts. Step 4 finds them on the person's own Mac and fixes what can be fixed in one click.

## Decided with the user
| Where | What | Level |
|---|---|---|
| Git projects: files git tracks | AWS, GitHub, Slack, Stripe live, Google, OpenAI and Anthropic keys and tokens; private key blocks | high |
| Git projects | `.env` files git isn't ignoring (not `.env.example`) | medium |
| Project `.env` files; `~/.ssh` private keys and the folder; `~/.aws/credentials`; `~/.netrc`; `~/.npmrc` with a token; `~/.git-credentials`; `~/.pgpass` | Readable by other users | medium |
| Shell history (`~/.zsh_history`, `~/.bash_history`, fish) | A key or token | medium |

- Actions:
  - **Fix permissions** (`chmod 600`, or `700` for `~/.ssh`).
  - **Add to `.gitignore`** (asks first).
  - **Show in Finder.**
  - **Trust.**
  - A committed key can't be fixed locally: the card says to replace it, and links to the provider's key page.
- Secrets are shown only masked (`AKIA…3F7Q`). They are never stored and never sent anywhere.
- Runs on demand, with its own Scan button (it reads more than the other scans).
- Looks in git projects up to 4 folders deep under home, or under a folder set in Settings (`secretsRoot`). It skips `Library`, `node_modules`, hidden folders and the Trash. It reads only files git tracks, under 1 MB and not binary.
- Not covered: git history, cloud accounts.

## My calls
- **Placeholders are skipped.** That covers anything containing `EXAMPLE`, `XXXX`, `your_`, `<`, or a run of the same character (`AKIAIOSFODNN7EXAMPLE` is AWS's own documentation key).
- **A `.env` that git tracks** gets a medium "git tracks it" finding. The fix shown is the command `git rm --cached <file>` plus Add to `.gitignore`. DevMon doesn't run git commands that change the index.
- **Add to `.gitignore`** appends `/<path from the repo root>` to the repo root's `.gitignore`, creating the file if needed, with a `# added by DevMon` comment line.
- **Shell history** gets advice only ("delete that line, then replace the key"). Shells rewrite their history file on exit, so editing it from outside is unreliable.
- **One finding per file** for keys: the first line it's on, the number of keys found, and their kinds.
- **Limits:** at most 50,000 tracked files per scan. The scan yields to the server every 200 files, and the card notes it if it hit the cap.
- **Trust ids** are `sha1(file + kind + masked keys or mode)`, so a new key in the same file is flagged again.
