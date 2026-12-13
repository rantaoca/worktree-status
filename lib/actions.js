'use strict';
// What menu clicks do. Each click runs the plugin once more with an action
// name and base64url-encoded arguments; nothing here changes a repo or ~/.claude.
// Only Claude desktop app chats are supported for now.

const path = require('node:path');
const { run, decodeArg } = require('./util');
const store = require('./store');

const HOST_ID = /^local_[0-9a-f-]{36}$/i;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_HIDDEN = 500;

/** Add or remove a chat from config.hiddenChats. */
function setHidden(sessionId, hide) {
  if (!SESSION_ID.test(sessionId || '')) return;
  store.updateConfig((raw) => {
    const list = Array.isArray(raw.hiddenChats) ? raw.hiddenChats.filter((x) => x !== sessionId) : [];
    if (hide) list.unshift(sessionId);
    raw.hiddenChats = list.slice(0, MAX_HIDDEN);
  });
}

const open = (...args) => run('open', args, { timeout: 10000 });

/** Desktop app chat: the epitaxy link switches the Claude window to it. */
function desktopChatUrl(hostSessionId) {
  return HOST_ID.test(hostSessionId || '') ? `claude://claude.ai/epitaxy/${hostSessionId}` : null;
}

/**
 * Open a desktop app chat: the epitaxy link switches the Claude window to it.
 * With no usable id (or if the link fails), open the app's "waiting for you" list.
 */
async function openChat(a) {
  const url = a ? desktopChatUrl(a.hostSessionId) : null;
  const res = url ? await open(url) : null;
  if (!res || res.code !== 0) await open('claude://code/needs-input');
}

async function openEditor(dir) {
  const { editor } = store.loadConfig();
  if (!editor) return;
  const shell = process.env.SHELL || '/bin/zsh';
  await run(shell, ['-lic', `${editor} "$1"`, 'worktree-bar', dir], { timeout: 15000 });
}

const SETTINGS = {
  talkingNowMinutes: [15, 30, 60],
  fetchMinutes: [0, 5],
};

async function runAction(name, encoded) {
  const a = decodeArg(encoded) || {};
  const dir = typeof a.path === 'string' && path.isAbsolute(a.path) ? a.path : null;
  switch (name) {
    case 'open-chat': return openChat(a);
    case 'open-folder': if (dir) await open(dir); return;
    case 'open-terminal': if (dir) await open('-a', 'Terminal', dir); return;
    case 'open-editor': if (dir) await openEditor(dir); return;
    case 'copy': if (typeof a.text === 'string') await run('pbcopy', [], { input: a.text, timeout: 3000 }); return;
    case 'set':
      if (SETTINGS[a.key] && SETTINGS[a.key].includes(a.value)) store.setConfigValue(a.key, a.value);
      return;
    case 'hide': return setHidden(a.sessionId, true);
    case 'unhide': return setHidden(a.sessionId, false);
    case 'open-config':
      store.writeDefaultConfig();
      await open('-t', store.CONFIG_FILE);
      return;
    default:
  }
}

module.exports = { runAction, desktopChatUrl, setHidden };
