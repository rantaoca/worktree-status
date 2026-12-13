'use strict';
// Pure logic: what each chat is doing, which rows show, how they're grouped
// by project and sorted, and the menu bar summary. No I/O here, so it can be
// tested with plain objects.

const path = require('node:path');
const { longestContaining, MIN } = require('./util');
const { levelRank } = require('./git');

const STUCK_MS = 15 * MIN;
const WAIT_MS = 8 * 1000;
const QUESTION_MS = 2 * 1000;
const UNSAVED = new Set(['conflict', 'dirty', 'unpushed']);

/**
 * What a live chat is doing: permission (waiting for the user), working or
 * resting.
 *
 * The desktop app doesn't record a permission prompt in the session file: the
 * chat stays "busy". Two ways to tell:
 * - Hook (exact): Worktree Bar's PermissionRequest hook stamps the time a
 *   prompt appeared and the tool it's for (hookWaitingAt, hookTool). The chat
 *   waits while a call of that tool, made by then, still has no result in the
 *   transcript (approving and finishing, denying, interrupting or a new prompt
 *   all end it). Other calls made at the same moment don't count. Used for
 *   chats the hook covers (hooksTrusted).
 * - Guess (fallback): the last tool call has had no result for 8 s, with no
 *   transcript growth and no shell started for the call.
 * A question Claude asks (AskUserQuestion) always waits for the user.
 * "Working" with nothing pending that hasn't changed for 15 minutes counts as
 * resting (a turn interrupted without a signal can leave it stuck).
 */
function chatActivity(chat, now) {
  if (chat.status === 'permission') return 'permission';
  if (chat.status !== 'working') return 'resting';
  const grew = Math.max(chat.grewAt ?? 0, chat.lastMessageAt ?? 0);
  const pending = chat.pendingToolAt != null;
  if (pending && chat.pendingTool === 'AskUserQuestion' && now - chat.pendingToolAt >= QUESTION_MS) return 'permission';
  if (chat.hooksTrusted) {
    const at = chat.hookWaitingAt;
    const asked = (chat.pendingTools || []).some((t) =>
      (chat.hookTool == null || t.name === chat.hookTool) && (t.at == null || t.at <= at + 2000));
    if (at != null && asked && !chat.toolRunning) return 'permission';
  } else if (pending && !chat.toolRunning) {
    if (now - chat.pendingToolAt >= WAIT_MS && now - grew >= WAIT_MS) return 'permission';
    return 'working';
  }
  if (pending || chat.toolRunning) return 'working';
  const since = chat.statusUpdatedAt ?? 0;
  if (now - since > STUCK_MS && now - grew > STUCK_MS) return 'resting';
  return 'working';
}

/** A live chat is "talking" if it works, waits for the user, or had a message recently. */
function isTalking(activity, lastMessageAt, now, windowMs) {
  if (activity === 'permission' || activity === 'working') return true;
  return lastMessageAt != null && now - lastMessageAt <= windowMs;
}

const recency = (c) => (c ? c.lastMessageAt ?? c.lastSeenAt ?? c.startedAt ?? 0 : 0);

/** Lower is more urgent: what puts a row (and its project) first. */
function rowRank(r) {
  if (r.activity === 'permission') return 0;
  if (r.activity === 'working') return 1;
  if (r.level === 'conflict') return 2;
  if (r.level === 'dirty' || r.level === 'unpushed') return 3; // then oldest unsaved work first
  return 4;
}

const byUrgency = (a, b) =>
  (rowRank(a) - rowRank(b))
  || ((a.since ?? Infinity) - (b.since ?? Infinity))
  || (recency(b.chat) - recency(a.chat))
  || a.label.localeCompare(b.label);

/** The label of a row inside its project: the worktree folder, or the main checkout's branch. */
function rowLabel(r) {
  const wt = r.worktree;
  if (!wt) return '';
  if (wt.isMain) return wt.git?.branch || wt.branch || path.basename(wt.path);
  return path.basename(wt.path);
}

/**
 * Group rows by project (a repo, or the folder of a chat outside any repo).
 * Two projects with the same name get their parent folder added.
 */
function groupRows(rows) {
  const groups = new Map();
  for (const r of rows) {
    const key = r.worktree ? `repo:${r.worktree.repoPath || r.worktree.path}` : `dir:${r.path}`;
    if (!groups.has(key)) {
      const base = r.worktree ? (r.worktree.repoPath || r.worktree.path) : r.path;
      groups.set(key, { key, base, label: (r.worktree && r.repoName) || path.basename(base) || base, rows: [] });
    }
    groups.get(key).rows.push(r);
  }
  const list = [...groups.values()];
  const count = new Map();
  for (const g of list) count.set(g.label, (count.get(g.label) || 0) + 1);
  for (const g of list) {
    if (count.get(g.label) > 1) g.label = `${path.basename(path.dirname(g.base))}/${g.label}`;
    g.rows.sort(byUrgency);
    g.rank = Math.min(...g.rows.map(rowRank));
    g.recent = Math.max(...g.rows.map((r) => recency(r.chat)));
  }
  return list.sort((a, b) => (a.rank - b.rank) || (b.recent - a.recent) || a.label.localeCompare(b.label));
}

/**
 * Build the grouped rows and the menu bar summary.
 *
 * input: {
 *   now, talkingNowMs,
 *   chats: live chats [{ sessionId, hostSessionId, pid, name, cwd, status, statusUpdatedAt, lastMessageAt,
 *                        grewAt, startedAt, pendingToolAt, pendingTool, toolRunning, hooksTrusted, hookWaitingAt }],
 *   remembered: closed chats from state [{ sessionId, hostSessionId, name, cwd, lastSeenAt, lastMessageAt }],
 *   worktrees: [{ path, repoPath, repoName, isMain, branch, git: state|null, devPorts: [] }],
 *   hidden: [sessionId] — chats the user hid,
 * }
 * Returns { groups, quietGroups, hiddenChats, bar } (and the flat lists
 * talking, notSaved, quiet).
 */
function buildModel({ now, talkingNowMs, chats = [], remembered = [], worktrees = [], hidden = [] }) {
  const hiddenIds = new Set(hidden);
  const wtPaths = worktrees.map((w) => w.path);
  const wtByPath = new Map(worktrees.map((w) => [w.path, w]));
  const liveIds = new Set(chats.map((c) => c.sessionId));

  const allLive = chats.map((c) => {
    const activity = chatActivity(c, now);
    return {
      ...c,
      alive: true,
      activity,
      talking: isTalking(activity, c.lastMessageAt, now, talkingNowMs),
      worktree: c.cwd ? longestContaining(c.cwd, wtPaths) : null,
    };
  });
  const allClosed = remembered
    .filter((c) => !liveIds.has(c.sessionId))
    .map((c) => ({ ...c, alive: false, activity: null, talking: false, worktree: c.cwd ? longestContaining(c.cwd, wtPaths) : null }));

  const hiddenChats = [...allLive, ...allClosed]
    .filter((c) => hiddenIds.has(c.sessionId))
    .sort((a, b) => recency(b) - recency(a));
  const live = allLive.filter((c) => !hiddenIds.has(c.sessionId));
  const closed = allClosed.filter((c) => !hiddenIds.has(c.sessionId));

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
      since: UNSAVED.has(wt?.git?.level) ? wt.git.since ?? null : null,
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
      activity: c.activity, level: null, title: c.name || '', since: null, workingHere: 0, otherChats: [],
    });
  }

  for (const r of [...talking, ...notSaved, ...quiet]) r.label = rowLabel(r);

  let barLevel = null;
  for (const r of notSaved) if (levelRank(r.level) > levelRank(barLevel)) barLevel = r.level;

  return {
    groups: groupRows([...talking, ...notSaved]),
    quietGroups: groupRows(quiet),
    hiddenChats,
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

module.exports = { STUCK_MS, WAIT_MS, QUESTION_MS, chatActivity, isTalking, rowLabel, groupRows, buildModel };
