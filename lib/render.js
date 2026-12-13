'use strict';
// Turns the model into SwiftBar's text format. Colour per part of a line uses
// ANSI codes (ansi=true), which SwiftBar says conflicts with symbolize,
// so every coloured line also sets symbolize=false.

const { formatAge, agoText, encodeArg } = require('./util');
const mascot = require('./mascot');

// SwiftBar 2.1.1 ignores 24-bit codes (38;2;r;g;b; fixed in 2.1.2), so use
// basic codes, which map to macOS system colours, and 256-colour codes for
// the two shades the basic set lacks.
const sgr = (code) => `\x1b[${code}m`;
const RESET = sgr(0);
const C = {
  red: sgr(31), // systemRed
  orange: sgr('38;5;208'),
  blue: sgr(34), // systemBlue
  green: sgr(32), // systemGreen
  gray: sgr('38;5;245'),
};
const SPINNER = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';

const GIT_SYMBOL = {
  conflict: ['▲', C.red],
  dirty: ['▲', C.orange],
  unpushed: ['○', C.blue],
  clean: ['✓', C.green],
};
const ACTIVITY_ICON = {
  permission: ['!', C.red],
  working: ['⠿', ''],
  resting: ['•', C.gray],
};

const ROW_FONT = 'font=Menlo size=13';
const ANSI = 'ansi=true symbolize=false emojize=false trim=false';
const PLAIN = 'symbolize=false emojize=false';
const NAME_MIN = 8;
const NAME_MAX = 24;
const TITLE_WIDTH = 34;

const chars = (s) => [...s];
/** Text that can't break SwiftBar's line format. */
function clean(s) {
  return String(s ?? '')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\|/g, '¦');
}
/** Same, and never starting with "-" (which SwiftBar reads as nesting). */
function itemText(s, max = 80) {
  let t = clean(s).replace(/^-+/, (m) => '‑'.repeat(m.length));
  if (chars(t).length > max) t = chars(t).slice(0, max - 1).join('') + '…';
  return t;
}
function fit(s, width) {
  const cs = chars(s);
  if (cs.length > width) return cs.slice(0, width - 1).join('') + '…';
  return s + ' '.repeat(width - cs.length);
}
const color = (s, c) => (c ? `${c}${s}${RESET}` : s);

function quoteParam(v) {
  return /[\s"]/.test(v) ? `"${v.replace(/"/g, '\\"')}"` : v;
}

function action(pluginPath, name, args) {
  return `bash=${quoteParam(pluginPath)} param1=${name} param2=${encodeArg(args || {})} terminal=false`;
}

/**
 * The menu bar line: the mascot, then a red "!" (the mascot hops) when a chat
 * needs the user, else a spinner while a chat works, else nothing.
 */
function renderBar(bar, frame = 0) {
  let text = '';
  let image = mascot.still();
  if (bar.permission) {
    text = color('!', C.red);
    image = mascot.hop(frame);
  } else if (bar.spinning) {
    text = SPINNER[frame % SPINNER.length];
  }
  return `${text} | image=${image} ${ANSI}`;
}

function rowLine(row, nameWidth, now) {
  const [icon, iconColor] = ACTIVITY_ICON[row.activity] || [' ', ''];
  let title = row.title || '';
  if (row.workingHere >= 2) title += ` · ${row.workingHere} chats`;
  if (row.list === 'notSaved' && row.since != null) title += ` · ${formatAge(now - row.since)}`;
  const [sym, symColor] = GIT_SYMBOL[row.level] || [' ', ''];
  return ` ${color(icon, iconColor)}  ${fit(clean(row.name), nameWidth)}  ${color(fit(clean(title), TITLE_WIDTH), C.gray)}  ${color(sym, symColor)}`;
}

const chatArgs = (chat) => ({ hostSessionId: chat.hostSessionId || null });

/** What clicking a row (or its first submenu item) does. */
function rowAction(row, pluginPath) {
  if (row.chat) return action(pluginPath, 'open-chat', chatArgs(row.chat));
  return action(pluginPath, 'open-folder', { path: row.worktree ? row.worktree.path : row.path });
}

function activityWords(chat, now) {
  if (!chat) return 'No chat seen here yet';
  const last = chat.lastMessageAt != null ? `, last message ${agoText(now - chat.lastMessageAt)}` : '';
  if (!chat.alive) return `Closed${last}`;
  if (chat.activity === 'permission') {
    const what = chat.pendingTool === 'AskUserQuestion' ? 'a question' : 'permission';
    return `Waiting for you (${what})`;
  }
  if (chat.activity === 'working') return 'Working';
  return `Resting${last}`;
}

function gitLines(row, now) {
  const wt = row.worktree;
  if (!wt) return ['Not in a git repo'];
  const g = wt.git;
  const lines = [];
  const branch = g ? (g.branch || (g.detached ? 'detached HEAD' : '(no commits)')) : (wt.branch || 'unknown branch');
  lines.push(g && g.base ? `Branch: ${branch} → ${g.base}` : `Branch: ${branch}`);
  if (!g) {
    lines.push('Git state unknown');
    return lines;
  }
  const n = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
  if (g.stopped) lines.push(`A ${g.stopped} stopped halfway`);
  if (g.conflicts) lines.push(`Conflict in ${n(g.conflicts, 'file')}`);
  const files = g.changed + g.untracked;
  if (files) lines.push(`${n(files, 'file')} changed, not committed`);
  if (g.unpushed) lines.push(`${n(g.unpushed, 'commit')} not pushed`);
  if (g.level === 'clean') lines.push('Everything pushed');
  if (g.base && g.behindBase) lines.push(`${g.behindBase} behind ${g.base}`);
  if (g.base && g.inBase != null) lines.push(g.inBase ? `In ${g.base}` : `Not in ${g.base} yet`);
  if (g.extra && g.extra.length) {
    lines.push('On ' + g.extra.map((e) => `${e.name} ${e.inIt === true ? '✓' : e.inIt === false ? '✗' : '?'}`).join(' · '));
  }
  if (g.lastCommit) lines.push(`Last commit: ${g.lastCommit.subject} · ${agoText(now - g.lastCommit.at)}`);
  return lines;
}

function chatLabel(c, now) {
  const icon = c.alive ? (ACTIVITY_ICON[c.activity] || ['•'])[0] : '◦';
  const when = c.lastMessageAt != null ? ` · ${agoText(now - c.lastMessageAt)}` : '';
  return `${icon} ${c.name || c.sessionId.slice(0, 8)}${when}`;
}

function submenu(row, depth, ctx) {
  const p = '--'.repeat(depth);
  const sep = `${p}---`;
  const { pluginPath, now, config } = ctx;
  const out = [];
  const chat = row.chat;
  const target = row.worktree ? row.worktree.path : row.path;

  out.push(`${p}${chat ? 'Open chat' : 'Open folder'} | ${rowAction(row, pluginPath)}`);
  out.push(`${p}${itemText(activityWords(chat, now))} | ${PLAIN}`);
  for (const port of row.worktree?.devPorts || []) {
    out.push(`${p}Dev server: localhost:${port} | href=http://localhost:${port} ${PLAIN}`);
  }
  out.push(sep);
  for (const l of gitLines(row, now)) out.push(`${p}${itemText(l)} | ${PLAIN}`);
  out.push(sep);
  if (row.workingHere >= 2) out.push(`${p}${row.workingHere} chats are working in this worktree | ${PLAIN}`);
  if (row.otherChats.length) {
    out.push(`${p}Other chats here (${row.otherChats.length})`);
    for (const c of row.otherChats) {
      out.push(`${p}--${itemText(chatLabel(c, now))} | ${action(pluginPath, 'open-chat', chatArgs(c))} ${PLAIN}`);
    }
  }
  out.push(`${p}Open in Finder | ${action(pluginPath, 'open-folder', { path: target })}`);
  out.push(`${p}Open in Terminal | ${action(pluginPath, 'open-terminal', { path: target })}`);
  if (config.editor) out.push(`${p}Open in editor | ${action(pluginPath, 'open-editor', { path: target })}`);
  const branch = row.worktree?.git?.branch || row.worktree?.branch;
  if (branch) out.push(`${p}Copy branch name | ${action(pluginPath, 'copy', { text: branch })}`);
  out.push(`${p}Copy path | ${action(pluginPath, 'copy', { text: target })}`);
  return out;
}

function renderRows(rows, depth, ctx, nameWidth) {
  const p = '--'.repeat(depth);
  const out = [];
  for (const r of rows) {
    out.push(`${p}${rowLine(r, nameWidth, ctx.now)} | ${ROW_FONT} ${ANSI} ${rowAction(r, ctx.pluginPath)}`);
    out.push(...submenu(r, depth + 1, ctx));
  }
  return out;
}

function renderSettings(ctx) {
  const { pluginPath, config } = ctx;
  const out = ['Settings'];
  out.push('--"Talking now" window');
  for (const m of [15, 30, 60]) {
    out.push(`----${m} minutes | ${action(pluginPath, 'set', { key: 'talkingNowMinutes', value: m })}${config.talkingNowMinutes === m ? ' checked=true' : ''}`);
  }
  out.push('--Fetch from remotes');
  out.push(`----Every 5 minutes | ${action(pluginPath, 'set', { key: 'fetchMinutes', value: 5 })}${config.fetchMinutes > 0 ? ' checked=true' : ''}`);
  out.push(`----Off | ${action(pluginPath, 'set', { key: 'fetchMinutes', value: 0 })}${config.fetchMinutes === 0 ? ' checked=true' : ''}`);
  out.push(`--Open config file | ${action(pluginPath, 'open-config', {})}`);
  return out;
}

/** The whole plugin output for one frame (without the ~~~ separator). */
function renderMenu(model, ctx) {
  const all = [...model.talking, ...model.notSaved, ...model.quiet];
  const longest = Math.max(0, ...all.map((r) => chars(clean(r.name)).length));
  const nameWidth = Math.min(NAME_MAX, Math.max(NAME_MIN, longest));
  const out = [renderBar(model.bar, ctx.frame || 0), '---'];
  const header = (t) => `${t} | ${PLAIN} size=12`;
  if (model.talking.length) {
    out.push(header('Talking now'));
    out.push(...renderRows(model.talking, 0, ctx, nameWidth));
  }
  if (model.notSaved.length) {
    out.push(header('Not saved'));
    out.push(...renderRows(model.notSaved, 0, ctx, nameWidth));
  }
  if (!model.talking.length && !model.notSaved.length) out.push(header('Nothing active, nothing unsaved'));
  out.push('---');
  out.push(`Quiet (${model.quiet.length})`);
  out.push(...renderRows(model.quiet, 1, ctx, nameWidth));
  out.push(...renderSettings(ctx));
  return out.join('\n');
}

module.exports = { renderMenu, renderBar, rowLine, clean, itemText, fit, gitLines, activityWords, SPINNER, C, RESET };
