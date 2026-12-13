'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { clean, itemText, fit, renderMenu } = require('../lib/render');
const { buildModel } = require('../lib/model');
const { encodeArg, decodeArg, formatAge, MIN, HOUR, DAY } = require('../lib/util');
const { parseLsof, portOf } = require('../lib/devservers');
const { normalizeConfig } = require('../lib/store');
const { desktopChatUrl } = require('../lib/actions');

test('text from chats and commits cannot break the SwiftBar line format', () => {
  assert.equal(clean('a | b\nc\x1b[31m'), 'a ¦ b c');
  assert.equal(itemText('--- not a separator'), '‑‑‑ not a separator');
  assert.equal(fit('abcdef', 4), 'abc…');
  assert.equal(fit('ab', 4), 'ab  ');
});

test('action arguments survive the round trip with no spaces or quotes', () => {
  const a = { path: "/Users/x/my repo/it's", n: 1 };
  const enc = encodeArg(a);
  assert.match(enc, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeArg(enc), a);
  assert.equal(decodeArg('%%%'), null);
});

test('ages read as words', () => {
  assert.equal(formatAge(10 * 1000), 'just now');
  assert.equal(formatAge(40 * MIN), '40 min');
  assert.equal(formatAge(HOUR), '1 hour');
  assert.equal(formatAge(5 * HOUR + 10 * MIN), '5 hours');
  assert.equal(formatAge(2 * DAY), '2 days');
});

test('the menu renders every row and one line per row in the dropdown', () => {
  const now = Date.now();
  const model = buildModel({
    now,
    talkingNowMs: 30 * MIN,
    chats: [{ sessionId: '00000000-0000-4000-8000-000000000001', pid: 5, entrypoint: 'cli', name: 'A title | with pipe', cwd: '/r/a', status: 'working', statusUpdatedAt: now, lastMessageAt: now }],
    worktrees: [
      { path: '/r/a', repoName: 'a', isMain: true, branch: 'main', devPorts: [5174], git: { level: 'clean', branch: 'main', base: 'origin/main', inBase: true, changed: 0, untracked: 0, conflicts: 0, unpushed: 0, extra: [] } },
      { path: '/r/b', repoName: 'b', isMain: true, branch: 'main', devPorts: [], git: { level: 'dirty', since: now - HOUR, branch: 'main', changed: 2, untracked: 1, conflicts: 0, unpushed: 0, extra: [] } },
    ],
  });
  const text = renderMenu(model, { now, frame: 0, pluginPath: '/p/worktree-bar.js', config: { talkingNowMinutes: 30, fetchMinutes: 5, editor: null } });
  const lines = text.split('\n');
  const rows = lines.filter((l) => !l.startsWith('-') && l.includes('font=Menlo'));
  assert.equal(rows.length, 2);
  assert.ok(!rows[0].split(' | ')[0].includes('|'));
  assert.ok(lines.some((l) => l.startsWith('--Dev server: localhost:5174 | href=http://localhost:5174')));
  assert.ok(lines.some((l) => l.startsWith('--3 files changed, not committed')));
  assert.ok(lines.some((l) => /^----30 minutes .*checked=true/.test(l)));
  // Every line has at most one " | " separating title and parameters.
  for (const l of lines) assert.ok(l.split(' | ').length <= 2, l);
});

test('lsof output parses into processes and ports', () => {
  const procs = parseLsof('p10\ncnode\nf20\nn*:5174\nf21\nn[::1]:5174\np11\ncclaude\nn127.0.0.1:5555\n');
  assert.deepEqual(procs.map((p) => [p.pid, p.command, p.names.map(portOf)]), [[10, 'node', [5174, 5174]], [11, 'claude', [5555]]]);
});

test('config defaults and bad values', () => {
  const c = normalizeConfig({ talkingNowMinutes: 'x', fetchMinutes: 0, repos: ['~/Documents/R', 5], perRepo: { '~/R': { base: 'dev', extraBranches: ['tests', 3] } } });
  assert.equal(c.talkingNowMinutes, 30);
  assert.equal(c.fetchMinutes, 0);
  assert.equal(c.repos.length, 1);
  assert.ok(c.repos[0].endsWith('/Documents/R'));
  const pr = Object.values(c.perRepo)[0];
  assert.deepEqual(pr, { base: 'dev', extraBranches: ['tests'] });
  assert.equal(normalizeConfig(null).fetchMinutes, 5);
});

test('desktop chat links are only made from real chat ids', () => {
  const id = 'local_11111111-2222-4333-8444-555555555555';
  assert.equal(desktopChatUrl(id), `claude://claude.ai/epitaxy/${id}`);
  assert.equal(desktopChatUrl('local_x; rm -rf'), null);
  assert.equal(desktopChatUrl(null), null);
});

test('a row shows the chat name first, then the branch (faded)', () => {
  const { rowParts, rowLine } = require('../lib/render');
  const wt = { path: '/r/app/.claude/worktrees/fix-scroll', isMain: false, branch: 'claude/fix-scroll', git: { branch: 'claude/fix-scroll' } };
  const withChat = { chat: { name: 'Chat scrolls to newest' }, worktree: wt, list: 'talking', workingHere: 0 };
  assert.deepEqual(rowParts(withChat, 0), { primary: 'Chat scrolls to newest', secondary: 'claude/fix-scroll' });
  const line = rowLine({ ...withChat, activity: 'working', level: 'dirty' }, 20, 0).replace(/\x1b\[[0-9;]*m/g, '');
  assert.ok(line.indexOf('Chat scrolls') < line.indexOf('claude/fix-scroll'));
  // No chat: the worktree folder, then the branch and how long the work has sat.
  const noChat = { chat: null, worktree: wt, list: 'notSaved', since: 0, workingHere: 0 };
  assert.deepEqual(rowParts(noChat, 2 * HOUR), { primary: 'fix-scroll', secondary: 'claude/fix-scroll · 2 hours' });
  // A chat outside any repo has no branch.
  assert.deepEqual(rowParts({ chat: { name: 'Plan' }, worktree: null, path: '/u/Documents', workingHere: 0 }, 0), { primary: 'Plan', secondary: '' });
});
