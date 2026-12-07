// Whether the room view may report to telemetry (R93, docs/97 D1–D4, §5.1).
//
// Streams keep docs/33's always-on collection. A call (a room with
// ROOM_CAP_CAMERA) reports unless the person unticked "Send anonymous
// diagnostics" in the lobby or on the start card. The answer is remembered in
// this browser as `on` or `off`; anything else, nothing at all or a store that
// cannot be read is a question never answered, and that reports, as the box
// starts ticked (D3, OD1). Only `off` closes the gate.
//
// The gate is read where a collector would begin(): a closed gate means
// begin() is never called, so the collector makes no request at all.

import { useRoomStore, roomHasCameras } from '../../state/roomStore';
import { bytesToHex } from '../../transport/connection';
import type { RoomState } from '../../transport/wire';
import { mintChainId, type TelemetryCollector } from '../../lib/telemetry';
import { readStored, writeStored } from '../../lib/storage';
import { resolvedUrlIsDefault, useTransportStore } from '../../state/transportStore';

export const CALL_DIAGNOSTICS_KEY = 'gawk:call-diagnostics';

// The remembered answer: true for `on`, false for `off`, null when never
// answered (or unreadable).
export function loadCallDiagnostics(): boolean | null {
  const v = readStored(CALL_DIAGNOSTICS_KEY);
  if (v === 'on') return true;
  if (v === 'off') return false;
  return unsaved;
}

// An answer given on this page that the store refused (blocked site data, a
// private mode): it holds for the page's life, so an untick that could not be
// saved still closes the gate instead of reading as never answered.
let unsaved: boolean | null = null;

// Written when the lobby's or the start card's form is submitted, ticked or
// not (D2).
export function saveCallDiagnostics(on: boolean): void {
  const value = on ? 'on' : 'off';
  writeStored(CALL_DIAGNOSTICS_KEY, value);
  unsaved = readStored(CALL_DIAGNOSTICS_KEY) === value ? null : on;
}

// For tests: forget an answer the store refused.
export function resetCallDiagnosticsForTests(): void {
  unsaved = null;
}

// Pure: the room view may report in this room. Rooms without cameras never
// consult the stored choice (D1).
export function telemetryAllowedIn(snapshot: RoomState | null): boolean {
  return !roomHasCameras(snapshot) || loadCallDiagnostics() !== false;
}

// The gate as it stands now, for code that begins a collector outside React
// (the camera publisher, a face).
export function callTelemetryAllowed(): boolean {
  return telemetryAllowedIn(useRoomStore.getState().snapshot);
}

// The gate for a component: it follows the room's capabilities, which the
// first RoomState carries before any tile, face or camera dials (D4).
export function useCallTelemetryGate(): boolean {
  return useRoomStore((s) => telemetryAllowedIn(s.snapshot));
}

// The room's HMAC'd key in hex, never the code; null before a RoomState.
export function currentRoomKey(): string | null {
  const snapshot = useRoomStore.getState().snapshot;
  return snapshot && snapshot.key.length > 0 ? bytesToHex(snapshot.key) : null;
}

// The page's chain in a call (docs/97 D12): one random handle shared by the
// call session, the camera and every face this page opens in one room, so the
// dashboard draws them as one participant. Memory only, and a new one for
// another room: it links one person's sessions inside one call, nothing wider.
let chain: { roomKey: string; id: string | null } | null = null;

export function callChainId(roomKey: string | null): string | null {
  if (roomKey === null || roomKey === '') return null;
  if (chain === null || chain.roomKey !== roomKey) chain = { roomKey, id: mintChainId() };
  return chain.id;
}

// A relay-advertised ingest URL for one of the room view's collectors, as the
// stream viewer adopts it (useViewerConnection): the collector sends there,
// and the in-session disclosure flips for a relay that is not the default.
// Only called behind an open gate: nothing reports behind a closed one.
export function adoptAdvertisedUrl<T>(collector: TelemetryCollector<T>, url: string): void {
  if (url === '') return;
  collector.setAdvertisedUrl(url);
  if (!resolvedUrlIsDefault()) useTransportStore.getState().setForeignTelemetryActive(true);
}

// For tests: forget the chain.
export function resetCallChainForTests(): void {
  chain = null;
}
