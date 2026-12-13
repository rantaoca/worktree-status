'use strict';
// Git state per worktree. Read-only: every call runs with optional locks off
// (so `git status` never takes index.lock while a chat uses git), with no
// prompts, and with a timeout. The only writing command is `git fetch`.

const fs = require('node:fs');
const path = require('node:path');
const { run } = require('./util');

const LEVELS = ['clean', 'unpushed', 'dirty', 'conflict']; // least to most urgent
const levelRank = (l) => (l ? LEVELS.indexOf(l) : -1);

function gitEnv() {
  return {
    ...process.env,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '/usr/bin/true',
    SSH_ASKPASS: '/usr/bin/true',
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes -o ConnectTimeout=15',
    LC_ALL: 'C',
  };
}

/** Run git in `cwd`. Resolves stdout; rejects on non-zero exit or timeout. */
async function git(cwd, args, { timeout = 10000, input, allowFail = false } = {}) {
  const res = await run('git', ['--no-optional-locks', '-c', 'core.quotepath=off', ...args], {
    cwd, env: gitEnv(), timeout, input,
  });
  if (res.code !== 0 && !allowFail) {
    const err = new Error(`git ${args[0]} failed: ${res.stderr.trim().split('\n')[0]}`);
    err.code = res.code;
    throw err;
  }
  return res.code === 0 ? res.stdout : null;
}

/** The repo's common git dir for a folder, or null if it's not in a repo. */
async function commonDirOf(dir) {
  try {
    const out = await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { timeout: 5000 });
    const p = out.trim();
    return p || null;
  } catch {
    return null;
  }
}

/** Parse `git worktree list --porcelain`. Skips bare and prunable entries. */
function parseWorktreeList(text) {
  const out = [];
  let cur = null;
  const flush = () => {
    if (cur && cur.path && !cur.bare && !cur.prunable) out.push(cur);
    cur = null;
  };
  for (const line of text.split('\n')) {
    if (line === '') { flush(); continue; }
    const sp = line.indexOf(' ');
    const key = sp === -1 ? line : line.slice(0, sp);
    const val = sp === -1 ? '' : line.slice(sp + 1);
    if (key === 'worktree') {
      flush();
      cur = { path: val, head: null, branch: null, detached: false, bare: false, prunable: false, locked: false };
    } else if (cur) {
      if (key === 'HEAD') cur.head = val;
      else if (key === 'branch') cur.branch = val.replace(/^refs\/heads\//, '');
      else if (key === 'detached') cur.detached = true;
      else if (key === 'bare') cur.bare = true;
      else if (key === 'prunable') cur.prunable = true;
      else if (key === 'locked') cur.locked = true;
    }
  }
  flush();
  return out;
}

async function listWorktrees(repoDir) {
  const out = await git(repoDir, ['worktree', 'list', '--porcelain'], { timeout: 5000 });
  return parseWorktreeList(out).map((w, i) => ({ ...w, isMain: i === 0 }));
}

/**
 * Parse `git status --porcelain=v2 --branch -z`.
 * Returns { oid, branch, upstream, ahead, behind, changed: [paths], untracked: [paths], conflicts: [paths] }.
 */
function parseStatus(text) {
  const st = { oid: null, branch: null, upstream: null, ahead: 0, behind: 0, changed: [], untracked: [], conflicts: [] };
  const recs = text.split('\0');
  // Take `n` space-separated fields, then the rest (a path that may hold spaces).
  const fields = (rec, n) => {
    const parts = [];
    let pos = 0;
    for (let i = 0; i < n; i++) {
      const sp = rec.indexOf(' ', pos);
      if (sp === -1) return null;
      parts.push(rec.slice(pos, sp));
      pos = sp + 1;
    }
    parts.push(rec.slice(pos));
    return parts;
  };
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r) continue;
    if (r.startsWith('# ')) {
      const [, key, ...rest] = r.split(' ');
      const val = rest.join(' ');
      if (key === 'branch.oid') st.oid = val === '(initial)' ? null : val;
      else if (key === 'branch.head') st.branch = val === '(detached)' ? null : val;
      else if (key === 'branch.upstream') st.upstream = val;
      else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(val);
        if (m) { st.ahead = +m[1]; st.behind = +m[2]; }
      }
    } else if (r[0] === '1') {
      const f = fields(r, 8);
      if (f) st.changed.push(f[8]);
    } else if (r[0] === '2') {
      const f = fields(r, 9);
      if (f) st.changed.push(f[9]);
      i++; // the next record is the original path
    } else if (r[0] === 'u') {
      const f = fields(r, 10);
      if (f) st.conflicts.push(f[10]);
    } else if (r[0] === '?') {
      st.untracked.push(r.slice(2));
    }
  }
  return st;
}

/** Which halfway operation (merge, rebase, cherry-pick, revert) is stopped, if any. */
function stoppedOperation(gitDir) {
  const has = (n) => { try { fs.statSync(path.join(gitDir, n)); return true; } catch { return false; } };
  if (has('rebase-merge') || has('rebase-apply')) return 'rebase';
  if (has('MERGE_HEAD')) return 'merge';
  if (has('CHERRY_PICK_HEAD')) return 'cherry-pick';
  if (has('REVERT_HEAD')) return 'revert';
  return null;
}

/** The base ref to compare with, like "refs/remotes/origin/main", or null. */
async function resolveBase(dir, configured) {
  const exists = async (ref) => (await git(dir, ['rev-parse', '--verify', '-q', `${ref}^{commit}`], { allowFail: true, timeout: 5000 })) != null;
  if (configured) {
    for (const ref of [`refs/remotes/origin/${configured}`, `refs/heads/${configured}`]) {
      if (await exists(ref)) return ref;
    }
    return null;
  }
  const sym = await git(dir, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'], { allowFail: true, timeout: 5000 });
  if (sym && sym.trim()) {
    const ref = sym.trim();
    if (await exists(ref)) return ref;
  }
  for (const ref of ['refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']) {
    if (await exists(ref)) return ref;
  }
  return null;
}

/** "refs/remotes/origin/main" -> "origin/main" */
const shortRef = (ref) => (ref ? ref.replace(/^refs\/(remotes|heads)\//, '') : ref);
const isRemoteRef = (ref) => !!ref && ref.startsWith('refs/remotes/');

/** `git cherry <upstream> HEAD`: sets of commits whose change is ('-') or isn't ('+') in upstream. */
async function cherry(dir, upstream) {
  const out = await git(dir, ['cherry', upstream, 'HEAD'], { timeout: 15000 });
  const plus = new Set();
  const minus = new Set();
  for (const line of out.split('\n')) {
    if (line.startsWith('+ ')) plus.add(line.slice(2).trim());
    else if (line.startsWith('- ')) minus.add(line.slice(2).trim());
  }
  return { plus, minus };
}

/**
 * Whether the branch's whole change (since it left `upstream`) appears as one
 * commit in `upstream`: a squash merge. Uses patch ids only (read-only).
 */
async function squashMergedInto(dir, upstream) {
  const mb = await git(dir, ['merge-base', upstream, 'HEAD'], { allowFail: true, timeout: 5000 });
  if (!mb || !mb.trim()) return false;
  const base = mb.trim();
  const diff = await git(dir, ['diff', '--no-color', '--no-ext-diff', base, 'HEAD'], { timeout: 15000 });
  if (!diff.trim()) return true;
  const mine = await git(dir, ['patch-id', '--stable'], { input: diff, timeout: 15000 });
  const id = mine.trim().split(/\s+/)[0];
  if (!id) return false;
  const log = await git(dir, ['log', '-p', '--no-color', '--no-ext-diff', '--no-merges', '--max-count=300', `${base}..${upstream}`], { timeout: 20000 });
  if (!log.trim()) return false;
  const theirs = await git(dir, ['patch-id', '--stable'], { input: log, timeout: 20000 });
  return theirs.split('\n').some((l) => l.split(' ')[0] === id);
}

/**
 * Whether everything on HEAD is in `upstream`, by content: by ancestry,
 * cherry-pick (git cherry) or squash merge.
 */
async function contentIn(dir, upstream) {
  const { plus } = await cherry(dir, upstream);
  if (plus.size === 0) return { inIt: true, plus };
  return { inIt: await squashMergedInto(dir, upstream), plus };
}

/** Classify a worktree's git facts into one level. Pure. */
function classify(g) {
  if (!g) return null;
  if (g.conflicts > 0 || g.stopped) return 'conflict';
  if (g.changed + g.untracked > 0) return 'dirty';
  if (g.unpushed > 0) return 'unpushed';
  return 'clean';
}

async function oldestMtime(root, files, limit = 200) {
  let oldest = null;
  for (const f of files.slice(0, limit)) {
    try {
      const st = await fs.promises.lstat(path.join(root, f));
      if (oldest == null || st.mtimeMs < oldest) oldest = st.mtimeMs;
    } catch {}
  }
  return oldest;
}

/**
 * Full git state of one worktree. `cache` (per worktree, owned by the caller)
 * keeps the costly history checks until HEAD, the base or the remotes change.
 * opts: { base (configured name), extraBranches, remotesKey }
 */
async function worktreeState(dir, opts = {}, cache = {}) {
  const [statusText, gitDirOut] = await Promise.all([
    git(dir, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal'], { timeout: 15000 }),
    cache.gitDir ? Promise.resolve(cache.gitDir) : git(dir, ['rev-parse', '--absolute-git-dir'], { timeout: 5000 }),
  ]);
  const gitDir = String(gitDirOut).trim();
  cache.gitDir = gitDir;
  const st = parseStatus(statusText);
  const stopped = stoppedOperation(gitDir);

  const g = {
    oid: st.oid,
    branch: st.branch,
    detached: st.oid != null && st.branch == null,
    upstream: st.upstream,
    changed: st.changed.length,
    untracked: st.untracked.length,
    conflicts: st.conflicts.length,
    conflictFiles: st.conflicts.slice(0, 20),
    stopped,
    unpushed: 0,
    base: null,
    behindBase: null,
    inBase: null,
    extra: [],
    lastCommit: null,
    changedSince: null,
    unpushedSince: null,
  };

  const uncommitted = [...st.changed, ...st.untracked, ...st.conflicts];
  if (uncommitted.length) g.changedSince = await oldestMtime(dir, uncommitted);

  if (st.oid) {
    const key = [st.oid, opts.base || '', (opts.extraBranches || []).join(','), opts.remotesKey || ''].join('|');
    if (cache.histKey !== key || !cache.hist) {
      cache.hist = await historyState(dir, opts);
      cache.histKey = key;
    }
    Object.assign(g, cache.hist);
  }
  g.level = classify(g);
  const ages = [g.changedSince, g.level === 'clean' ? null : g.unpushedSince].filter((x) => x != null);
  g.since = g.level === 'clean' || !ages.length ? null : Math.min(...ages);
  return g;
}

async function historyState(dir, opts) {
  const h = { unpushed: 0, unpushedSince: null, base: null, behindBase: null, inBase: null, extra: [], lastCommit: null };

  const last = await git(dir, ['log', '-1', '--format=%ct%x00%s'], { allowFail: true, timeout: 5000 });
  if (last) {
    const [ct, ...subj] = last.replace(/\n$/, '').split('\0');
    h.lastCommit = { at: Number(ct) * 1000, subject: subj.join('\0') };
  }

  // Commits on no remote branch. Works with no upstream and in detached HEAD.
  const log = await git(dir, ['log', '--no-merges', '--format=%H %ct', '--max-count=500', 'HEAD', '--not', '--remotes'], { timeout: 15000 });
  const unpushed = log.split('\n').filter(Boolean).map((l) => {
    const [sha, ct] = l.split(' ');
    return { sha, at: Number(ct) * 1000 };
  });

  const baseRef = await resolveBase(dir, opts.base);
  h.base = shortRef(baseRef);
  if (baseRef) {
    const { inIt, plus } = await contentIn(dir, baseRef);
    h.inBase = inIt;
    const behind = await git(dir, ['rev-list', '--count', `HEAD..${baseRef}`], { allowFail: true, timeout: 10000 });
    h.behindBase = behind != null ? Number(behind.trim()) : null;
    // Commits whose change already landed in a remote base (cherry-picked or
    // squash-merged) are safe even if their own branch is gone. A local base
    // branch doesn't make anything safe.
    const safe = isRemoteRef(baseRef);
    const reallyUnpushed = !safe ? unpushed : inIt ? [] : unpushed.filter((c) => plus.has(c.sha));
    h.unpushed = reallyUnpushed.length;
    h.unpushedSince = reallyUnpushed.length ? Math.min(...reallyUnpushed.map((c) => c.at)) : null;
  } else {
    h.unpushed = unpushed.length;
    h.unpushedSince = unpushed.length ? Math.min(...unpushed.map((c) => c.at)) : null;
  }

  for (const name of opts.extraBranches || []) {
    const ref = await resolveBase(dir, name);
    if (!ref) { h.extra.push({ name, inIt: null }); continue; }
    try {
      const { inIt } = await contentIn(dir, ref);
      h.extra.push({ name, inIt });
    } catch {
      h.extra.push({ name, inIt: null });
    }
  }
  return h;
}

/** A short fingerprint of all remote-tracking refs; changes after a push or fetch. */
async function remoteRefsKey(dir) {
  const out = await git(dir, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/remotes'], { timeout: 5000 });
  return require('node:crypto').createHash('sha1').update(out).digest('hex').slice(0, 12);
}

/** Does the repo have a remote named origin? */
async function hasOrigin(dir) {
  const out = await git(dir, ['remote'], { allowFail: true, timeout: 5000 });
  return !!out && out.split('\n').includes('origin');
}

async function fetchOrigin(dir, timeout = 60000) {
  await git(dir, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin'], { timeout });
}

module.exports = {
  LEVELS, levelRank, git, commonDirOf, parseWorktreeList, listWorktrees, parseStatus,
  stoppedOperation, resolveBase, shortRef, isRemoteRef, cherry, squashMergedInto, contentIn, classify,
  worktreeState, remoteRefsKey, hasOrigin, fetchOrigin,
};
