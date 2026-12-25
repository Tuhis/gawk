// The test switch for cutting a shared area without a copy (docs/105 PA0).
// Per browser, off by default. #/debug/area-crop turns it on, and only after
// its check of the captured screen has passed there.
import type { AreaCrop } from '../media/preprocess';
import { readStored, writeStored } from '../lib/storage';

const KEY = 'gawk:area-crop';

export function areaCropSetting(): AreaCrop {
  return readStored(KEY) === 'direct' ? 'direct' : 'copy';
}

export function setAreaCrop(crop: AreaCrop): void {
  writeStored(KEY, crop === 'direct' ? crop : null);
}
