// R97 (docs/100 OD1, §5.1): the start card's "Ask before people join",
// remembered on this device like the diagnostics box. Unticked until the
// person ticks it once; storage that refuses means unticked.

import { readStored, writeStored } from '../../../lib/storage';

const CALL_ASK_KEY = 'gawk:call-ask';

export function loadCallAsk(): boolean {
  return readStored(CALL_ASK_KEY) === 'on';
}

export function saveCallAsk(on: boolean): void {
  writeStored(CALL_ASK_KEY, on ? 'on' : 'off');
}
