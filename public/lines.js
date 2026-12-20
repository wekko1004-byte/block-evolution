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
