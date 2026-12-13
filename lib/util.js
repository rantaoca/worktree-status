'use strict';
// Small helpers shared by the other modules: running commands with a timeout,
// paths, time wording, and argument encoding for menu actions.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// SwiftBar does not run plugins with the user's shell PATH.
const EXTRA_PATH = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
function ensurePath() {
  const have = (process.env.PATH || '').split(':').filter(Boolean);
  for (const p of EXTRA_PATH) if (!have.includes(p)) have.push(p);
  process.env.PATH = have.join(':');
}

/**
 * Run a program and collect its output. Never uses a shell.
 * Resolves { code, stdout, stderr }; rejects only on spawn failure or timeout.
 */
function run(cmd, args, { cwd, env, timeout = 10000, input, maxBytes = 32 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: env || process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      reject(err);
      return;
    }
    const out = [];
    const errOut = [];
    let size = 0;
    let done = false;
    const finish = (fn, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn(val);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      finish(reject, Object.assign(new Error(`${cmd} timed out`), { code: 'ETIMEDOUT' }));
    }, timeout);
    child.stdout.on('data', (b) => {
      size += b.length;
      if (size > maxBytes) {
        try { child.kill('SIGKILL'); } catch {}
        finish(reject, new Error(`${cmd} output too large`));
        return;
      }
      out.push(b);
    });
    child.stderr.on('data', (b) => { if (errOut.length < 64) errOut.push(b); });
    child.on('error', (err) => finish(reject, err));
    child.on('close', (code) => finish(resolve, {
      code,
      stdout: Buffer.concat(out).toString('utf8'),
      stderr: Buffer.concat(errOut).toString('utf8'),
    }));
    child.stdin.on('error', () => {});
    if (input != null) child.stdin.end(input);
    else child.stdin.end();
  });
}

function expandHome(p) {
  if (typeof p !== 'string') return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function realpathOr(p) {
  try { return fs.realpathSync(p); } catch { return p; }
}

/** True if `child` is `parent` or inside it (path-boundary aware). */
function isInside(child, parent) {
  if (!child || !parent) return false;
  if (child === parent) return true;
  const p = parent.endsWith('/') ? parent : parent + '/';
  return child.startsWith(p);
}

/** Of the given folders, the deepest one that contains `p`, or null. */
function longestContaining(p, folders) {
  let best = null;
  for (const f of folders) {
    if (isInside(p, f) && (!best || f.length > best.length)) best = f;
  }
  return best;
}

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** "just now", "40 min", "5 hours", "2 days" */
function formatAge(ms) {
  if (!(ms >= 0)) return '';
  if (ms < MIN) return 'just now';
  if (ms < HOUR) return `${Math.floor(ms / MIN)} min`;
  if (ms < DAY) {
    const h = Math.floor(ms / HOUR);
    return `${h} hour${h === 1 ? '' : 's'}`;
  }
  const d = Math.floor(ms / DAY);
  return `${d} day${d === 1 ? '' : 's'}`;
}

function agoText(ms) {
  const a = formatAge(ms);
  return a === 'just now' || !a ? a : `${a} ago`;
}

/** Arguments for a menu action, safe to put in a SwiftBar param (no spaces or quotes). */
function encodeArg(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}
function decodeArg(s) {
  try { return JSON.parse(Buffer.from(String(s || ''), 'base64url').toString('utf8')); } catch { return null; }
}

/** Write a file atomically (temp file + rename), creating its folder. */
function writeFileAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

module.exports = {
  ensurePath, run, expandHome, realpathOr, isInside, longestContaining,
  formatAge, agoText, encodeArg, decodeArg, writeFileAtomic, readJson, isPidAlive,
  MIN, HOUR, DAY,
};
