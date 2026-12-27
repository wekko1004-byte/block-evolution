// These rows are solid supports, never gems. Both the game and its drag
// preview must count exactly the same lines above the supports.
export const WALL = 'wall';
export function playHeight(b) {
  let height = b.length;
  while (height && b[height - 1][0] === WALL) height--;
  return height;
}
export function full(b) {
  const height = playHeight(b);
  const rows = [],
    cols = [];
  for (let i = 0; i < height; i++) if (b[i].every(Boolean)) rows.push(i);
  if (height) {
    for (let c = 0; c < 8; c++) {
      let r = 0;
      while (r < height && b[r][c]) r++;
      if (r === height) cols.push(c);
    }
  }
  return { rows, cols, n: rows.length + cols.length };
}

// One formula for the drag preview and the authority. Only the server can
// apply the exchange, using the queued rows still present when a move lands.
export function power(n, combo) {
  if (n < 2) return 0;
  return Math.min(n - 1, 3) + Number(combo >= 3);
}

export function planAttack(n, combo, incoming) {
  const strength = power(n, combo);
  const cancelled = Math.min(incoming, n === 1 ? 1 : strength);
  return { attack: Math.max(0, strength - cancelled), cancelled };
}
