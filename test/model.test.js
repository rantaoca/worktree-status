'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildModel, chatActivity, isTalking, STUCK_MS } = require('../lib/model');
const { renderBar } = require('../lib/render');
const { longestContaining, MIN, HOUR, DAY } = require('../lib/util');

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
const WINDOW = 30 * MIN;

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
function chat(over = {}) {
  return {
    sessionId: uuid(), hostSessionId: null, pid: 1000 + n, entrypoint: 'app', name: `chat ${n}`,
    cwd: '/r/app', status: 'resting', statusUpdatedAt: NOW - MIN, lastMessageAt: NOW - MIN, grewAt: NOW - MIN,
    ...over,
  };
}
function wt(path, level, over = {}) {
  return {
    path, repoName: over.repoName || 'app', isMain: !!over.isMain, branch: over.branch || 'b',
    git: level === undefined ? null : { level, since: over.since ?? null }, devPorts: [],
  };
}
const model = (input) => buildModel({ now: NOW, talkingNowMs: WINDOW, ...input });

test('working, permission and resting', () => {
  assert.equal(chatActivity(chat({ status: 'permission' }), NOW), 'permission');
  assert.equal(chatActivity(chat({ status: 'working' }), NOW), 'working');
  assert.equal(chatActivity(chat({ status: 'resting' }), NOW), 'resting');
});

test('working that is stuck for 15 minutes with no transcript growth counts as resting', () => {
  const old = NOW - STUCK_MS - MIN;
  assert.equal(chatActivity(chat({ status: 'working', statusUpdatedAt: old, lastMessageAt: old, grewAt: old }), NOW), 'resting');
  // The transcript still grows: a long turn, not stuck.
  assert.equal(chatActivity(chat({ status: 'working', statusUpdatedAt: old, lastMessageAt: old, grewAt: NOW - MIN }), NOW), 'working');
  // Just under the cap.
  const recent = NOW - STUCK_MS + MIN;
  assert.equal(chatActivity(chat({ status: 'working', statusUpdatedAt: recent, lastMessageAt: old, grewAt: old }), NOW), 'working');
});

test('talking now: working, permission, or a message inside the window', () => {
  assert.equal(isTalking('working', null, NOW, WINDOW), true);
  assert.equal(isTalking('permission', null, NOW, WINDOW), true);
  assert.equal(isTalking('resting', NOW - WINDOW, NOW, WINDOW), true);
  assert.equal(isTalking('resting', NOW - WINDOW - 1, NOW, WINDOW), false);
  assert.equal(isTalking('resting', null, NOW, WINDOW), false);
});

test('a chat folder maps to the deepest worktree containing it', () => {
  const wts = ['/r/app', '/r/app/.claude/worktrees/fix', '/r/app-two'];
  assert.equal(longestContaining('/r/app/src', wts), '/r/app');
  assert.equal(longestContaining('/r/app/.claude/worktrees/fix/src', wts), '/r/app/.claude/worktrees/fix');
  assert.equal(longestContaining('/r/app-two/x', wts), '/r/app-two');
  assert.equal(longestContaining('/r/ap', wts), null);
  assert.equal(longestContaining('/r/app', wts), '/r/app');
});

test('a worktree with a talking chat shows only under Talking now', () => {
  const m = model({
    chats: [chat({ cwd: '/r/app/.claude/worktrees/fix', status: 'working' })],
    worktrees: [wt('/r/app', 'clean', { isMain: true }), wt('/r/app/.claude/worktrees/fix', 'dirty', { since: NOW - HOUR })],
  });
  assert.equal(m.talking.length, 1);
  assert.equal(m.talking[0].level, 'dirty');
  assert.equal(m.talking[0].name, 'fix');
  assert.deepEqual(m.notSaved, []);
  assert.deepEqual(m.quiet.map((r) => r.name), ['app']);
});

test('an open but idle chat does not count as talking; its worktree row shows it resting', () => {
  const c = chat({ cwd: '/r/app', lastMessageAt: NOW - 2 * HOUR });
  const m = model({ chats: [c], worktrees: [wt('/r/app', 'unpushed', { isMain: true, since: NOW - DAY })] });
  assert.deepEqual(m.talking, []);
  assert.equal(m.notSaved.length, 1);
  assert.equal(m.notSaved[0].activity, 'resting');
  assert.equal(m.notSaved[0].chat.sessionId, c.sessionId);
  assert.equal(m.notSaved[0].title, c.name);
});

test('not saved: conflicts first, then oldest unsaved work first', () => {
  const m = model({
    worktrees: [
      wt('/r/a', 'dirty', { since: NOW - HOUR }),
      wt('/r/b', 'unpushed', { since: NOW - DAY }),
      wt('/r/c', 'conflict', { since: NOW - MIN }),
      wt('/r/d', 'clean'),
      wt('/r/e', undefined),
    ],
  });
  assert.deepEqual(m.notSaved.map((r) => r.name), ['c', 'b', 'a']);
  assert.deepEqual(m.quiet.map((r) => r.name), ['d', 'e']);
  assert.deepEqual(m.bar, { spinning: false, permission: false, count: 3, level: 'conflict' });
});

test('menu bar summary: the most urgent symbol, permission never hidden behind working', () => {
  const m = model({
    chats: [chat({ cwd: '/r/a', status: 'working' }), chat({ cwd: '/r/b', status: 'permission' })],
    worktrees: [wt('/r/a', 'clean'), wt('/r/b', 'clean'), wt('/r/c', 'unpushed', { since: NOW - HOUR }), wt('/r/d', 'dirty', { since: NOW - HOUR })],
  });
  assert.deepEqual(m.bar, { spinning: true, permission: true, count: 2, level: 'dirty' });
  assert.deepEqual(m.talking.map((r) => r.activity), ['permission', 'working']);
  const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '').split(' | ')[0];
  // Permission wins over the spinner; the git count is not in the menu bar.
  assert.equal(strip(renderBar(m.bar, 0)), '!');
  assert.equal(strip(renderBar({ ...m.bar, permission: false }, 0)), '⠋');
  assert.equal(strip(renderBar({ spinning: false, permission: false, count: 0, level: null })), '');
  // The mascot hops only while a chat needs the user.
  const img = (s) => /image=(\S+)/.exec(s)[1];
  assert.notEqual(img(renderBar(m.bar, 0)), img(renderBar(m.bar, 2)));
  assert.equal(img(renderBar({ ...m.bar, permission: false }, 0)), img(renderBar({ ...m.bar, permission: false }, 2)));
});

test('chats outside any repo: talking ones get no git symbol, idle ones go to Quiet', () => {
  const m = model({
    chats: [chat({ cwd: '/elsewhere/one', status: 'working' }), chat({ cwd: '/elsewhere/two', lastMessageAt: NOW - DAY })],
    worktrees: [],
  });
  assert.equal(m.talking.length, 1);
  assert.equal(m.talking[0].level, null);
  assert.equal(m.talking[0].name, 'one');
  assert.deepEqual(m.quiet.map((r) => r.name), ['two']);
});

test('two chats working in one linked worktree are flagged; not in the main checkout', () => {
  const m = model({
    chats: [
      chat({ cwd: '/r/app/.claude/worktrees/fix', status: 'working' }),
      chat({ cwd: '/r/app/.claude/worktrees/fix/src', status: 'working' }),
      chat({ cwd: '/r/app', status: 'working' }),
      chat({ cwd: '/r/app', status: 'working' }),
    ],
    worktrees: [wt('/r/app', 'clean', { isMain: true }), wt('/r/app/.claude/worktrees/fix', 'clean')],
  });
  const fix = m.talking.filter((r) => r.name === 'fix');
  assert.equal(fix.length, 2);
  assert.ok(fix.every((r) => r.workingHere === 2 && r.otherChats.length === 1));
  assert.ok(m.talking.filter((r) => r.name === 'app').every((r) => r.workingHere === 0));
});

test('same-named checkouts get their parent folder added', () => {
  const m = model({
    worktrees: [
      wt('/home/work/my-repo', 'clean', { isMain: true, repoName: 'my-repo' }),
      wt('/tmp/my-repo', 'clean', { isMain: true, repoName: 'my-repo' }),
      wt('/x/alpha/.claude/worktrees/fix', 'clean', { repoName: 'alpha' }),
      wt('/x/beta/.claude/worktrees/fix', 'clean', { repoName: 'beta' }),
      wt('/x/solo', 'clean'),
    ],
  });
  assert.deepEqual(m.quiet.map((r) => r.name).sort(), ['alpha/fix', 'beta/fix', 'solo', 'tmp/my-repo', 'work/my-repo']);
});

test('closed chats are remembered for their worktree; live ones win', () => {
  const closed = { sessionId: uuid(), hostSessionId: 'local_x', entrypoint: 'cli', name: 'old chat', cwd: '/r/a', lastSeenAt: NOW - DAY, lastMessageAt: NOW - DAY };
  let m = model({ remembered: [closed], worktrees: [wt('/r/a', 'dirty', { since: NOW - DAY })] });
  assert.equal(m.notSaved[0].chat.sessionId, closed.sessionId);
  assert.equal(m.notSaved[0].activity, null);
  assert.equal(m.notSaved[0].title, 'old chat');
  const live = chat({ cwd: '/r/a', lastMessageAt: NOW - 2 * HOUR });
  m = model({ chats: [live], remembered: [closed], worktrees: [wt('/r/a', 'dirty', { since: NOW - DAY })] });
  assert.equal(m.notSaved[0].chat.sessionId, live.sessionId);
  assert.deepEqual(m.notSaved[0].otherChats.map((c) => c.sessionId), [closed.sessionId]);
  // A remembered entry for a chat that is live again is ignored.
  m = model({ chats: [live], remembered: [{ ...closed, sessionId: live.sessionId }], worktrees: [wt('/r/a', 'clean')] });
  assert.deepEqual(m.quiet[0].otherChats, []);
});

test('with no chat ever seen, a worktree row shows the repo name', () => {
  const m = model({ worktrees: [wt('/r/app/.claude/worktrees/copy', 'unpushed', { repoName: 'other-repo', since: NOW - 5 * HOUR })] });
  assert.equal(m.notSaved[0].title, 'other-repo');
  assert.equal(m.notSaved[0].since, NOW - 5 * HOUR);
});

test('a busy chat whose tool call waits 8 s with nothing running is waiting for the user', () => {
  const { WAIT_MS } = require('../lib/model');
  const at = NOW - WAIT_MS - 1000;
  const base = { status: 'working', pendingToolAt: at, grewAt: at, lastMessageAt: at, statusUpdatedAt: at };
  assert.equal(chatActivity(chat(base), NOW), 'permission');
  // Not yet 8 s.
  assert.equal(chatActivity(chat({ ...base, pendingToolAt: NOW - 2000, grewAt: NOW - 2000 }), NOW), 'working');
  // A shell started for the call: a long command, not a prompt.
  assert.equal(chatActivity(chat({ ...base, toolRunning: true }), NOW), 'working');
  // A subagent's transcript is still growing.
  assert.equal(chatActivity(chat({ ...base, grewAt: NOW - 1000 }), NOW), 'working');
  // Waiting for an hour is still waiting, never "stuck".
  const old = NOW - 2 * HOUR;
  assert.equal(chatActivity(chat({ ...base, pendingToolAt: old, grewAt: old, lastMessageAt: old, statusUpdatedAt: old }), NOW), 'permission');
  // A long command still running after 15 minutes is still working.
  assert.equal(chatActivity(chat({ ...base, pendingToolAt: old, grewAt: old, lastMessageAt: old, statusUpdatedAt: old, toolRunning: true }), NOW), 'working');
});
