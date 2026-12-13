'use strict';
// Finds dev servers: processes listening on TCP whose working folder is
// inside a worktree. lsof is slow, so the caller runs this at most every 30 s.

const { run } = require('./util');

/** Parse `lsof -Fpcn` output into [{ pid, command, names: [] }]. */
function parseLsof(text) {
  const procs = [];
  let cur = null;
  for (const line of text.split('\n')) {
    if (!line) continue;
    const tag = line[0];
    const val = line.slice(1);
    if (tag === 'p') {
      cur = { pid: Number(val), command: '', names: [] };
      procs.push(cur);
    } else if (cur && tag === 'c') cur.command = val;
    else if (cur && tag === 'n') cur.names.push(val);
  }
  return procs;
}

/** Port from an lsof name like "*:5174", "127.0.0.1:5174" or "[::1]:5174". */
function portOf(name) {
  const m = /:(\d+)$/.exec(name);
  return m ? Number(m[1]) : null;
}

// Processes that listen but are never a dev server of a worktree.
const IGNORE_COMMANDS = new Set(['claude', 'Claude', 'Code Helper', 'Code Helper (Plugin)', 'rapportd', 'ControlCenter']);

/**
 * Listening ports per process folder: [{ pid, command, cwd, ports: [n] }].
 * `ignorePids` (a Set) leaves out e.g. Claude sessions' own processes.
 */
async function findListeners({ ignorePids = new Set() } = {}) {
  const res = await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn'], { timeout: 8000 });
  const procs = parseLsof(res.stdout).filter((p) => !ignorePids.has(p.pid) && !IGNORE_COMMANDS.has(p.command));
  if (!procs.length) return [];
  const pids = procs.map((p) => p.pid);
  const cwdRes = await run('lsof', ['-a', '-p', pids.join(','), '-d', 'cwd', '-Fpn'], { timeout: 8000 });
  const cwds = new Map();
  for (const p of parseLsof(cwdRes.stdout)) if (p.names[0]) cwds.set(p.pid, p.names[0]);
  const out = [];
  for (const p of procs) {
    const cwd = cwds.get(p.pid);
    if (!cwd || cwd === '/') continue;
    const ports = [...new Set(p.names.map(portOf).filter((x) => x != null))].sort((a, b) => a - b);
    if (ports.length) out.push({ pid: p.pid, command: p.command, cwd, ports });
  }
  return out;
}

module.exports = { parseLsof, portOf, findListeners };
