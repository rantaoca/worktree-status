// Adds or removes Worktree Bar's hook entries in ~/.claude/settings.json.
// Only entries whose command carries the WORKTREE_BAR_HOOK=1 marker are ever
// touched; everything else in the file is kept. The first install saves a
// backup next to it (settings.json.bak-worktree-bar).
//
//   node hooks/settings.js install    node hooks/settings.js uninstall
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MARKER = 'WORKTREE_BAR_HOOK=1';
const NODE = '/opt/homebrew/bin/node'; // Homebrew's stable link, never a versioned path

const STATE_DIR = process.env.WORKTREE_BAR_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'worktree-bar');
// Chats started after this time are covered by the hook.
const INSTALLED = path.join(STATE_DIR, 'hooks', '.installed');

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function ours(entry) {
  return Array.isArray(entry?.hooks) && entry.hooks.some((h) => typeof h?.command === 'string' && h.command.includes(MARKER));
}

/** Settings without our entries (events left empty are removed). */
function strip(settings) {
  const s = { ...settings };
  if (!s.hooks || typeof s.hooks !== 'object') return s;
  const hooks = {};
  for (const [event, entries] of Object.entries(s.hooks)) {
    const kept = Array.isArray(entries) ? entries.filter((e) => !ours(e)) : entries;
    if (!Array.isArray(kept) || kept.length) hooks[event] = kept;
  }
  s.hooks = hooks;
  if (!Object.keys(hooks).length) delete s.hooks;
  return s;
}

/** Settings with our entries added (after removing any old ones). */
function add(settings, hookScript) {
  const s = strip(settings);
  const cmd = (evt) => `${MARKER} ${shq(NODE)} ${shq(hookScript)} ${evt}`;
  s.hooks = { ...(s.hooks || {}) };
  const push = (event, entry) => { s.hooks[event] = [...(s.hooks[event] || []), entry]; };
  push('PermissionRequest', { matcher: '*', hooks: [{ type: 'command', command: cmd('permission'), timeout: 5 }] });
  push('Notification', { hooks: [{ type: 'command', command: cmd('notify'), timeout: 5 }] });
  return s;
}

function main() {
  const action = process.argv[2];
  const file = process.env.WORKTREE_BAR_CLAUDE_SETTINGS || path.join(os.homedir(), '.claude', 'settings.json');
  let settings = {};
  if (fs.existsSync(file)) {
    try {
      settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      console.error(`${file} isn't valid JSON; leaving it alone.`);
      process.exit(1);
    }
  }
  let next;
  if (action === 'install') {
    const backup = `${file}.bak-worktree-bar`;
    if (fs.existsSync(file) && !fs.existsSync(backup)) fs.copyFileSync(file, backup);
    next = add(settings, path.join(__dirname, 'hook.js'));
    if (!fs.existsSync(INSTALLED)) {
      fs.mkdirSync(path.dirname(INSTALLED), { recursive: true });
      fs.writeFileSync(INSTALLED, JSON.stringify({ at: Date.now() }) + '\n');
    }
  } else if (action === 'uninstall') {
    fs.rmSync(INSTALLED, { force: true });
    if (!fs.existsSync(file)) return;
    next = strip(settings);
  } else {
    console.error('usage: settings.js install|uninstall');
    process.exit(2);
  }
  if (JSON.stringify(next) === JSON.stringify(settings)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.worktree-bar.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  fs.renameSync(tmp, file);
  console.log(`${action === 'install' ? 'Added' : 'Removed'} Worktree Bar hooks in ${file}`);
}

if (require.main === module) main();

module.exports = { MARKER, strip, add };
