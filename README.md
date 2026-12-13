# Worktree Bar

A macOS menu bar item, built on [SwiftBar](https://github.com/swiftbar/SwiftBar),
that answers two questions at a glance:

1. **Which Claude chats am I talking to right now**, and is one waiting for me?
2. **Which git worktrees hold work that isn't safe yet** (uncommitted or not
   pushed), even when no chat is open there?

It works with any git repo. It reads Claude's files and runs read-only git
commands; it never changes a repo, except `git fetch` (which you can turn off).
Nothing leaves your Mac except those fetches. The one change it makes to
`~/.claude` is at install: two hook entries (see below).

For now it follows **Claude desktop app chats only**; terminal chats are ignored.

## The menu bar

| You see | Meaning |
| --- | --- |
| the mascot alone | nothing is working and nothing is waiting for you |
| the mascot and a spinner | a chat is working |
| the mascot hopping, and a red `!` | a chat is waiting for you (a permission prompt or a question) |

## The dropdown

Rows are grouped by project: one header per repo (or per folder, for a chat
outside any repo), with that project's chats and worktrees under it. Projects
with a chat waiting for you come first, then working ones, then ones with
unsaved work. A row shows if its chat is working, waiting for you or had a
message in the last 30 minutes (a setting), or if its worktree has unsaved
work. Everything else is under **Quiet ▸**, grouped the same way.

Each row: `[what Claude is doing]  [worktree]  [chat title]  [git state]`. The
worktree is its folder name, or the branch for the repo's main checkout.

Left: `!` waiting for you · `⠿` working · `•` open but resting · nothing: no open chat.

Right (only the most urgent):

| | Meaning |
| --- | --- |
| red `▲` | conflict, or a merge, rebase, cherry-pick or revert stopped halfway |
| orange `▲` | uncommitted changes, including untracked files that aren't ignored |
| blue `○` | committed, but some commits are on no remote branch |
| green `✓` | everything committed and pushed |

Commits whose change already reached the remote base branch (cherry-picked, or
squash-merged after their branch was deleted) count as pushed.

Click a row to open its chat in the Claude app. Hover for details: what the
chat is doing, dev servers running from the worktree, branch and base branch,
how far behind the base it is, whether the work is in the base yet, the last
commit, other chats in the worktree, and Finder, Terminal, editor and copy actions.

**Hide this chat** (in a chat's hover menu) takes a chat out of the rows and the
menu bar; its worktree's git state still shows. Hidden chats are listed under
**Hidden chats ▸** at the bottom; click one to show it again.

## Install

```sh
brew install --cask swiftbar
```

Open SwiftBar once, pick a plugin folder and turn on its launch at login. Then:

```sh
./install.sh
```

This symlinks `worktree-bar.js` into SwiftBar's plugin folder (so edits to the
code take effect without copying), adds the hooks below, and writes a default
config. It needs Node at `/opt/homebrew/bin/node` (`brew install node`).

### The hooks

The desktop app doesn't record a permission prompt in its session files, so
`install.sh` adds two entries to `~/.claude/settings.json` (after saving a copy
as `settings.json.bak-worktree-bar`): a `PermissionRequest` hook, and a
`Notification` hook that acts only on permission prompts. Both run
`hooks/hook.js`, which writes the time of the prompt to
`~/.local/state/worktree-bar/hooks/<session>.json` and prints nothing, so it
never answers a prompt. The chat counts as waiting until its transcript moves
on (approved, denied, interrupted, or a new message). Your other hooks are kept;
the entries are marked `WORKTREE_BAR_HOOK=1` so uninstall removes only them.
Chats started before the hooks were installed fall back to a guess (below).

## Uninstall

```sh
./install.sh --uninstall
```

This removes the hooks from `~/.claude/settings.json`, the symlink,
`~/.config/worktree-bar/` and `~/.local/state/worktree-bar/`.

## Settings

`~/.config/worktree-bar/config.json` (Settings ▸ Open config file). All keys are
optional; see `config.example.json`.

| Key | Default | |
| --- | --- | --- |
| `talkingNowMinutes` | 30 | how recent a message keeps a chat in "Talking now" (also in Settings ▸) |
| `fetchMinutes` | 5 | `git fetch` each repo this often; 0 turns fetching off (also in Settings ▸) |
| `repos` | none | repos to watch even with no chat seen in them |
| `perRepo` | none | per repo: `base` branch to compare with, `extraBranches` to report (`on tests ✓ · staging ✗`) |
| `editor` | `$VISUAL` | command for "Open in editor", such as `code` |
| `hiddenChats` | none | session ids of hidden chats (set by Hide / unhide in the menu) |

Repos are found from the folders chats run in, plus `repos`, plus repos seen
before (kept in `~/.local/state/worktree-bar/state.json`, with the last chats of
each worktree so a closed chat can still be opened).

## How it works

One long-running Node process (a SwiftBar streamable plugin, no npm
dependencies) keeps everything in memory:

- Chats: `~/.claude/sessions/<pid>.json`, read every 2 s; a chat is open while
  its process lives. Time of the last message and the chat's folder come from the
  end of its transcript in `~/.claude/projects/`.
- Git: `git status` every 4 s for worktrees with a chat talking there, every 60 s
  for the rest, always with optional locks off (no `index.lock`) and a timeout.
- Fetch: `git fetch --no-tags origin` every 5 minutes per repo, two at a time.
- Dev servers: `lsof` every 30 s; a listening process whose folder is inside a
  worktree is that worktree's dev server.

## Known limits

- **Without the hook, "waiting for you" is a guess.** For a chat the hook
  doesn't cover (started before install), a busy chat counts as waiting when its
  last tool call has had no result for 8 seconds, its transcripts haven't grown,
  and no shell command was started for the call. A slow tool that runs no shell
  (a long web fetch or MCP call) can show `!` briefly.
- After you approve a prompt for a tool that runs no shell command, `!` stays
  until that tool finishes.
- A question Claude asks you (AskUserQuestion) shows as waiting after 2 seconds.
- It reads Claude Code's undocumented internal files and an undocumented
  `claude://` link; a Claude update may change them. It fails quietly: a row
  loses its symbol rather than showing an error.
- Opening a closed or archived desktop chat by its link is untested.
- SwiftBar 2.1.1 ignores 24-bit ANSI colours, so the menu uses basic and
  256-colour codes.
- In a repo with no remote, every commit counts as not pushed.
- Terminal chats aren't supported yet.

## Tests

```sh
npm test
```

The git tests build throwaway repos in a temp folder.
