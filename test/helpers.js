'use strict';
// Throwaway git repos in a temp folder, isolated from the user's git config.

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
});

function tmpdir(prefix = 'wtb-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function g(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** A "remote" bare repo and a clone of it with one pushed commit on main. */
function makeRepo() {
  const root = tmpdir();
  const remote = path.join(root, 'remote.git');
  const work = path.join(root, 'work');
  g(root, 'init', '-q', '--bare', '-b', 'main', remote);
  g(root, 'clone', '-q', remote, work);
  g(work, 'checkout', '-q', '-b', 'main');
  write(work, 'a.txt', 'one\ntwo\nthree\n');
  commit(work, 'first');
  g(work, 'push', '-q', '-u', 'origin', 'main');
  g(work, 'remote', 'set-head', 'origin', 'main');
  return { root, remote, work };
}

function write(dir, file, text) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
}

function commit(dir, msg) {
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', msg);
  return g(dir, 'rev-parse', 'HEAD').trim();
}

function rm(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

module.exports = { tmpdir, g, makeRepo, write, commit, rm };
