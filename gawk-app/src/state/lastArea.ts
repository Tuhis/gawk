// R102 (docs/105 D8): the last area shared, one per shape of screen, on this
// device. The editor offers it as "Last area"; nothing ever applies it alone.
import { sameShape, type AreaChoice, type Size } from '../media/area';
import { readStored, writeStored } from '../lib/storage';

const KEY = 'gawk:last-areas';
const MAX = 8;

function load(): AreaChoice[] {
  try {
    const list: unknown = JSON.parse(readStored(KEY) ?? '[]');
    return Array.isArray(list) ? list.filter(isChoice) : [];
  } catch {
    return [];
  }
}

const isFraction = (n: unknown) => typeof n === 'number' && n >= 0 && n <= 1;

function isChoice(v: unknown): v is AreaChoice {
  const c = v as AreaChoice | null;
  return (
    [c?.rect?.left, c?.rect?.top, c?.rect?.width, c?.rect?.height].every(isFraction) &&
    typeof c?.source?.width === 'number' &&
    typeof c?.source?.height === 'number'
  );
}

export function lastAreaFor(source: Size): AreaChoice | null {
  return load().find((c) => sameShape(c.source, source)) ?? null;
}

export function rememberArea(choice: AreaChoice): void {
  const others = load().filter((c) => !sameShape(c.source, choice.source));
  writeStored(KEY, JSON.stringify([choice, ...others].slice(0, MAX)));
}
