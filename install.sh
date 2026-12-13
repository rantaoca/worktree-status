#!/bin/sh
# Install Worktree Bar into SwiftBar's plugin folder (a symlink, so edits to
# the code take effect without copying), add its permission-prompt hooks to
# ~/.claude/settings.json (backed up first), and write a default config if
# none exists. `./install.sh --uninstall` removes the symlink, the hooks,
# the config and the state.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
node=/opt/homebrew/bin/node   # Homebrew's stable link; never a versioned Cellar path
config_dir="$HOME/.config/worktree-bar"
state_dir="$HOME/.local/state/worktree-bar"

plugin_dir=$(defaults read com.ameba.SwiftBar PluginDirectory 2>/dev/null || true)

if [ "${1:-}" = "--uninstall" ]; then
  [ -x "$node" ] && "$node" "$here/hooks/settings.js" uninstall
  if [ -n "$plugin_dir" ] && [ -L "$plugin_dir/worktree-bar.js" ]; then
    rm "$plugin_dir/worktree-bar.js"
    echo "Removed $plugin_dir/worktree-bar.js"
  fi
  for d in "$config_dir" "$state_dir"; do
    if [ -d "$d" ]; then rm -r "$d"; echo "Removed $d"; fi
  done
  [ -n "$plugin_dir" ] && open -g "swiftbar://refreshallplugins" || true
  exit 0
fi

if [ ! -x "$node" ]; then
  echo "Node isn't at $node. Install it with: brew install node" >&2
  exit 1
fi
if [ ! -d /Applications/SwiftBar.app ]; then
  echo "SwiftBar isn't installed. Install it with: brew install --cask swiftbar" >&2
  exit 1
fi
if [ -z "$plugin_dir" ] || [ ! -d "$plugin_dir" ]; then
  echo "Open SwiftBar once and pick a plugin folder, then run this again." >&2
  exit 1
fi

chmod +x "$here/worktree-bar.js"
ln -sfn "$here/worktree-bar.js" "$plugin_dir/worktree-bar.js"
echo "Linked $plugin_dir/worktree-bar.js -> $here/worktree-bar.js"

# Hooks that tell the menu bar when a chat shows a permission prompt.
"$node" "$here/hooks/settings.js" install

"$node" -e 'if (require(process.argv[1]).writeDefaultConfig()) console.log("Wrote a default config to ~/.config/worktree-bar/config.json")' "$here/lib/store.js"

open -g "swiftbar://refreshallplugins"
echo "Done. Worktree Bar should appear in the menu bar within a few seconds."
