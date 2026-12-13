# Worktree Bar

A macOS menu bar item, built on [SwiftBar](https://github.com/swiftbar/SwiftBar),
that answers two questions at a glance:

1. **Which Claude chats am I talking to right now**, and is one waiting for me?
2. **Which git worktrees hold work that isn't safe yet** (uncommitted or not
   pushed), even when no chat is open there?

It works with any git repo. It reads Claude's files and runs read-only git
commands; it never writes to `~/.claude` or changes a repo, except `git fetch`
(which you can turn off). Nothing leaves your Mac except those fetches.

For now it follows **Claude desktop app chats only**; terminal chats are ignored.

## The menu bar

| You see | Meaning |
| --- | --- |
| the mascot alone | nothing is working and nothing is waiting for you |
| the mascot and a spinner | a chat is working |
| the mascot hopping, and a red `!` | a chat is waiting for you (a permission prompt or a question) |

## The dropdown

- **Talking now:** chats that are working, waiting for you, or had a message in
  the last 30 minutes (a setting).
- **Not saved:** worktrees with unsafe work and no chat talking there, conflicts
  first, then the oldest unsaved work first.
- **Quiet ▸:** everything else, so nothing disappears.

Each row: `[what Claude is doing]  [worktree]  [chat title]  [git state]`.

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

## Install

```sh
brew install --cask swiftbar
```

Open SwiftBar once, pick a plugin folder and turn on its launch at login. Then:

```sh
./install.sh
```

This symlinks `worktree-bar.js` into SwiftBar's plugin folder (so edits to the
code take effect without copying) and writes a default config. It needs Node at
`/opt/homebrew/bin/node` (`brew install node`).

## Uninstall

```sh
./install.sh --uninstall
```

This removes the symlink, `~/.config/worktree-bar/` and `~/.local/state/worktree-bar/`.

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

- **"Waiting for you" is inferred.** The desktop app doesn't record permission
  prompts in the session file; the chat just stays busy. A busy chat counts as
  waiting when its last tool call has had no result for 8 seconds, its
  transcripts haven't grown, and no shell command was started for the call. A
  slow tool that runs no shell (a long web fetch or MCP call) can show `!` briefly.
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
