// The root font size in px: the chrome bands are in rem (docs/87 D10).
export function rootFontPx(): number {
  if (typeof document === 'undefined') return 16;
  const px = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(px) && px > 0 ? px : 16;
}
