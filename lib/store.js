'use strict';
// Settings (~/.config/worktree-bar/config.json, read-only here except for the
// Settings menu) and the tool's own state (~/.local/state/worktree-bar/state.json).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { expandHome, readJson, writeFileAtomic } = require('./util');

const CONFIG_DIR = process.env.WORKTREE_BAR_CONFIG_DIR || path.join(os.homedir(), '.config', 'worktree-bar');
const STATE_DIR = process.env.WORKTREE_BAR_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'worktree-bar');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
const STATE_FILE = path.join(STATE_DIR, 'state.json');

const DEFAULT_CONFIG = {
  talkingNowMinutes: 30,
  fetchMinutes: 5,
  repos: [],
  perRepo: {},
  editor: null,
};

const posNum = (v, d) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);

/** Config with defaults filled in and ~ expanded. Bad values fall back to defaults. */
function normalizeConfig(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const perRepo = {};
  if (c.perRepo && typeof c.perRepo === 'object') {
    for (const [k, v] of Object.entries(c.perRepo)) {
      if (!v || typeof v !== 'object') continue;
      perRepo[path.resolve(expandHome(k))] = {
        base: typeof v.base === 'string' && v.base ? v.base : null,
        extraBranches: Array.isArray(v.extraBranches) ? v.extraBranches.filter((x) => typeof x === 'string' && x) : [],
      };
    }
  }
  return {
    talkingNowMinutes: posNum(c.talkingNowMinutes, DEFAULT_CONFIG.talkingNowMinutes) || DEFAULT_CONFIG.talkingNowMinutes,
    fetchMinutes: posNum(c.fetchMinutes, DEFAULT_CONFIG.fetchMinutes),
    repos: Array.isArray(c.repos) ? c.repos.filter((x) => typeof x === 'string').map((x) => path.resolve(expandHome(x))) : [],
    perRepo,
    editor: typeof c.editor === 'string' && c.editor ? c.editor : (process.env.VISUAL || null),
    hiddenChats: Array.isArray(c.hiddenChats) ? c.hiddenChats.filter((x) => typeof x === 'string') : [],
  };
}

function loadConfig(file = CONFIG_FILE) {
  return normalizeConfig(readJson(file));
}

/** Change one key of the config file, keeping the others as written. */
function setConfigValue(key, value, file = CONFIG_FILE) {
  updateConfig((raw) => { raw[key] = value; }, file);
}

/** Edit the config file's raw JSON with `fn`, keeping everything else. */
function updateConfig(fn, file = CONFIG_FILE) {
  const raw = readJson(file) || {};
  fn(raw);
  writeFileAtomic(file, JSON.stringify(raw, null, 2) + '\n');
}

function writeDefaultConfig(file = CONFIG_FILE) {
  if (fs.existsSync(file)) return false;
  const { editor, ...rest } = DEFAULT_CONFIG;
  writeFileAtomic(file, JSON.stringify(rest, null, 2) + '\n');
  return true;
}

const MAX_CHATS = 300;

/** State: { repos: [paths], chats: { sessionId: {...} }, fetchedAt: { repo: ms } } */
function loadState(file = STATE_FILE) {
  const s = readJson(file);
  return {
    repos: Array.isArray(s?.repos) ? s.repos.filter((x) => typeof x === 'string') : [],
    chats: s?.chats && typeof s.chats === 'object' ? s.chats : {},
    fetchedAt: s?.fetchedAt && typeof s.fetchedAt === 'object' ? s.fetchedAt : {},
  };
}

function saveState(state, file = STATE_FILE) {
  // Keep only the most recently seen chats.
  const entries = Object.entries(state.chats).sort((a, b) => (b[1].lastSeenAt || 0) - (a[1].lastSeenAt || 0));
  const chats = Object.fromEntries(entries.slice(0, MAX_CHATS));
  writeFileAtomic(file, JSON.stringify({ version: 1, repos: state.repos, chats, fetchedAt: state.fetchedAt }, null, 2) + '\n');
}

module.exports = {
  CONFIG_DIR, STATE_DIR, CONFIG_FILE, STATE_FILE, DEFAULT_CONFIG,
  normalizeConfig, loadConfig, setConfigValue, updateConfig, writeDefaultConfig, loadState, saveState,
};
