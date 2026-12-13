'use strict';
// The long-running data layer: polls Claude's session files, transcripts,
// repos, git state, fetches and dev servers, and keeps it all in memory.
// Every slow thing runs off the render path, with timeouts; errors are quiet.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { realpathOr, longestContaining, run, readJson } = require('./util');
const sessions = require('./sessions');
const gitlib = require('./git');
const { findListeners } = require('./devservers');
const store = require('./store');

const SECOND = 1000;
const HOT_GIT_MS = 4 * SECOND;
const COLD_GIT_MS = 60 * SECOND;
const GIT_CONCURRENCY = 4;
const FETCH_CONCURRENCY = 2;
const REMEMBER_EVERY_MS = 5 * 60 * SECOND;
const HOOKS_DIR = path.join(store.STATE_DIR, 'hooks'); // written by hooks/hook.js

class Monitor {
  constructor({
    sessionsDir = path.join(os.homedir(), '.claude', 'sessions'),
    projectsDir = path.join(os.homedir(), '.claude', 'projects'),
    onChange = () => {},
    log = () => {},
  } = {}) {
    this.sessionsDir = sessionsDir;
    this.transcripts = new sessions.TranscriptCache(projectsDir);
    this.onChange = onChange;
    this.log = log;
    this.config = store.loadConfig();
    this.state = store.loadState();
    this.stateDirty = false;

    this.live = []; // live chats
    this.cwdRepo = new Map(); // folder -> { commonDir|null, at }
    this.repos = new Map(); // commonDir -> { mainPath, repoName, worktrees, hasOrigin, fetching, remotesKey, remotesAt }
    this.wt = new Map(); // worktree path -> { git, cache, nextDue, running }
    this.devPorts = new Map(); // worktree path -> [ports]
    this.hot = new Set(); // worktree paths refreshed often (chats talking there)
    this.gitRunning = 0;
    this.fetchRunning = 0;
    this.timers = [];
  }

  start() {
    const every = (ms, fn) => {
      const wrapped = () => Promise.resolve().then(fn).catch((e) => this.log(`${fn.name}: ${e.message}`));
      wrapped();
      this.timers.push(setInterval(wrapped, ms));
    };
    every(2 * SECOND, () => this.pollSessions());
    every(15 * SECOND, () => this.pollRepos());
    every(1 * SECOND, () => this.pollGit());
    every(30 * SECOND, () => this.pollFetch());
    every(30 * SECOND, () => this.pollDevServers());
    every(3 * SECOND, () => this.saveStateIfDirty());
    fs.watchFile(store.CONFIG_FILE, { interval: 2000 }, () => this.reloadConfig());
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    fs.unwatchFile(store.CONFIG_FILE);
    this.saveStateIfDirty();
  }

  changed() {
    this.onChange();
  }

  reloadConfig() {
    this.config = store.loadConfig();
    for (const w of this.wt.values()) w.nextDue = 0;
    this.pollRepos().catch(() => {});
    this.changed();
  }

  // ---- sessions ---------------------------------------------------------

  async pollSessions() {
    const now = Date.now();
    // Desktop app chats only, for now.
    const found = sessions.readLiveSessions(this.sessionsDir).filter((s) => s.entrypoint === 'app');
    const installedAt = readJson(path.join(HOOKS_DIR, '.installed'))?.at ?? null;
    const live = [];
    for (const s of found) {
      const t = this.transcripts.get(s.sessionId, now);
      // If a session changed folder, the transcript's newest cwd wins.
      const cwd = realpathOr((t && t.cwd) || s.cwd || '');
      const pending = s.status === 'working' && t?.pendingToolAt != null;
      // The hook covers chats it has fired for, and chats started after it was installed.
      const hook = readJson(path.join(HOOKS_DIR, `${s.sessionId}.json`));
      const hooksTrusted = !!hook || (installedAt != null && s.startedAt != null && s.startedAt > installedAt);
      const hookWaitingAt = s.status === 'working' && hook?.state === 'waiting' && typeof hook.ts === 'number' ? hook.ts : null;
      const hookTool = hookWaitingAt != null && typeof hook.tool === 'string' ? hook.tool : null;
      live.push({
        ...s,
        cwd,
        lastMessageAt: t?.lastMessageAt ?? null,
        grewAt: Math.max(t?.grewAt ?? 0, (pending && t.path ? sessions.subagentActivityAt(t.path) : 0) ?? 0) || null,
        pendingToolAt: pending ? t.pendingToolAt : null,
        pendingTool: pending ? t.pendingTool : null,
        pendingTools: pending ? t.pendingTools || [] : [],
        toolRunning: false,
        hooksTrusted,
        hookWaitingAt,
        hookTool,
      });
      this.remember(s, cwd, t?.lastMessageAt ?? null, now);
    }
    await this.markRunningTools(live);
    this.transcripts.forget(new Set([...live.map((c) => c.sessionId), ...Object.keys(this.state.chats)].slice(0, 400)));
    const sig = JSON.stringify(live.map((c) => [c.sessionId, c.status, c.name, c.cwd, c.lastMessageAt, c.statusUpdatedAt, c.pendingToolAt, c.toolRunning, c.grewAt, c.hookWaitingAt, c.hooksTrusted]));
    this.live = live;
    for (const c of live) if (c.cwd) await this.repoForFolder(c.cwd);
    if (sig !== this.liveSig) {
      this.liveSig = sig;
      this.changed();
    }
  }

  /**
   * A tool call with no result is either running or waiting for the user.
   * A shell the chat started since the call means it's running (Bash).
   */
  async markRunningTools(live) {
    const waiting = live.filter((c) => c.pendingToolAt != null || c.hookWaitingAt != null);
    if (!waiting.length) return;
    let out;
    try {
      out = (await run('ps', ['-axo', 'pid=,ppid=,lstart=,command='], { timeout: 5000 })).stdout;
    } catch {
      for (const c of waiting) c.toolRunning = true; // unknown: don't claim it waits
      return;
    }
    const kids = new Map(); // ppid -> [{ started, command }]
    for (const line of out.split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d+ [\d:]{8} \d{4})\s+(.*)$/.exec(line);
      if (!m) continue;
      const ppid = Number(m[2]);
      if (!kids.has(ppid)) kids.set(ppid, []);
      kids.get(ppid).push({ started: Date.parse(m[3]), command: m[4] });
    }
    for (const c of waiting) {
      c.toolRunning = (kids.get(c.pid) || []).some((k) =>
        k.command.includes('/.claude/shell-snapshots/') && k.started >= (c.hookWaitingAt ?? c.pendingToolAt) - 2000);
    }
  }

  remember(s, cwd, lastMessageAt, now) {
    const prev = this.state.chats[s.sessionId];
    const next = {
      sessionId: s.sessionId,
      hostSessionId: s.hostSessionId,
      entrypoint: s.entrypoint,
      name: s.name,
      cwd,
      lastMessageAt: lastMessageAt ?? prev?.lastMessageAt ?? null,
      lastSeenAt: now,
    };
    const same = prev && ['hostSessionId', 'entrypoint', 'name', 'cwd', 'lastMessageAt'].every((k) => prev[k] === next[k]);
    if (same && now - (prev.lastSeenAt || 0) < REMEMBER_EVERY_MS) return;
    this.state.chats[s.sessionId] = next;
    this.stateDirty = true;
  }

  saveStateIfDirty() {
    if (!this.stateDirty) return;
    this.stateDirty = false;
    try { store.saveState(this.state); } catch (e) { this.log(`save state: ${e.message}`); }
  }

  // ---- repos and worktrees ----------------------------------------------

  async repoForFolder(dir) {
    const hit = this.cwdRepo.get(dir);
    if (hit && Date.now() - hit.at < 5 * 60 * SECOND) return hit.commonDir;
    if (!fs.existsSync(dir)) {
      this.cwdRepo.set(dir, { commonDir: null, at: Date.now() });
      return null;
    }
    const commonDir = await gitlib.commonDirOf(dir);
    this.cwdRepo.set(dir, { commonDir, at: Date.now() });
    if (commonDir && !this.repos.has(commonDir)) {
      this.repos.set(commonDir, { mainPath: null, repoName: null, worktrees: [], hasOrigin: null, fetching: false });
      await this.listRepo(commonDir, dir);
    }
    return commonDir;
  }

  async listRepo(commonDir, anyDir) {
    const repo = this.repos.get(commonDir);
    let list;
    try {
      list = await gitlib.listWorktrees(anyDir || repo.mainPath || path.dirname(commonDir));
    } catch {
      return;
    }
    list = list.filter((w) => fs.existsSync(w.path)).map((w) => ({ ...w, path: realpathOr(w.path) }));
    if (!list.length) return;
    const main = list.find((w) => w.isMain) || list[0];
    repo.mainPath = main.path;
    repo.repoName = path.basename(main.path);
    const before = repo.worktrees.map((w) => w.path).join('\n');
    repo.worktrees = list;
    for (const w of list) if (!this.wt.has(w.path)) this.wt.set(w.path, { git: null, cache: {}, nextDue: 0, running: false, repo: commonDir });
    if (!this.state.repos.includes(main.path)) {
      this.state.repos.push(main.path);
      this.stateDirty = true;
    }
    if (before !== list.map((w) => w.path).join('\n')) this.changed();
  }

  async pollRepos() {
    const folders = new Set([...this.config.repos, ...this.state.repos]);
    for (const c of this.live) if (c.cwd) folders.add(c.cwd);
    // Closed chats remembered in repos we no longer know about.
    for (const dir of folders) await this.repoForFolder(realpathOr(dir));
    for (const [commonDir, repo] of this.repos) {
      if (!fs.existsSync(commonDir)) {
        this.repos.delete(commonDir);
        this.state.repos = this.state.repos.filter((p) => p !== repo.mainPath);
        this.stateDirty = true;
        this.changed();
        continue;
      }
      await this.listRepo(commonDir);
    }
    // Forget worktrees that are gone.
    const known = new Set([...this.repos.values()].flatMap((r) => r.worktrees.map((w) => w.path)));
    for (const p of this.wt.keys()) if (!known.has(p)) { this.wt.delete(p); this.changed(); }
    // Drop remembered repos that no longer exist.
    const kept = this.state.repos.filter((p) => fs.existsSync(p));
    if (kept.length !== this.state.repos.length) { this.state.repos = kept; this.stateDirty = true; }
  }

  perRepo(repo) {
    return this.config.perRepo[repo.mainPath] || { base: null, extraBranches: [] };
  }

  async remotesKey(commonDir, repo) {
    if (repo.remotesAt && Date.now() - repo.remotesAt < 3 * SECOND) return repo.remotesKey;
    try {
      repo.remotesKey = await gitlib.remoteRefsKey(repo.mainPath || path.dirname(commonDir));
    } catch {
      repo.remotesKey = String(Date.now());
    }
    repo.remotesAt = Date.now();
    return repo.remotesKey;
  }

  setHot(paths) {
    for (const p of paths) {
      if (!this.hot.has(p)) {
        const w = this.wt.get(p);
        if (w) w.nextDue = Math.min(w.nextDue, Date.now() + 500);
      }
    }
    this.hot = new Set(paths);
  }

  pollGit() {
    const now = Date.now();
    const due = [...this.wt.entries()]
      .filter(([, w]) => !w.running && w.nextDue <= now)
      .sort((a, b) => a[1].nextDue - b[1].nextDue);
    for (const [p, w] of due) {
      if (this.gitRunning >= GIT_CONCURRENCY) break;
      this.refreshWorktree(p, w);
    }
  }

  async refreshWorktree(p, w) {
    const repo = this.repos.get(w.repo);
    if (!repo) return;
    w.running = true;
    this.gitRunning++;
    try {
      const pr = this.perRepo(repo);
      const remotesKey = await this.remotesKey(w.repo, repo);
      const g = await gitlib.worktreeState(p, { base: pr.base, extraBranches: pr.extraBranches, remotesKey }, w.cache);
      const before = JSON.stringify(w.git);
      w.git = g;
      if (JSON.stringify(g) !== before) this.changed();
    } catch (e) {
      this.log(`git ${p}: ${e.message}`);
      if (w.git !== null) { w.git = null; this.changed(); }
    } finally {
      w.running = false;
      this.gitRunning--;
      w.nextDue = Date.now() + (this.hot.has(p) ? HOT_GIT_MS : COLD_GIT_MS);
    }
  }

  // ---- fetch ------------------------------------------------------------

  async pollFetch() {
    const minutes = this.config.fetchMinutes;
    if (!minutes) return;
    const now = Date.now();
    for (const [commonDir, repo] of this.repos) {
      if (this.fetchRunning >= FETCH_CONCURRENCY) return;
      if (repo.fetching || !repo.mainPath) continue;
      const last = this.state.fetchedAt[repo.mainPath] || 0;
      if (now - last < minutes * 60 * SECOND) continue;
      if (repo.hasOrigin == null) repo.hasOrigin = await gitlib.hasOrigin(repo.mainPath);
      if (!repo.hasOrigin) continue;
      this.fetchRepo(commonDir, repo);
    }
  }

  async fetchRepo(commonDir, repo) {
    repo.fetching = true;
    this.fetchRunning++;
    try {
      await gitlib.fetchOrigin(repo.mainPath);
    } catch (e) {
      this.log(`fetch ${repo.mainPath}: ${e.message}`);
    } finally {
      // Record the attempt either way, so a failing remote isn't retried constantly.
      this.state.fetchedAt[repo.mainPath] = Date.now();
      this.stateDirty = true;
      repo.fetching = false;
      repo.remotesAt = 0;
      this.fetchRunning--;
      for (const w of this.wt.values()) if (w.repo === commonDir) w.nextDue = 0;
    }
  }

  // ---- dev servers ------------------------------------------------------

  async pollDevServers() {
    const paths = [...this.wt.keys()];
    const next = new Map();
    if (paths.length) {
      const listeners = await findListeners({ ignorePids: new Set(this.live.map((c) => c.pid)) });
      for (const l of listeners) {
        const wt = longestContaining(realpathOr(l.cwd), paths);
        if (!wt) continue;
        next.set(wt, [...new Set([...(next.get(wt) || []), ...l.ports])].sort((a, b) => a - b));
      }
    }
    const sig = JSON.stringify([...next.entries()].sort());
    this.devPorts = next;
    if (sig !== this.devSig) { this.devSig = sig; this.changed(); }
  }

  // ---- snapshot for the model -------------------------------------------

  snapshot() {
    const worktrees = [];
    for (const repo of this.repos.values()) {
      for (const w of repo.worktrees) {
        const st = this.wt.get(w.path);
        worktrees.push({
          path: w.path,
          repoPath: repo.mainPath,
          repoName: repo.repoName,
          isMain: w.isMain,
          branch: w.branch,
          git: st ? st.git : null,
          devPorts: this.devPorts.get(w.path) || [],
        });
      }
    }
    const liveIds = new Set(this.live.map((c) => c.sessionId));
    const remembered = Object.values(this.state.chats).filter((c) => c && c.sessionId && c.entrypoint === 'app' && !liveIds.has(c.sessionId));
    return {
      talkingNowMs: this.config.talkingNowMinutes * 60 * SECOND,
      chats: this.live,
      remembered,
      worktrees,
      hidden: this.config.hiddenChats,
    };
  }
}

module.exports = { Monitor };
