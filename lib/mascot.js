'use strict';
// The menu bar icon: a small pixel-art mascot, drawn as PNG frames at startup.
// It sits still, or hops (and flashes white) while a chat needs the user.

const { encodePng } = require('./png');

// '#' body, 'o' eye, '.' empty. 14 x 8 cells.
const ART = [
  '..##########..',
  '..##o####o##..',
  '..##o####o##..',
  '##############',
  '..##########..',
  '..##########..',
  '...#.#..#.#...',
  '...#.#..#.#...',
];
const BODY = [217, 119, 87, 255]; // terracotta
const WHITE = [255, 255, 255, 255];
const EYE = [20, 20, 20, 255];

const CELL = 3; // pixels per cell at 2x (1.5 pt)
const COLS = ART[0].length;
const ROWS = 12; // canvas height in cells: room to hop
const REST = 3; // top row of the art when resting
// The hop loop, six frames: up in colour (1-3), back down in white (4-6),
// so it flashes as well as moves.
const HOP = [
  { top: 3, body: 'color' },
  { top: 2, body: 'color' },
  { top: 1, body: 'color' },
  { top: 1, body: 'white' },
  { top: 2, body: 'white' },
  { top: 3, body: 'white' },
];

function draw(top, bodyName) {
  const body = bodyName === 'white' ? WHITE : BODY;
  const w = COLS * CELL;
  const h = ROWS * CELL;
  const px = new Uint8Array(w * h * 4);
  ART.forEach((line, r) => {
    [...line].forEach((ch, c) => {
      const color = ch === '#' ? body : ch === 'o' ? EYE : null;
      if (!color) return;
      for (let dy = 0; dy < CELL; dy++) {
        for (let dx = 0; dx < CELL; dx++) {
          const i = (((top + r) * CELL + dy) * w + c * CELL + dx) * 4;
          px.set(color, i);
        }
      }
    });
  });
  return encodePng(w, h, px, { scale: 2 }).toString('base64');
}

const cache = new Map();
function frameAt(top, body = 'color') {
  const key = `${top}:${body}`;
  if (!cache.has(key)) cache.set(key, draw(top, body));
  return cache.get(key);
}

/** Base64 PNG of the resting mascot. */
const still = () => frameAt(REST);
/** Base64 PNG of hop frame `n` (cycles through the six). */
const hop = (n) => {
  const f = HOP[n % HOP.length];
  return frameAt(f.top, f.body);
};

module.exports = { still, hop, HOP, ART, CELL, ROWS };
