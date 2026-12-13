'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { g, makeRepo, write, commit, rm, tmpdir } = require('./helpers');
const git = require('../lib/git');

const state = (dir, opts) => git.worktreeState(dir, opts, {});

test('everything committed and pushed is clean and in base', async (t) => {
  const r = makeRepo();
  t.after(() => rm(r.root));
  const s = await state(r.work);
  assert.equal(s.level, 'clean');
  assert.equal(s.base, 'origin/main');
  assert.equal(s.inBase, true);
  assert.equal(s.behindBase, 0);
  assert.equal(s.lastCommit.subject, 'first');
});

test('untracked files that are not ignored count as uncommitted', async (t) => {
  const r = makeRepo();
  t.after(() => rm(r.root));
  write(r.work, '.gitignore', 'ignored.log\n');
  commit(r.work, 'ignore');
  g(r.work, 'push', '-q');
  write(r.work, 'ignored.log', 'x');
  assert.equal((await state(r.work)).level, 'clean');
  write(r.work, 'new file.txt', 'x');
  const s = await state(r.work);
  assert.equal(s.level, 'dirty');
  assert.equal(s.untracked, 1);
  assert.ok(s.since > 0);
});

test('a merge conflict is a conflict', async (t) => {
  const r = makeRepo();
  t.after(() => rm(r.root));
  g(r.work, 'checkout', '-q', '-b', 'other');
  write(r.work, 'a.txt', 'one\nOTHER\nthree\n');
  commit(r.work, 'other');
  g(r.work, 'checkout', '-q', 'main');
  write(r.work, 'a.txt', 'one\nMAIN\nthree\n');
  commit(r.work, 'main change');
  assert.throws(() => g(r.work, 'merge', '-q', 'other'));
  const s = await state(r.work);
  assert.equal(s.level, 'conflict');
  assert.equal(s.conflicts, 1);
  assert.equal(s.stopped, 'merge');
});

test('a rebase stopped halfway is a conflict even with conflicts resolved', async (t) => {
  const r = makeRepo();
  t.after(() => rm(r.root));
  g(r.work, 'checkout', '-q', '-b', 'feature');
  write(r.work, 'a.txt', 'one\nFEATURE\nthree\n');
  commit(r.work, 'feature');
  g(r.work, 'checkout', '-q', 'main');
  write(r.work, 'a.txt', 'one\nMAIN\nthree\n');
  commit(r.work, 'main change');
  g(r.work, 'checkout', '-q', 'feature');
  assert.throws(() => g(r.work, 'rebase', '-q', 'main'));
  write(r.work, 'a.txt', 'one\nBOTH\nthree\n');
  g(r.work, 'add', 'a.txt');
  const s = await state(r.work);
  assert.equal(s.stopped, 'rebase');
  assert.equal(s.level, 'conflict');
});

test('a branch with no upstream and new commits is unpushed', async (t) => {
  const r = makeRepo();
  t.after(() => rm(r.root));
  g(r.work, 'checkout', '-q', '-b', 'feature');
  write(r.work, 'b.txt', 'b');
  commit(r.work, 'b');
  write(r.work, 'c.txt', 'c');
  commit(r.work, 'c');
  const s = await state(r.work);
  assert.equal(s.upstream, null);
  assert.equal(s.level, 'unpushed');
  assert.equal(s.unpushed, 2);
  assert.equal(s.inBase, false);
  assert.ok(s.since > 0);
});

test('pushing the branch makes it clean but not yet in base', async (t) => {
  const r = makeRepo();
  t.after(() => rm(r.root));
  g(r.work, 'checkout', '-q', '-b', 'feature');
  write(r.work, 'b.txt', 'b');
  commit(r.work, 'b');
  g(r.work, 'push', '-q', '-u', 'origin', 'feature');
  const s = await state(r.work);
  assert.equal(s.level, 'clean');
  assert.equal(s.inBase, false);
});

test('detached HEAD with a new commit is unpushed', async (t) => {
  const r = makeRepo();
  t.after(() => rm(r.root));
  g(r.work, 'checkout', '-q', '--detach');
  write(r.work, 'd.txt', 'd');
  commit(r.work, 'd');
  const s = await state(r.work);
  assert.equal(s.detached, true);
  assert.equal(s.branch, null);
  assert.equal(s.level, 'unpushed');
});

test('a commit cherry-picked into the remote base counts as safe and in base', async (t) => {
  const r = makeRepo();
  t.after(() => rm(r.root));
  g(r.work, 'checkout', '-q', '-b', 'feature');
  write(r.work, 'b.txt', 'b\n');
  const sha = commit(r.work, 'b');
  // Someone else cherry-picks it onto main and pushes; the branch itself never is.
  const other = path.join(r.root, 'other');
  g(r.root, 'clone', '-q', r.remote, other);
  g(other, 'fetch', '-q', r.work, 'feature');
  write(other, 'z.txt', 'unrelated\n');
  commit(other, 'unrelated');
  g(other, 'cherry-pick', sha);
  g(other, 'push', '-q', 'origin', 'main');
  g(r.work, 'fetch', '-q');
  const s = await state(r.work);
  assert.equal(s.inBase, true);
  assert.equal(s.unpushed, 0);
  assert.equal(s.level, 'clean');
  assert.equal(s.behindBase, 2);
});

test('a squash-merged branch whose remote branch was deleted is safe', async (t) => {
  const r = makeRepo();
  t.after(() => rm(r.root));
  g(r.work, 'checkout', '-q', '-b', 'feature');
  write(r.work, 'b.txt', 'b\n');
  commit(r.work, 'b');
  write(r.work, 'c.txt', 'c\n');
  commit(r.work, 'c');
  g(r.work, 'push', '-q', '-u', 'origin', 'feature');
  // Squash merge on main elsewhere, then the remote branch is deleted.
  const other = path.join(r.root, 'other');
  g(r.root, 'clone', '-q', r.remote, other);
  g(other, 'merge', '-q', '--squash', 'origin/feature');
  g(other, 'commit', '-q', '-m', 'squash feature');
  g(other, 'push', '-q', 'origin', 'main');
  g(other, 'push', '-q', 'origin', '--delete', 'feature');
  g(r.work, 'fetch', '-q', '--prune');
  const s = await state(r.work);
  assert.equal(s.inBase, true);
  assert.equal(s.unpushed, 0);
  assert.equal(s.level, 'clean');
});

test('in a repo with no remote, commits are unpushed', async (t) => {
  const root = tmpdir();
  t.after(() => rm(root));
  g(root, 'init', '-q', '-b', 'main');
  write(root, 'a.txt', 'a');
  commit(root, 'a');
  const s = await state(root);
  assert.equal(s.base, 'main');
  assert.equal(s.level, 'unpushed');
  assert.equal(s.unpushed, 1);
});

test('extra branches report whether the work is in them', async (t) => {
  const r = makeRepo();
  t.after(() => rm(r.root));
  g(r.work, 'push', '-q', 'origin', 'main:tests');
  g(r.work, 'checkout', '-q', '-b', 'feature');
  write(r.work, 'b.txt', 'b');
  commit(r.work, 'b');
  g(r.work, 'push', '-q', 'origin', 'feature:tests');
  g(r.work, 'fetch', '-q');
  const s = await state(r.work, { extraBranches: ['tests', 'staging'] });
  assert.deepEqual(s.extra, [{ name: 'tests', inIt: true }, { name: 'staging', inIt: null }]);
});

test('worktree list includes linked worktrees and skips prunable ones', async (t) => {
  const r = makeRepo();
  t.after(() => rm(r.root));
  const wt1 = path.join(r.root, 'wt-one');
  const wt2 = path.join(r.root, 'wt-gone');
  g(r.work, 'worktree', 'add', '-q', '-b', 'one', wt1);
  g(r.work, 'worktree', 'add', '-q', '-b', 'gone', wt2);
  rm(wt2);
  const list = await git.listWorktrees(wt1);
  assert.deepEqual(list.map((w) => [w.path, w.branch, w.isMain]), [
    [r.work, 'main', true],
    [wt1, 'one', false],
  ]);
  assert.equal(await git.commonDirOf(wt1), path.join(r.work, '.git'));
  assert.equal(await git.commonDirOf(r.root), null);
});

test('git status parses paths with spaces and renames', async (t) => {
  const r = makeRepo();
  t.after(() => rm(r.root));
  write(r.work, 'dir with space/file name.txt', 'x');
  write(r.work, 'a.txt', 'changed');
  g(r.work, 'mv', 'a.txt', 'renamed a.txt');
  const s = await state(r.work);
  assert.equal(s.changed, 1);
  assert.equal(s.untracked, 1);
});

test('parseStatus handles renames and conflicts', () => {
  const text = [
    '# branch.oid abc', '# branch.head feat', '# branch.upstream origin/feat', '# branch.ab +2 -1',
    '1 .M N... 100644 100644 100644 aaa bbb some file.txt',
    '2 R. N... 100644 100644 100644 aaa bbb R100 new name.txt', 'old name.txt',
    'u UU N... 100644 100644 100644 100644 a b c clash.txt',
    '? new.txt', '',
  ].join('\0');
  const s = git.parseStatus(text);
  assert.deepEqual(s.changed, ['some file.txt', 'new name.txt']);
  assert.deepEqual(s.conflicts, ['clash.txt']);
  assert.deepEqual(s.untracked, ['new.txt']);
  assert.equal(s.ahead, 2);
  assert.equal(s.behind, 1);
  assert.equal(s.branch, 'feat');
});
