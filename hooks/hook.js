// Worktree Bar's Claude Code hook. Runs on PermissionRequest (and on a
// Notification whose type is permission_prompt) and records that the chat is
// waiting for the user, in ~/.local/state/worktree-bar/hooks/<session>.json.
// Nothing else: it prints nothing (so it never answers the prompt), never
// fails, and finishes fast. Clearing needs no hook: approving, denying,
// interrupting or a new prompt all add a line to the chat's transcript, which
// the menu bar compares with this file's time.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIR = path.join(process.env.WORKTREE_BAR_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'worktree-bar'), 'hooks');
const event = process.argv[2] || '';

function done() { process.exit(0); }
setTimeout(done, 2000).unref();

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; if (input.length > 1e6) done(); });
process.stdin.on('error', done);
process.stdin.on('end', () => {
  try {
    const p = JSON.parse(input);
    const id = typeof p.session_id === 'string' ? p.session_id : '';
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(id)) return done();
    if (event === 'notify' && p.notification_type !== 'permission_prompt') return done();
    fs.mkdirSync(DIR, { recursive: true });
    const file = path.join(DIR, `${id}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({
      state: 'waiting',
      event,
      tool: typeof p.tool_name === 'string' ? p.tool_name.slice(0, 100) : null,
      ts: Date.now(),
    }));
    fs.renameSync(tmp, file);
  } catch {}
  done();
});
