'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir, rm } = require('./helpers');
const s = require('../lib/sessions');

const ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

test('a full session file is read', () => {
  const o = s.parseSession(JSON.stringify({
    pid: 42, sessionId: ID, cwd: '/r', entrypoint: 'claude-desktop', hostSessionId: 'local_abc',
    name: 'Fix it', status: 'busy', updatedAt: 5, statusUpdatedAt: 4, somethingNew: { x: 1 },
  }), '42.json');
  assert.equal(o.pid, 42);
  assert.equal(o.entrypoint, 'app');
  assert.equal(o.status, 'working');
  assert.equal(o.statusUpdatedAt, 4);
  assert.equal(o.name, 'Fix it');
});

test('missing fields are tolerated; missing ids make it no session', () => {
  const o = s.parseSession(JSON.stringify({ sessionId: ID }), '77.json');
  assert.equal(o.pid, 77);
  assert.equal(o.entrypoint, 'cli');
  assert.equal(o.status, 'resting');
  assert.equal(o.name, null);
  assert.equal(o.statusUpdatedAt, null);
  assert.equal(s.parseSession(JSON.stringify({ pid: 1 }), '1.json'), null);
  assert.equal(s.parseSession('{"pid": 1, "sessionId": "', '1.json'), null); // half-written
  assert.equal(s.parseSession('null', '1.json'), null);
  assert.equal(s.parseSession('[]', 'x.json'), null);
});

test('status values map to three activities', () => {
  assert.equal(s.normalizeStatus('busy'), 'working');
  assert.equal(s.normalizeStatus('idle'), 'resting');
  assert.equal(s.normalizeStatus('requires_action'), 'permission');
  assert.equal(s.normalizeStatus('something-new'), 'resting');
  assert.equal(s.normalizeStatus(undefined), 'resting');
});

test('only sessions with a live process are read; others and junk are skipped', (t) => {
  const dir = tmpdir();
  t.after(() => rm(dir));
  fs.writeFileSync(path.join(dir, '1.json'), JSON.stringify({ pid: 1, sessionId: ID }));
  fs.writeFileSync(path.join(dir, '2.json'), JSON.stringify({ pid: 2, sessionId: ID }));
  fs.writeFileSync(path.join(dir, '3.json'), '{ half');
  fs.writeFileSync(path.join(dir, '4.abc.key'), 'secret');
  const live = s.readLiveSessions(dir, { isAlive: (pid) => pid === 2 || pid === 3 });
  assert.deepEqual(live.map((x) => x.pid), [2]);
  assert.deepEqual(s.readLiveSessions(path.join(dir, 'gone')), []);
});

test('transcript tail: last user/assistant time, newest cwd, cut-off lines skipped', () => {
  const lines = [
    'ial line cut off"}',
    JSON.stringify({ type: 'user', timestamp: '2026-12-12T10:00:00.000Z', cwd: '/old' }),
    JSON.stringify({ type: 'assistant', timestamp: '2026-12-12T10:05:00.000Z', cwd: '/new', gitBranch: 'feat' }),
    JSON.stringify({ type: 'assistant', timestamp: '2026-12-12T10:06:00.000Z', isSidechain: true, cwd: '/new' }),
    JSON.stringify({ type: 'api-request', timestamp: '2026-12-12T10:07:00.000Z' }),
    JSON.stringify({ type: 'attachment', timestamp: '2026-12-12T10:08:00.000Z' }),
    '{"type":"user","timestamp":"2026-12-12T10:09',
  ];
  const info = s.parseTranscriptTail(lines.join('\n'));
  assert.equal(info.lastMessageAt, Date.parse('2026-12-12T10:05:00.000Z'));
  assert.equal(info.cwd, '/new');
  assert.equal(info.gitBranch, 'feat');
  assert.deepEqual(s.parseTranscriptTail(''), { lastMessageAt: null, cwd: null, gitBranch: null, pendingTools: [], pendingToolAt: null, pendingTool: null });
});

test('transcripts are found across project folders and re-read only when they change', (t) => {
  const root = tmpdir();
  t.after(() => rm(root));
  const proj = path.join(root, '-Users-x-repo');
  fs.mkdirSync(proj);
  const file = path.join(proj, `${ID}.jsonl`);
  // A big line before the messages makes the reader widen its window.
  fs.writeFileSync(file, [
    JSON.stringify({ type: 'user', timestamp: '2026-12-12T10:00:00Z', cwd: '/r' }),
    JSON.stringify({ type: 'api-request-blob', blob: 'x'.repeat(200 * 1024) }),
  ].join('\n') + '\n');
  const cache = new s.TranscriptCache(root);
  assert.equal(s.findTranscript(root, ID), file);
  let info = cache.get(ID, 1000);
  assert.equal(info.lastMessageAt, Date.parse('2026-12-12T10:00:00Z'));
  assert.equal(info.cwd, '/r');
  fs.appendFileSync(file, JSON.stringify({ type: 'assistant', timestamp: '2026-12-12T10:01:00Z', cwd: '/r' }) + '\n');
  info = cache.get(ID, 2000);
  assert.equal(info.lastMessageAt, Date.parse('2026-12-12T10:01:00Z'));
  assert.equal(info.grewAt, 2000);
  fs.unlinkSync(file);
  assert.equal(cache.get(ID, 3000), null);
  assert.equal(cache.get('11111111-1111-4111-8111-111111111111', 3000), null);
});

test('transcript tail: the newest tool call with no result is pending', () => {
  const msg = (type, content, ts) => JSON.stringify({ type, timestamp: ts, cwd: '/r', message: { role: type, content } });
  const prompt = msg('user', 'do it', '2026-12-12T10:00:00Z');
  const useA = msg('assistant', [{ type: 'tool_use', id: 'a', name: 'Bash' }], '2026-12-12T10:00:01Z');
  const useB = msg('assistant', [{ type: 'tool_use', id: 'b', name: 'AskUserQuestion' }], '2026-12-12T10:00:02Z');
  const resA = msg('user', [{ type: 'tool_result', tool_use_id: 'a' }], '2026-12-12T10:00:03Z');
  const resB = msg('user', [{ type: 'tool_result', tool_use_id: 'b' }], '2026-12-12T10:00:04Z');
  const done = msg('assistant', [{ type: 'text', text: 'ok' }], '2026-12-12T10:00:05Z');
  const extra = JSON.stringify({ type: 'last-prompt' });
  // Parallel calls: one answered, one not.
  let t = s.parseTranscriptTail([prompt, useA, useB, resA, extra].join('\n'));
  assert.equal(t.pendingTool, 'AskUserQuestion');
  assert.equal(t.pendingToolAt, Date.parse('2026-12-12T10:00:02Z'));
  assert.deepEqual(t.pendingTools.map((x) => x.name), ['AskUserQuestion']);
  // Both still running: both pending, newest first.
  t = s.parseTranscriptTail([prompt, useA, useB].join('\n'));
  assert.deepEqual(t.pendingTools.map((x) => x.name), ['AskUserQuestion', 'Bash']);
  t = s.parseTranscriptTail([prompt, useA, useB, resA, resB, done].join('\n'));
  assert.equal(t.pendingToolAt, null);
  // An unanswered call before the user's newest prompt doesn't count.
  t = s.parseTranscriptTail([useA, prompt].join('\n'));
  assert.equal(t.pendingToolAt, null);
  t = s.parseTranscriptTail([prompt, useA].join('\n'));
  assert.equal(t.pendingTool, 'Bash');
});
