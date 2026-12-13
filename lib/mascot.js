'use strict';
// The menu bar icon: a small pixel-art mascot, drawn as PNG frames at startup.
// It sits still, or hops while a chat needs the user.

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
const EYE = [20, 20, 20, 255];

const CELL = 3; // pixels per cell at 2x (1.5 pt)
const COLS = ART[0].length;
const ROWS = 12; // canvas height in cells: room to hop
const REST = 3; // top row of the art when resting
// One hop, then a pause on the ground.
const HOP = [3, 2, 1, 1, 2, 3, 3, 3];

function draw(top) {
  const w = COLS * CELL;
  const h = ROWS * CELL;
  const px = new Uint8Array(w * h * 4);
  ART.forEach((line, r) => {
    [...line].forEach((ch, c) => {
      const color = ch === '#' ? BODY : ch === 'o' ? EYE : null;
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
function frameAt(top) {
  if (!cache.has(top)) cache.set(top, draw(top));
  return cache.get(top);
}

/** Base64 PNG of the resting mascot. */
const still = () => frameAt(REST);
/** Base64 PNG of hop frame `n` (cycles). */
const hop = (n) => frameAt(HOP[n % HOP.length]);

module.exports = { still, hop, HOP, ART, CELL, ROWS };
