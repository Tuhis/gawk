// What a call's lobby or start card had on when Join (or Start call, or Ask
// to join) was pressed (R98, docs/101 D3). The call reads it once: the voice
// join that the room's first state decides (useCallVoice) takes `mic`, and
// the camera host takes `camera` once the room lets this participant send
// one. In memory only: a reload goes through the lobby again, which says it
// afresh.
//
// It belongs to one room: the lobby's code, or null for the start card's
// call, which has no code until it is minted (and whose CallStarter clears
// the word when it goes without joining). Another room never takes it, so a
// word left behind (a cancelled secret prompt, a failed join) can't open a
// device somewhere the person never asked for one (review of #990).
//
// It says more than gawk:call-mic does. The lobby opened the microphone in
// this page a moment ago, so opening it again cannot prompt, even in a
// browser whose Permissions API cannot be asked (Firefox).

export interface LobbyIntent {
  mic: boolean;
  camera: boolean;
}

let pending: { code: string | null; mic: boolean | null; camera: boolean | null } | null = null;

// `code`: the lobby's room, or null for the call the start card starts.
export function setLobbyIntent(intent: LobbyIntent, code: string | null = null): void {
  pending = { code, mic: intent.mic, camera: intent.camera };
}

function forRoom(code: string): boolean {
  return pending !== null && (pending.code === null || pending.code === code);
}

export function clearLobbyIntent(): void {
  pending = null;
}

// The lobby's word on the microphone for room `code`, once; null when there
// is none (a reload, a creator's rejoin, already taken, another room's).
export function takeLobbyMic(code: string): boolean | null {
  if (pending === null || !forRoom(code)) return null;
  const mic = pending.mic;
  pending.mic = null;
  return mic;
}

// The lobby's word on the camera for room `code`, once; null when there is
// none.
export function takeLobbyCamera(code: string): boolean | null {
  if (pending === null || !forRoom(code)) return null;
  const camera = pending.camera;
  pending.camera = null;
  return camera;
}
