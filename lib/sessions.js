'use strict';
// Reads Claude Code's live session files (~/.claude/sessions/<pid>.json) and
// transcripts (~/.claude/projects/*/<sessionId>.jsonl). These are undocumented
// internals, so everything here is defensive: unknown fields are ignored and
// anything unreadable counts as "no session". Nothing here ever writes.

const fs = require('node:fs');
const path = require('node:path');
const { isPidAlive } = require('./util');

// Status values seen in session files. Only busy and idle have been observed;
// the permission ones are a guess from Claude's code and still to be checked.
const WORKING = new Set(['busy', 'running', 'working']);
const PERMISSION = new Set(['requires_action', 'blocked', 'waiting']);

function normalizeStatus(status) {
  if (typeof status !== 'string') return 'resting';
  if (PERMISSION.has(status)) return 'permission';
  if (WORKING.has(status)) return 'working';
  return 'resting';
}

const str = (v) => (typeof v === 'string' && v ? v : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Parse one session file's text. Returns a plain object or null. */
function parseSession(text, fileName) {
  let o;
  try { o = JSON.parse(text); } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  const fromName = fileName ? parseInt(path.basename(fileName), 10) : NaN;
  const pid = Number.isInteger(o.pid) ? o.pid : (Number.isInteger(fromName) ? fromName : null);
  const sessionId = str(o.sessionId);
  if (!pid || !sessionId) return null;
  const entry = str(o.entrypoint);
  return {
    pid,
    sessionId,
    hostSessionId: str(o.hostSessionId),
    cwd: str(o.cwd),
    name: str(o.name),
    entrypoint: entry === 'claude-desktop' ? 'app' : (entry ? 'cli' : 'cli'),
    rawStatus: str(o.status),
    status: normalizeStatus(o.status),
    startedAt: num(o.startedAt),
    updatedAt: num(o.updatedAt),
    statusUpdatedAt: num(o.statusUpdatedAt) ?? num(o.updatedAt),
  };
}

/** Read all session files whose process is alive. */
function readLiveSessions(dir, { isAlive = isPidAlive } = {}) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (!/^\d+\.json$/.test(n)) continue;
    let text;
    try { text = fs.readFileSync(path.join(dir, n), 'utf8'); } catch { continue; }
    const s = parseSession(text, n);
    if (!s || !isAlive(s.pid)) continue;
    out.push(s);
  }
  return out;
}

/** Find <sessionId>.jsonl in any ~/.claude/projects/* folder. */
function findTranscript(projectsDir, sessionId) {
  let dirs;
  try { dirs = fs.readdirSync(projectsDir, { withFileTypes: true }); } catch { return null; }
  const file = `${sessionId}.jsonl`;
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const p = path.join(projectsDir, d.name, file);
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return null;
}

/**
 * From the text at the end of a transcript: the last user or assistant
 * message's time, the newest cwd and gitBranch, and the tool calls of the
 * current turn that have no result yet (pendingTools, newest first; the
 * newest also as pendingToolAt and pendingTool). The first line may be cut
 * off and the last one half-written: lines that don't parse are skipped.
 */
function parseTranscriptTail(text) {
  const lines = text.split('\n');
  let lastMessageAt = null;
  let cwd = null;
  let gitBranch = null;
  const pendingTools = [];
  let pendingDone = false; // reached the start of the turn
  const results = new Set();
  let messages = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || line[0] !== '{') continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (!o || typeof o !== 'object' || o.isSidechain) continue;
    if (cwd == null && typeof o.cwd === 'string' && o.cwd) cwd = o.cwd;
    if (gitBranch == null && typeof o.gitBranch === 'string' && o.gitBranch) gitBranch = o.gitBranch;
    const isMsg = o.type === 'user' || o.type === 'assistant';
    if (isMsg && lastMessageAt == null) {
      const t = Date.parse(o.timestamp);
      if (Number.isFinite(t)) lastMessageAt = t;
    }
    if (isMsg && !pendingDone) {
      messages++;
      const content = Array.isArray(o.message?.content) ? o.message.content : null;
      if (o.type === 'user') {
        const toolResults = content ? content.filter((p) => p && p.type === 'tool_result') : [];
        if (!content || toolResults.length < content.length) pendingDone = true; // a real prompt
        for (const r of toolResults) if (r.tool_use_id) results.add(r.tool_use_id);
      } else if (content) {
        for (const p of content) {
          if (p && p.type === 'tool_use' && p.id && !results.has(p.id)) {
            const t = Date.parse(o.timestamp);
            pendingTools.push({ name: typeof p.name === 'string' ? p.name : null, at: Number.isFinite(t) ? t : null });
          }
        }
      }
      if (messages >= 80) pendingDone = true;
    }
    if (lastMessageAt != null && cwd != null && gitBranch != null && pendingDone) break;
  }
  return {
    lastMessageAt, cwd, gitBranch, pendingTools,
    pendingToolAt: pendingTools[0]?.at ?? null,
    pendingTool: pendingTools[0]?.name ?? null,
  };
}

/** Newest modified time of a chat's subagent transcripts, or null. */
function subagentActivityAt(transcriptPath) {
  const dir = path.join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents');
  let newest = null;
  let names;
  try { names = fs.readdirSync(dir); } catch { return null; }
  for (const n of names) {
    try {
      const m = fs.statSync(path.join(dir, n)).mtimeMs;
      if (newest == null || m > newest) newest = m;
    } catch {}
  }
  return newest;
}

/** Read the end of a file, growing the window until something is found. */
function readTranscriptInfo(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    let info = null;
    for (let win = 64 * 1024; ; win *= 4) {
      const len = Math.min(size, win);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      info = parseTranscriptTail(buf.toString('utf8'));
      if ((info.lastMessageAt != null && info.cwd != null) || len >= size || win >= 4 * 1024 * 1024) break;
    }
    return info;
  } catch {
    return null;
  } finally {
    if (fd != null) try { fs.closeSync(fd); } catch {}
  }
}

/**
 * Caches transcript paths and their parsed tails; re-reads a transcript only
 * when its modified time or size changes.
 */
class TranscriptCache {
  constructor(projectsDir) {
    this.projectsDir = projectsDir;
    this.paths = new Map(); // sessionId -> { path, lookedAt }
    this.info = new Map(); // path -> { mtimeMs, size, grewAt, info }
  }

  pathFor(sessionId, now = Date.now()) {
    const hit = this.paths.get(sessionId);
    if (hit && hit.path) return hit.path;
    if (hit && now - hit.lookedAt < 10000) return null; // not found recently
    const p = findTranscript(this.projectsDir, sessionId);
    this.paths.set(sessionId, { path: p, lookedAt: now });
    return p;
  }

  /** { lastMessageAt, cwd, gitBranch, grewAt } or null */
  get(sessionId, now = Date.now()) {
    const p = this.pathFor(sessionId, now);
    if (!p) return null;
    let st;
    try { st = fs.statSync(p); } catch {
      this.paths.delete(sessionId);
      this.info.delete(p);
      return null;
    }
    const prev = this.info.get(p);
    if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) return { ...prev.info, grewAt: prev.grewAt, path: p };
    const info = readTranscriptInfo(p) || { lastMessageAt: null, cwd: null, gitBranch: null, pendingTools: [], pendingToolAt: null, pendingTool: null };
    const grewAt = prev && st.size > prev.size ? now : (prev ? prev.grewAt : st.mtimeMs);
    this.info.set(p, { mtimeMs: st.mtimeMs, size: st.size, grewAt, info });
    return { ...info, grewAt, path: p };
  }

  forget(keepIds) {
    for (const id of this.paths.keys()) {
      if (!keepIds.has(id)) {
        const hit = this.paths.get(id);
        if (hit && hit.path) this.info.delete(hit.path);
        this.paths.delete(id);
      }
    }
  }
}

module.exports = {
  normalizeStatus, parseSession, readLiveSessions, findTranscript,
  parseTranscriptTail, subagentActivityAt, readTranscriptInfo, TranscriptCache,
};
