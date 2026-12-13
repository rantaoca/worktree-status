# Worktree Bar

<img src="docs/screenshot.png" alt="Worktree Bar's menu: a chat waiting for permission under Documents, and a resting chat under worktree-bar" width="627">

A macOS menu bar item that shows which Claude desktop chats are working or
waiting for you, and which git worktrees have uncommitted or unpushed work.

## Install

```sh
brew install --cask swiftbar
```

Open SwiftBar once, pick a plugin folder and turn on launch at login. Then, from
this folder:

```sh
./install.sh
```

Needs Node at `/opt/homebrew/bin/node` (`brew install node`). To remove
everything it added: `./install.sh --uninstall`.

## What it shows

**Menu bar:** the mascot alone when nothing is going on, with a spinner while a
chat works, and hopping with a red `!` while a chat waits for you.

**Dropdown:** rows grouped by project (a repo, or the folder of a chat outside
one), most urgent first. Each row is a chat's name, then its branch, faded:

| Left | | Right | |
| --- | --- | --- | --- |
| `!` | waiting for you | red `▲` | conflict, or a merge or rebase stopped halfway |
| `⠿` | working | orange `▲` | uncommitted changes |
| `•` | open, resting | blue `○` | commits on no remote branch |
| | no open chat | green `✓` | everything pushed |

Rows that need nothing are under **Quiet ▸**. Click a row to open its chat in
the Claude app; hover for git details, dev servers and actions. **Hide this
chat** takes a chat out of the menu; **Hidden chats ▸** brings it back.

## Settings

`~/.config/worktree-bar/config.json`, all optional (see `config.example.json`):

| Key | Default | |
| --- | --- | --- |
| `talkingNowMinutes` | 30 | how long after its last message a resting chat stays out of Quiet |
| `fetchMinutes` | 5 | how often to `git fetch`; 0 turns it off |
| `repos` | | repos to watch even with no chat in them |
| `perRepo` | | per repo: `base` branch, and `extraBranches` to check (`on tests ✓`) |
| `editor` | `$VISUAL` | command for "Open in editor" |
| `hiddenChats` | | set by Hide / unhide |

The first two are also under Settings ▸ in the menu.

## How it works

A SwiftBar streamable plugin: one Node process, no dependencies.

- **Chats:** Claude's session files (`~/.claude/sessions/`) and the end of each
  chat's transcript.
- **Git:** read-only, with optional locks off, every 4 s for active worktrees and
  every 60 s for the rest. The only write is `git fetch`. Work already in the
  remote base branch (cherry-picked or squash-merged) counts as pushed.
- **Waiting for you:** the desktop app doesn't record permission prompts, so
  `install.sh` adds two hooks to `~/.claude/settings.json` (after a backup):
  `PermissionRequest`, and `Notification` for permission prompts. They only
  write a timestamp to `~/.local/state/worktree-bar/` and print nothing, so they
  never answer a prompt. Uninstall removes only these entries.
- **Dev servers:** `lsof`, every 30 s.

Nothing leaves your Mac except `git fetch`.

## Known limits

- Desktop app chats only; terminal chats are ignored.
- Chats started before the hooks were installed use a guess: a tool call with no
  result for 8 s and nothing running. A slow web or MCP call can flash `!`.
- It reads Claude Code's undocumented files and `claude://` link, which an update
  may change. Opening a closed chat from its row is untested.
- In a repo with no remote, every commit counts as not pushed.

## Tests

```sh
npm test
```
