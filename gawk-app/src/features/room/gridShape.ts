// The Grid's columns and rows for n tiles on a stage of w × h px.
//
// Landscape and square stages keep the square-ish grid Grid always had
// (ceil √n columns). A portrait stage — a phone held upright, the room's
// common case there since phones stopped falling back to Focus — would
// split into side-by-side columns of thin, letterboxed tiles, so there the
// grid picks the column count that shows each 16:9 picture largest, which
// is usually one column of stacked streams. An unmeasured stage (0 × 0)
// keeps the square-ish grid.
const PICTURE = 16 / 9;

export interface GridShape {
  cols: number;
  rows: number;
}

export function gridShape(n: number, w: number, h: number): GridShape {
  const count = Math.max(1, n);
  if (!(w > 0 && h > 0) || h <= w) {
    const cols = Math.ceil(Math.sqrt(count));
    return { cols, rows: Math.ceil(count / cols) };
  }
  let best: GridShape = { cols: 1, rows: count };
  let bestWidth = -1;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    // The width a 16:9 picture gets in one cell; its area follows it.
    const pictureWidth = Math.min(w / cols, (h / rows) * PICTURE);
    // Ties go to fewer columns: fewer empty cells, a taller stack.
    if (pictureWidth > bestWidth + 0.5) {
      best = { cols, rows };
      bestWidth = pictureWidth;
    }
  }
  return best;
}
