// What a call's lobby or start card had on when Join (or Start call, or Ask
// to join) was pressed (R98, docs/101 D3). The call reads it once: the voice
// join that the room's first state decides (useCallVoice) takes `mic`, and
// the camera host takes `camera` once the room lets this participant send
// one. In memory only: a reload goes through the lobby again, which says it
// afresh.
//
// It says more than gawk:call-mic does. The lobby opened the microphone in
// this page a moment ago, so opening it again cannot prompt, even in a
// browser whose Permissions API cannot be asked (Firefox).

export interface LobbyIntent {
  mic: boolean;
  camera: boolean;
}

let pending: { mic: boolean | null; camera: boolean | null } | null = null;

export function setLobbyIntent(intent: LobbyIntent): void {
  pending = { mic: intent.mic, camera: intent.camera };
}

export function clearLobbyIntent(): void {
  pending = null;
}

// The lobby's word on the microphone, once; null when there is none (a
// reload, a creator's rejoin, or already taken).
export function takeLobbyMic(): boolean | null {
  if (pending === null) return null;
  const mic = pending.mic;
  pending.mic = null;
  return mic;
}

// The lobby's word on the camera, once; null when there is none.
export function takeLobbyCamera(): boolean | null {
  if (pending === null) return null;
  const camera = pending.camera;
  pending.camera = null;
  return camera;
}
