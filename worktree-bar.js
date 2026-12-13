#!/opt/homebrew/bin/node
// <xbar.title>Worktree Bar</xbar.title>
// <xbar.version>0.1.0</xbar.version>
// <xbar.desc>Which Claude chats are talking now, and which git worktrees hold unsaved work.</xbar.desc>
// <xbar.dependencies>node</xbar.dependencies>
// <swiftbar.type>streamable</swiftbar.type>
// <swiftbar.hideRunInTerminal>true</swiftbar.hideRunInTerminal>
// <swiftbar.hideLastUpdated>true</swiftbar.hideLastUpdated>
// <swiftbar.hideDisablePlugin>true</swiftbar.hideDisablePlugin>
//
// Run with no arguments, it streams the menu to SwiftBar. Menu clicks run it
// again as `worktree-bar.js <action> <args>`.

'use strict';

const util = require('./lib/util');

util.ensurePath();

const LOG = process.env.WORKTREE_BAR_DEBUG ? (m) => process.stderr.write(`[worktree-bar] ${m}\n`) : () => {};

async function main() {
  const [action, arg] = process.argv.slice(2);
  if (action) {
    const { runAction } = require('./lib/actions');
    await runAction(action, arg);
    return;
  }
  stream();
}

function stream() {
  const { Monitor } = require('./lib/monitor');
  const { buildModel } = require('./lib/model');
  const { renderMenu } = require('./lib/render');

  const pluginPath = process.argv[1];
  const SPIN_MS = 166; // about six frames a second, only while something moves
  let frame = 0;
  let lastText = null;
  let pending = null;
  let spinTimer = null;

  process.stdout.on('error', () => process.exit(0)); // SwiftBar went away

  const monitor = new Monitor({ onChange: () => schedule(), log: LOG });

  function schedule() {
    if (pending) return;
    pending = setTimeout(() => { pending = null; emit(); }, 50);
  }

  function emit() {
    const now = Date.now();
    let text;
    try {
      const model = buildModel({ now, ...monitor.snapshot() });
      monitor.setHot(model.talking.filter((r) => r.worktree).map((r) => r.worktree.path));
      text = renderMenu(model, { now, frame, pluginPath, config: monitor.config });
      setSpinning(model.bar.spinning || model.bar.permission); // spinner or hop
    } catch (e) {
      LOG(`render: ${e.stack}`);
      return; // keep the last menu; never show an error in the menu bar
    }
    if (text === lastText) return;
    lastText = text;
    process.stdout.write(`~~~\n${text}\n`);
  }

  function setSpinning(on) {
    if (on && !spinTimer) {
      spinTimer = setInterval(() => { frame++; emit(); }, SPIN_MS);
    } else if (!on && spinTimer) {
      clearInterval(spinTimer);
      spinTimer = null;
    }
  }

  // Ages in the menu ("5 min") change with time alone.
  setInterval(emit, 30 * 1000);

  const quit = () => { monitor.stop(); process.exit(0); };
  process.on('SIGTERM', quit);
  process.on('SIGINT', quit);
  process.on('SIGHUP', quit);

  monitor.start();
  emit();
}

main().catch((e) => {
  LOG(e.stack);
  process.exit(0);
});
