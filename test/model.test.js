'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildModel, chatActivity, isTalking, STUCK_MS, WAIT_MS } = require('../lib/model');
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
/** A worktree; its repo is /r/<repoName> unless repoPath is given. */
function wt(path, level, over = {}) {
  const repoName = over.repoName || 'app';
  return {
    path, repoName, repoPath: over.repoPath || (over.isMain ? path : `/r/${repoName}`), isMain: !!over.isMain,
    branch: over.branch || 'b', git: level === undefined ? null : { level, since: over.since ?? null }, devPorts: [],
  };
}
const model = (input) => buildModel({ now: NOW, talkingNowMs: WINDOW, ...input });
/** [[group label, [row labels or titles]]] */
const shape = (groups) => groups.map((g) => [g.label, g.rows.map((r) => r.label || r.title)]);

// ---- what a chat is doing ------------------------------------------------

test('working, permission and resting', () => {
  assert.equal(chatActivity(chat({ status: 'permission' }), NOW), 'permission');
  assert.equal(chatActivity(chat({ status: 'working' }), NOW), 'working');
  assert.equal(chatActivity(chat({ status: 'resting' }), NOW), 'resting');
});

test('working that is stuck for 15 minutes with nothing pending counts as resting', () => {
  const old = NOW - STUCK_MS - MIN;
  assert.equal(chatActivity(chat({ status: 'working', statusUpdatedAt: old, lastMessageAt: old, grewAt: old }), NOW), 'resting');
  // The transcript still grows: a long turn, not stuck.
  assert.equal(chatActivity(chat({ status: 'working', statusUpdatedAt: old, lastMessageAt: old, grewAt: NOW - MIN }), NOW), 'working');
  const recent = NOW - STUCK_MS + MIN;
  assert.equal(chatActivity(chat({ status: 'working', statusUpdatedAt: recent, lastMessageAt: old, grewAt: old }), NOW), 'working');
});

test('without the hook: a tool call waiting 8 s with nothing running is waiting for the user', () => {
  const at = NOW - WAIT_MS - 1000;
  const base = { status: 'working', pendingToolAt: at, grewAt: at, lastMessageAt: at, statusUpdatedAt: at };
  assert.equal(chatActivity(chat(base), NOW), 'permission');
  assert.equal(chatActivity(chat({ ...base, pendingToolAt: NOW - 2000, grewAt: NOW - 2000 }), NOW), 'working');
  // A shell started for the call: a long command, not a prompt.
  assert.equal(chatActivity(chat({ ...base, toolRunning: true }), NOW), 'working');
  // A subagent's transcript is still growing.
  assert.equal(chatActivity(chat({ ...base, grewAt: NOW - 1000 }), NOW), 'working');
  // Waiting for an hour is still waiting, never "stuck".
  const old = NOW - 2 * HOUR;
  assert.equal(chatActivity(chat({ ...base, pendingToolAt: old, grewAt: old, lastMessageAt: old, statusUpdatedAt: old }), NOW), 'permission');
  assert.equal(chatActivity(chat({ ...base, pendingToolAt: old, grewAt: old, lastMessageAt: old, statusUpdatedAt: old, toolRunning: true }), NOW), 'working');
});

test('with the hook: waiting while the prompted tool has no result', () => {
  const at = NOW - 3000;
  const ask = { name: 'mcp__x__request_access', at: at - 50 };
  const base = { status: 'working', hooksTrusted: true, hookWaitingAt: at, hookTool: ask.name, grewAt: at, lastMessageAt: at };
  assert.equal(chatActivity(chat({ ...base, pendingTools: [ask] }), NOW), 'permission');
  // Another call made at the same moment (written just after the prompt) doesn't clear it.
  const other = { name: 'update_plan', at: at + 130 };
  assert.equal(chatActivity(chat({ ...base, pendingTools: [other, ask], lastMessageAt: at + 130 }), NOW), 'permission');
  // Approved and finished, or denied: the prompted call has a result.
  assert.equal(chatActivity(chat({ ...base, pendingTools: [other] }), NOW), 'working');
  assert.equal(chatActivity(chat({ ...base, pendingTools: [] }), NOW), 'working');
  // Approved and its command is running.
  assert.equal(chatActivity(chat({ ...base, pendingTools: [ask], toolRunning: true }), NOW), 'working');
  // A later call of the same tool, long after the prompt, is a new call, not the prompted one.
  assert.equal(chatActivity(chat({ ...base, pendingTools: [{ name: ask.name, at: at + 2500 }] }), NOW), 'working');
  // The Notification hook doesn't name the tool: any call made by then counts.
  assert.equal(chatActivity(chat({ ...base, hookTool: null, pendingTools: [other] }), NOW), 'permission');
  // No prompt: a slow tool is never mistaken for one.
  assert.equal(chatActivity(chat({ status: 'working', hooksTrusted: true, pendingTools: [ask], pendingToolAt: NOW - HOUR, grewAt: NOW - HOUR, lastMessageAt: NOW - HOUR }), NOW), 'working');
  // A resting chat with an old hook stamp is resting.
  assert.equal(chatActivity(chat({ ...base, status: 'resting', pendingTools: [ask] }), NOW), 'resting');
});

test('a question Claude asks always waits for the user', () => {
  const c = chat({ status: 'working', hooksTrusted: true, pendingTool: 'AskUserQuestion', pendingToolAt: NOW - 3000 });
  assert.equal(chatActivity(c, NOW), 'permission');
  assert.equal(chatActivity({ ...c, pendingToolAt: NOW - 500 }, NOW), 'working');
});

test('talking: working, waiting, or a message inside the window', () => {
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

// ---- rows and groups -----------------------------------------------------

test('rows are grouped by project; a worktree with a talking chat shows once', () => {
  const c = chat({ cwd: '/r/app/.claude/worktrees/fix', status: 'working', name: 'Fix it' });
  const m = model({
    chats: [c],
    worktrees: [wt('/r/app', 'clean', { isMain: true, branch: 'main' }), wt('/r/app/.claude/worktrees/fix', 'dirty', { repoPath: '/r/app', since: NOW - HOUR })],
  });
  assert.deepEqual(shape(m.groups), [['app', ['fix']]]);
  assert.equal(m.groups[0].rows[0].chat.sessionId, c.sessionId);
  assert.equal(m.groups[0].rows[0].level, 'dirty');
  // The clean main checkout is quiet; it's labelled by its branch.
  assert.deepEqual(shape(m.quietGroups), [['app', ['main']]]);
});

test('an open but idle chat is not talking; its unsaved worktree still shows, resting', () => {
  const c = chat({ cwd: '/r/app', lastMessageAt: NOW - 2 * HOUR });
  const m = model({ chats: [c], worktrees: [wt('/r/app', 'unpushed', { isMain: true, since: NOW - DAY })] });
  assert.deepEqual(m.talking, []);
  const row = m.groups[0].rows[0];
  assert.equal(row.activity, 'resting');
  assert.equal(row.chat.sessionId, c.sessionId);
  assert.equal(row.title, c.name);
});

test('projects needing attention come first; inside, conflicts then oldest unsaved work', () => {
  const m = model({
    chats: [chat({ cwd: '/r/zeta', status: 'working' })],
    worktrees: [
      wt('/r/alpha/.claude/worktrees/a', 'dirty', { repoName: 'alpha', since: NOW - HOUR }),
      wt('/r/alpha/.claude/worktrees/b', 'unpushed', { repoName: 'alpha', since: NOW - DAY }),
      wt('/r/alpha/.claude/worktrees/c', 'conflict', { repoName: 'alpha', since: NOW - MIN }),
      wt('/r/beta/.claude/worktrees/d', 'unpushed', { repoName: 'beta', since: NOW - 2 * DAY }),
      wt('/r/zeta', 'clean', { repoName: 'zeta', isMain: true, branch: 'main' }),
      wt('/r/quiet', 'clean', { repoName: 'quiet', isMain: true, branch: 'main' }),
      wt('/r/unknown', undefined, { repoName: 'unknown', isMain: true, branch: 'main' }),
    ],
  });
  assert.deepEqual(shape(m.groups), [['zeta', ['main']], ['alpha', ['c', 'b', 'a']], ['beta', ['d']]]);
  assert.deepEqual(shape(m.quietGroups), [['quiet', ['main']], ['unknown', ['main']]]);
  assert.deepEqual(m.bar, { spinning: true, permission: false, count: 4, level: 'conflict' });
});

test('menu bar: the mascot, with ! (and a hop) over the spinner; no git count', () => {
  const m = model({
    chats: [chat({ cwd: '/r/a', status: 'working' }), chat({ cwd: '/r/b', status: 'permission' })],
    worktrees: [wt('/r/a', 'clean', { isMain: true }), wt('/r/b', 'clean', { isMain: true }), wt('/r/c', 'dirty', { isMain: true, since: NOW - HOUR })],
  });
  assert.equal(m.bar.permission, true);
  assert.equal(m.groups[0].rows[0].activity, 'permission');
  const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '').split(' | ')[0];
  assert.equal(strip(renderBar(m.bar, 0)), '!');
  assert.equal(strip(renderBar({ ...m.bar, permission: false }, 0)), '⠋');
  assert.equal(strip(renderBar({ spinning: false, permission: false, count: 0, level: null })), '');
  const img = (s) => /image=(\S+)/.exec(s)[1];
  assert.notEqual(img(renderBar(m.bar, 0)), img(renderBar(m.bar, 2)));
  assert.equal(img(renderBar({ ...m.bar, permission: false }, 0)), img(renderBar({ ...m.bar, permission: false }, 2)));
  // Six frames: frames 4-6 are white versions of 1-3's heights, and the loop repeats.
  const mascot = require('../lib/mascot');
  assert.equal(mascot.HOP.length, 6);
  assert.deepEqual(mascot.HOP.map((f) => f.body), ['color', 'color', 'color', 'white', 'white', 'white']);
  assert.notEqual(mascot.hop(2), mascot.hop(3)); // same height, white
  assert.equal(mascot.hop(0), mascot.still());
  assert.equal(mascot.hop(6), mascot.hop(0));
});

test('chats outside any repo are grouped by their folder', () => {
  const m = model({
    chats: [chat({ cwd: '/u/Documents', status: 'working', name: 'Plan' }), chat({ cwd: '/u/Notes', lastMessageAt: NOW - DAY, name: 'Old' })],
    worktrees: [],
  });
  assert.deepEqual(shape(m.groups), [['Documents', ['Plan']]]);
  assert.equal(m.groups[0].rows[0].level, null);
  assert.deepEqual(shape(m.quietGroups), [['Notes', ['Old']]]);
});

test('two chats working in one linked worktree are flagged; not in the main checkout', () => {
  const m = model({
    chats: [
      chat({ cwd: '/r/app/.claude/worktrees/fix', status: 'working' }),
      chat({ cwd: '/r/app/.claude/worktrees/fix/src', status: 'working' }),
      chat({ cwd: '/r/app', status: 'working' }),
      chat({ cwd: '/r/app', status: 'working' }),
    ],
    worktrees: [wt('/r/app', 'clean', { isMain: true, branch: 'main' }), wt('/r/app/.claude/worktrees/fix', 'clean', { repoPath: '/r/app' })],
  });
  const rows = m.groups[0].rows;
  assert.equal(rows.length, 4);
  assert.ok(rows.filter((r) => r.label === 'fix').every((r) => r.workingHere === 2 && r.otherChats.length === 1));
  assert.ok(rows.filter((r) => r.label === 'main').every((r) => r.workingHere === 0));
});

test('projects with the same name get their parent folder added', () => {
  const m = model({
    worktrees: [
      wt('/home/work/my-repo', 'clean', { isMain: true, repoName: 'my-repo' }),
      wt('/tmp/my-repo', 'clean', { isMain: true, repoName: 'my-repo' }),
      wt('/x/solo', 'clean', { isMain: true, repoName: 'solo' }),
    ],
  });
  assert.deepEqual(m.quietGroups.map((g) => g.label).sort(), ['solo', 'tmp/my-repo', 'work/my-repo']);
});

test('closed chats are remembered for their worktree; live ones win', () => {
  const closed = { sessionId: uuid(), hostSessionId: 'local_x', name: 'old chat', cwd: '/r/a', lastSeenAt: NOW - DAY, lastMessageAt: NOW - DAY };
  let m = model({ remembered: [closed], worktrees: [wt('/r/a', 'dirty', { isMain: true, since: NOW - DAY })] });
  assert.equal(m.notSaved[0].chat.sessionId, closed.sessionId);
  assert.equal(m.notSaved[0].activity, null);
  assert.equal(m.notSaved[0].title, 'old chat');
  const live = chat({ cwd: '/r/a', lastMessageAt: NOW - 2 * HOUR });
  m = model({ chats: [live], remembered: [closed], worktrees: [wt('/r/a', 'dirty', { isMain: true, since: NOW - DAY })] });
  assert.equal(m.notSaved[0].chat.sessionId, live.sessionId);
  assert.deepEqual(m.notSaved[0].otherChats.map((c) => c.sessionId), [closed.sessionId]);
  m = model({ chats: [live], remembered: [{ ...closed, sessionId: live.sessionId }], worktrees: [wt('/r/a', 'clean', { isMain: true })] });
  assert.deepEqual(m.quiet[0].otherChats, []);
});

test('with no chat ever seen, a worktree row shows the repo name', () => {
  const m = model({ worktrees: [wt('/r/app/.claude/worktrees/copy', 'unpushed', { repoName: 'other-repo', since: NOW - 5 * HOUR })] });
  assert.equal(m.notSaved[0].title, 'other-repo');
  assert.equal(m.notSaved[0].since, NOW - 5 * HOUR);
});

// ---- hiding --------------------------------------------------------------

test('a hidden chat leaves the rows and the menu bar, and is listed to unhide', () => {
  const waiting = chat({ cwd: '/u/Documents', status: 'permission', name: 'Noisy' });
  const other = chat({ cwd: '/r/app', status: 'working', name: 'Real work' });
  const closed = { sessionId: uuid(), name: 'Gone', cwd: '/r/app', lastSeenAt: NOW - DAY, lastMessageAt: NOW - DAY };
  const m = model({
    chats: [waiting, other],
    remembered: [closed],
    worktrees: [wt('/r/app', 'dirty', { isMain: true, since: NOW - HOUR })],
    hidden: [waiting.sessionId, closed.sessionId],
  });
  assert.equal(m.bar.permission, false);
  assert.equal(m.bar.spinning, true);
  const all = [...m.groups, ...m.quietGroups].flatMap((g) => g.rows);
  assert.ok(all.every((r) => r.chat?.sessionId !== waiting.sessionId));
  assert.ok(all.every((r) => !r.otherChats.some((c) => c.sessionId === closed.sessionId)));
  assert.deepEqual(m.hiddenChats.map((c) => c.name), ['Noisy', 'Gone']);
  // Hiding a chat doesn't hide its worktree's git state.
  const h = model({ chats: [other], worktrees: [wt('/r/app', 'dirty', { isMain: true, since: NOW - HOUR })], hidden: [other.sessionId] });
  assert.equal(h.groups[0].rows[0].level, 'dirty');
  assert.equal(h.groups[0].rows[0].chat, null);
});
