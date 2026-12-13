'use strict';
// Pure logic: which chats are "talking now", which worktrees are "not saved",
// how rows are named and sorted, and the menu bar summary. No I/O here, so it
// can be tested with plain objects.

const path = require('node:path');
const { longestContaining, MIN } = require('./util');
const { levelRank } = require('./git');

const STUCK_MS = 15 * MIN;
const WAIT_MS = 8 * 1000;
const UNSAVED = new Set(['conflict', 'dirty', 'unpushed']);
const ACTIVITY_RANK = { permission: 0, working: 1, resting: 2 };

/**
 * What a live chat is doing: permission (waiting for the user), working or
 * resting. The desktop app doesn't record a permission prompt: the chat stays
 * "busy". So a busy chat whose last tool call has had no result for 8 s, with
 * no transcript growth and no shell started for the call, is waiting for the
 * user (a permission prompt or a question).
 * "Working" with no tool call waiting that hasn't changed for 15 minutes
 * counts as resting (a turn interrupted without a signal can leave it stuck).
 */
function chatActivity(chat, now) {
  if (chat.status === 'permission') return 'permission';
  if (chat.status === 'working') {
    const grew = Math.max(chat.grewAt ?? 0, chat.lastMessageAt ?? 0);
    if (chat.pendingToolAt != null && !chat.toolRunning) {
      if (now - chat.pendingToolAt >= WAIT_MS && now - grew >= WAIT_MS) return 'permission';
      return 'working';
    }
    const since = chat.statusUpdatedAt ?? 0;
    if (!chat.toolRunning && now - since > STUCK_MS && now - grew > STUCK_MS) return 'resting';
    return 'working';
  }
  return 'resting';
}

/** A live chat is "talking" if it works, needs permission, or had a message recently. */
function isTalking(activity, lastMessageAt, now, windowMs) {
  if (activity === 'permission' || activity === 'working') return true;
  return lastMessageAt != null && now - lastMessageAt <= windowMs;
}

const recency = (c) => c.lastMessageAt ?? c.lastSeenAt ?? c.startedAt ?? 0;

/**
 * Give rows short unique names: the folder name, or "parent/folder" when two
 * rows would share it. For Claude's own worktrees (<repo>/.claude/worktrees/x)
 * the repo's name stands in for the parent.
 */
function assignNames(rows) {
  const groups = new Map();
  for (const r of rows) {
    const base = path.basename(r.path) || r.path;
    r.name = base;
    if (!groups.has(base)) groups.set(base, new Set());
    groups.get(base).add(r.path);
  }
  for (const r of rows) {
    if (groups.get(r.name).size < 2) continue;
    const parentDir = path.dirname(r.path);
    let parent = path.basename(parentDir);
    if (parent === 'worktrees' && path.basename(path.dirname(parentDir)) === '.claude' && r.repoName) parent = r.repoName;
    r.name = `${parent}/${r.name}`;
  }
}

/**
 * Build the three lists and the menu bar summary.
 *
 * input: {
 *   now, talkingNowMs,
 *   chats: live chats [{ sessionId, hostSessionId, pid, entrypoint, name, cwd, status, statusUpdatedAt, lastMessageAt, grewAt, startedAt }],
 *   remembered: closed chats from state [{ sessionId, hostSessionId, entrypoint, name, cwd, lastSeenAt, lastMessageAt }],
 *   worktrees: [{ path, repoName, isMain, branch, git: state|null, devPorts: [] }],
 * }
 */
function buildModel({ now, talkingNowMs, chats = [], remembered = [], worktrees = [] }) {
  const wtPaths = worktrees.map((w) => w.path);
  const wtByPath = new Map(worktrees.map((w) => [w.path, w]));
  const liveIds = new Set(chats.map((c) => c.sessionId));

  const live = chats.map((c) => {
    const activity = chatActivity(c, now);
    return {
      ...c,
      alive: true,
      activity,
      talking: isTalking(activity, c.lastMessageAt, now, talkingNowMs),
      worktree: c.cwd ? longestContaining(c.cwd, wtPaths) : null,
    };
  });
  const closed = remembered
    .filter((c) => !liveIds.has(c.sessionId))
    .map((c) => ({ ...c, alive: false, activity: null, talking: false, worktree: c.cwd ? longestContaining(c.cwd, wtPaths) : null }));

  const chatsIn = (wt) => [...live.filter((c) => c.worktree === wt), ...closed.filter((c) => c.worktree === wt)]
    .sort((a, b) => (b.alive - a.alive) || (recency(b) - recency(a)));

  const talking = [];
  const notSaved = [];
  const quiet = [];
  const talkingWts = new Set(live.filter((c) => c.talking && c.worktree).map((c) => c.worktree));

  for (const c of live.filter((x) => x.talking)) {
    const wt = c.worktree ? wtByPath.get(c.worktree) : null;
    const here = wt ? chatsIn(wt.path) : [];
    const workingHere = here.filter((x) => x.alive && (x.activity === 'working' || x.activity === 'permission')).length;
    talking.push({
      key: `chat:${c.sessionId}`,
      list: 'talking',
      path: wt ? wt.path : (c.cwd || '/'),
      repoName: wt ? wt.repoName : null,
      worktree: wt,
      chat: c,
      activity: c.activity,
      level: wt?.git?.level ?? null,
      title: c.name || (wt ? wt.repoName : ''),
      workingHere: wt && !wt.isMain ? workingHere : 0,
      otherChats: here.filter((x) => x.sessionId !== c.sessionId).slice(0, 10),
    });
  }

  for (const wt of worktrees) {
    if (talkingWts.has(wt.path)) continue;
    const here = chatsIn(wt.path);
    const chat = here[0] || null;
    const level = wt.git?.level ?? null;
    const row = {
      key: `wt:${wt.path}`,
      path: wt.path,
      repoName: wt.repoName,
      worktree: wt,
      chat,
      activity: chat && chat.alive ? chat.activity : null,
      level,
      title: chat?.name || (wt.isMain ? (wt.branch || wt.repoName) : wt.repoName),
      since: UNSAVED.has(level) ? wt.git?.since ?? null : null,
      workingHere: 0,
      otherChats: here.slice(1, 11),
    };
    if (UNSAVED.has(level)) notSaved.push({ ...row, list: 'notSaved' });
    else quiet.push({ ...row, list: 'quiet' });
  }

  // Resting chats outside any git repo.
  for (const c of live.filter((x) => !x.talking && !x.worktree)) {
    quiet.push({
      key: `chat:${c.sessionId}`, list: 'quiet', path: c.cwd || '/', repoName: null, worktree: null, chat: c,
      activity: c.activity, level: null, title: c.name || '', workingHere: 0, otherChats: [],
    });
  }

  assignNames([...talking, ...notSaved, ...quiet]);

  talking.sort((a, b) => (ACTIVITY_RANK[a.activity] - ACTIVITY_RANK[b.activity]) || (recency(b.chat) - recency(a.chat)));
  notSaved.sort((a, b) =>
    ((b.level === 'conflict') - (a.level === 'conflict'))
    || ((a.since ?? Infinity) - (b.since ?? Infinity))
    || a.name.localeCompare(b.name));
  quiet.sort((a, b) => a.name.localeCompare(b.name));

  let barLevel = null;
  for (const r of notSaved) if (levelRank(r.level) > levelRank(barLevel)) barLevel = r.level;

  return {
    talking,
    notSaved,
    quiet,
    bar: {
      spinning: live.some((c) => c.activity === 'working'),
      permission: live.some((c) => c.activity === 'permission'),
      count: notSaved.length,
      level: barLevel,
    },
  };
}

module.exports = { STUCK_MS, WAIT_MS, chatActivity, isTalking, assignNames, buildModel };
