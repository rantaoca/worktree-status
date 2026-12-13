'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { tmpdir, rm } = require('./helpers');
const { strip, add, MARKER } = require('../hooks/settings');

const HOOK = path.join(__dirname, '..', 'hooks', 'hook.js');
const SETTINGS = path.join(__dirname, '..', 'hooks', 'settings.js');

test('install adds only our entries and keeps everything else; uninstall restores', () => {
  const before = {
    model: 'x',
    hooks: { Notification: [{ hooks: [{ type: 'command', command: 'say hi' }] }], Stop: [{ hooks: [{ type: 'command', command: 'other' }] }] },
  };
  const after = add(before, '/repo/hooks/hook.js');
  assert.equal(after.model, 'x');
  assert.equal(after.hooks.Notification.length, 2);
  assert.equal(after.hooks.Notification[0].hooks[0].command, 'say hi');
  assert.ok(after.hooks.PermissionRequest[0].hooks[0].command.startsWith(MARKER));
  assert.deepEqual(after.hooks.Stop, before.hooks.Stop);
  // Installing twice doesn't duplicate.
  assert.deepEqual(add(after, '/repo/hooks/hook.js'), after);
  assert.deepEqual(strip(after), before);
  assert.deepEqual(strip({}), {});
});

test('the settings script backs up, installs and uninstalls a real file', (t) => {
  const dir = tmpdir();
  t.after(() => rm(dir));
  const file = path.join(dir, 'settings.json');
  const original = { theme: 'dark', hooks: { Notification: [{ hooks: [{ type: 'command', command: 'say hi' }] }] } };
  fs.writeFileSync(file, JSON.stringify(original));
  const env = { ...process.env, WORKTREE_BAR_CLAUDE_SETTINGS: file, WORKTREE_BAR_STATE_DIR: path.join(dir, 'state') };
  execFileSync(process.execPath, [SETTINGS, 'install'], { env });
  const installed = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(installed.hooks.PermissionRequest);
  assert.deepEqual(JSON.parse(fs.readFileSync(`${file}.bak-worktree-bar`, 'utf8')), original);
  assert.ok(fs.existsSync(path.join(dir, 'state', 'hooks', '.installed')));
  execFileSync(process.execPath, [SETTINGS, 'uninstall'], { env });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), original);
  assert.ok(!fs.existsSync(path.join(dir, 'state', 'hooks', '.installed')));
});

function runHook(dir, event, payload) {
  return execFileSync(process.execPath, [HOOK, event], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    env: { ...process.env, WORKTREE_BAR_STATE_DIR: dir },
    encoding: 'utf8',
  });
}

test('the hook records a permission prompt, prints nothing, and ignores junk', (t) => {
  const dir = tmpdir();
  t.after(() => rm(dir));
  const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  assert.equal(runHook(dir, 'permission', { session_id: id, tool_name: 'Bash' }), '');
  const rec = JSON.parse(fs.readFileSync(path.join(dir, 'hooks', `${id}.json`), 'utf8'));
  assert.equal(rec.state, 'waiting');
  assert.equal(rec.tool, 'Bash');
  // Other notifications don't count; bad input and bad ids write nothing.
  runHook(dir, 'notify', { session_id: 'other', notification_type: 'idle_prompt' });
  runHook(dir, 'permission', '{not json');
  runHook(dir, 'permission', { session_id: '../../etc' });
  assert.deepEqual(fs.readdirSync(path.join(dir, 'hooks')), [`${id}.json`]);
  runHook(dir, 'notify', { session_id: 'other', notification_type: 'permission_prompt' });
  assert.ok(fs.existsSync(path.join(dir, 'hooks', 'other.json')));
});
