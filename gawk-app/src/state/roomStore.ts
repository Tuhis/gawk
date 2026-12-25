// The live room snapshot and the control session's status, which the room
// screen renders from. Not persisted: a room is rebuilt from the relay's
// RoomState on every (re)connect, never merged with a stale copy.
//
// The delta application is a pure function (applyRoomEvent) so the store
// stays a thin holder and the event semantics have a unit test each.

import { create } from 'zustand';

import type { RoomFailureKind } from '../transport/room-session';
import {
  ROOM_EVENT_ATTACHMENT_ADDED,
  ROOM_EVENT_ATTACHMENT_REMOVED,
  ROOM_EVENT_ATTACHMENT_UPDATED,
  ROOM_EVENT_COMMAND_REJECTED,
  ROOM_EVENT_PARTICIPANT_JOINED,
  ROOM_EVENT_PARTICIPANT_LEFT,
  ROOM_EVENT_PARTICIPANT_UPDATED,
  ROOM_EVENT_ROOM_ENDING,
  ROOM_EVENT_CAMERA_ROSTER_UPDATED,
  ROOM_EVENT_CAMERA_TICKET,
  ROOM_EVENT_CAMERA_VIEW_TICKET,
  ROOM_EVENT_TELEMETRY_HELLO,
  ROOM_EVENT_KNOCK_QUEUE,
  ROOM_EVENT_KNOCK_ANSWERED,
  ROOM_EVENT_ASK_TO_JOIN,
  ROOM_EVENT_PASS,
  ROOM_EVENT_REMOVED,
  ROOM_EVENT_SHARE_HANDOFF,
  ROOM_EVENT_COMPANION_KEY,
  ROOM_EVENT_SHARE_ENDED,
  ROOM_EVENT_REPORT_ACK,
  ROOM_EVENT_STREAM_OWNERS,
  ROOM_EVENT_VOICE_LISTENING,
  ROOM_EVENT_VOICE_PRIVACY,
  ROOM_EVENT_VOICE_ROSTER_UPDATED,
  ROOM_EVENT_VOICE_TICKET,
  ROOM_ASK_FLAG_KEEPER,
  ROOM_ASK_FLAG_ON,
  ROOM_CAP_ASK,
  ROOM_CAP_CAMERA,
  ROOM_CAP_VOICE,
  ROOM_VOICE_PRIVACY_FLAG_PRIVATE,
  ROOM_VOICE_ROSTER_FLAG_AVAILABLE,
  ROOM_STATE_FLAG_ATTACH_OK,
  ROOM_STATE_FLAG_CREATOR,
  ROOM_STATE_FLAG_DYNAMIC,
  type RelayIdentityMessage,
  type RoomCamera,
  type RoomEvent,
  type RoomKnockEntry,
  type RoomState,
  type RoomStreamOwner,
  type VoiceRosterEntry,
} from '../transport/wire';

export type RoomStatus =
  | 'idle'
  | 'connecting'
  | 'joined'
  | 'reconnecting'
  // 4007: the room ended (endReason says why, when the relay said).
  | 'ended'
  // A terminal failure (errorKind says which).
  | 'error';

export interface RoomRejection {
  command: number;
  reason: number;
  message: string;
}

// The last attachment the relay removed — the room screen's toast source.
export interface RoomRemoval {
  broadcastId: string;
  label: string;
  reason: number; // ROOM_DETACH_REASON_*
  at: number;
}

// R97 (docs/100 D10, D26): the room's Ask to join setting as the last
// AskToJoin event told it, and whether this participant is a keeper (may
// switch it and remove people).
export interface RoomAskToJoin {
  on: boolean;
  keeper: boolean;
}

// R97 (docs/100 D5): one knock's outcome, as KnockAnswered told it, with the
// knocker's name as the queue last showed it ('' when it never did).
export interface RoomKnockAnswer {
  knockId: number;
  outcome: number; // ROOM_KNOCK_OUTCOME_*
  by: number; // the participant who answered; 0 for cancelled and expired
  name: string;
  at: number;
}

// R97 (docs/100 §5.11): the last ShareEnded told to this participant.
export interface RoomShareEnd {
  reason: number; // ROOM_SHARE_ENDED_*
  at: number;
}

export interface RoomStoreState {
  status: RoomStatus;
  snapshot: RoomState | null;
  retryNote: string | null;
  endReason: number | null;
  errorKind: RoomFailureKind | null;
  errorMessage: string | null;
  lastRejection: RoomRejection | null;
  lastRemoval: RoomRemoval | null;
  // R79 (docs/80 D15, §11.1 C2): who is in the room's Mumble channel, from
  // the last VoiceRosterUpdated (a snapshot, replaced whole). Null until one
  // arrives. Kept across a RoomState that still advertises voice (the relay
  // sends a fresh roster right after it), dropped with one that does not.
  voiceRoster: VoiceRosterEntry[] | null;
  // The roster's Available flag: the bridge watches the channel right now.
  voiceAvailable: boolean;
  // R91 (docs/95 D13, D14): the room's Mumble channel was read back as
  // locked by every voice session in it, from the last VoicePrivacy event.
  // False until one says so, and false again with every RoomState: the
  // relay sends the event after each one, in rooms that asked for the lock.
  voicePrivate: boolean;
  // R91 CL11 (docs/95 OD15): the participants whose voice session is
  // listen-only (they hear the room and have no microphone on), by
  // participant ID, from the last VoiceListening event. Empty until one
  // names someone, and empty again with every RoomState: the relay sends
  // the event after each one while anyone is listening.
  voiceListening: number[];
  // R89 (docs/93 D2, D4): the room's cameras and who owns each stream, from
  // the last CameraRosterUpdated (a snapshot, replaced whole, never merged).
  // Null until one arrives; dropped with a RoomState that does not carry
  // ROOM_CAP_CAMERA (a static room's cameras were turned off, D25).
  cameraRoster: RoomCamera[] | null;
  streamOwners: RoomStreamOwner[];
  // R97 (docs/100 D10): Ask to join. The setting, null until an AskToJoin
  // event says it (and dropped with a RoomState without ROOM_CAP_ASK or
  // cameras: such a room never asks this client anything).
  askToJoin: RoomAskToJoin | null;
  // Who waits to be let in, oldest first, from the last KnockQueue (a
  // snapshot, replaced whole; emptied by every RoomState, which the relay
  // follows with a fresh queue) and when it arrived (ms).
  knocks: RoomKnockEntry[];
  knocksAt: number;
  // The names of knocks seen lately, by knock ID: a KnockAnswered may come
  // after the queue that dropped its knock.
  knockNames: Record<number, string>;
  lastKnockAnswer: RoomKnockAnswer | null;
  // A keeper removed this participant (docs/100 D13). Status is 'ended'.
  removed: boolean;
  lastShareEnded: RoomShareEnd | null;
  // Which connection of the control session this state came over: bumped on
  // every (re)connect, never reset. A reconnected session is a new
  // participant (docs/93 D6), so the camera and view-ticket code compare it.
  connection: number;
  // How many RoomStates were taken, ever; never reset. A second one on the
  // same connection is a resync, which is how a home move that kept this
  // participant's ID shows (docs/93 §5.2): the camera and view-ticket code
  // compare it.
  states: number;

  // The control session (re)connected; a RoomState follows.
  noteConnected: () => void;
  setStatus: (status: RoomStatus, retryNote?: string | null) => void;
  replaceState: (state: RoomState) => void;
  applyEvent: (ev: RoomEvent) => void;
  setEnded: (reason: number | null) => void;
  setError: (kind: RoomFailureKind, message: string) => void;
  setRemoved: () => void;
  clearRejection: () => void;
  // R100 (docs/103 D3, D19): the relay's identity on the control session,
  // null until (and unless) it sends one. Report is offered only when it has
  // the reports bit.
  relayIdentity: RelayIdentityMessage | null;
  setRelayIdentity: (identity: RelayIdentityMessage) => void;
  reset: () => void;
}

// Pure: the snapshot after one delta. Unknown kinds leave it untouched.
export function applyRoomEvent(state: RoomState, ev: RoomEvent): RoomState {
  switch (ev.kind) {
    case ROOM_EVENT_PARTICIPANT_JOINED:
    case ROOM_EVENT_PARTICIPANT_UPDATED: {
      const p = ev.participant;
      const idx = state.participants.findIndex((x) => x.id === p.id);
      const participants = [...state.participants];
      if (idx === -1) participants.push(p);
      else participants[idx] = p;
      return { ...state, seq: ev.seq, participants };
    }
    case ROOM_EVENT_PARTICIPANT_LEFT:
      return {
        ...state,
        seq: ev.seq,
        participants: state.participants.filter((x) => x.id !== ev.participant.id),
      };
    case ROOM_EVENT_ATTACHMENT_ADDED:
    case ROOM_EVENT_ATTACHMENT_UPDATED: {
      const a = ev.attachment;
      const idx = state.attachments.findIndex((x) => x.broadcastId === a.broadcastId);
      const attachments = [...state.attachments];
      if (idx === -1) attachments.push(a);
      else attachments[idx] = a;
      return { ...state, seq: ev.seq, attachments };
    }
    case ROOM_EVENT_ATTACHMENT_REMOVED:
      return {
        ...state,
        seq: ev.seq,
        attachments: state.attachments.filter((x) => x.broadcastId !== ev.attachment.broadcastId),
      };
    case ROOM_EVENT_ROOM_ENDING:
    case ROOM_EVENT_COMMAND_REJECTED:
    case ROOM_EVENT_VOICE_TICKET:
    case ROOM_EVENT_VOICE_ROSTER_UPDATED:
    case ROOM_EVENT_VOICE_PRIVACY:
    case ROOM_EVENT_VOICE_LISTENING:
    case ROOM_EVENT_CAMERA_TICKET:
    case ROOM_EVENT_CAMERA_ROSTER_UPDATED:
    case ROOM_EVENT_CAMERA_VIEW_TICKET:
    case ROOM_EVENT_TELEMETRY_HELLO:
    case ROOM_EVENT_KNOCK_QUEUE:
    case ROOM_EVENT_KNOCK_ANSWERED:
    case ROOM_EVENT_ASK_TO_JOIN:
    case ROOM_EVENT_PASS:
    case ROOM_EVENT_REMOVED:
    case ROOM_EVENT_SHARE_HANDOFF:
    case ROOM_EVENT_COMPANION_KEY:
    case ROOM_EVENT_SHARE_ENDED:
    case ROOM_EVENT_REPORT_ACK:
    case ROOM_EVENT_STREAM_OWNERS:
      return state;
  }
}

// R79: the room advertises voice (docs/80 D12). Without it there is no voice
// UI at all.
export function roomHasVoice(s: RoomState | null): boolean {
  return s !== null && (s.caps & ROOM_CAP_VOICE) !== 0;
}

// R89 (docs/93 D3, D25): the room has cameras AND this participant asked for
// them. Without it there is no camera UI at all. A later RoomState may add or
// drop the bit (a static room's setting).
export function roomHasCameras(s: RoomState | null): boolean {
  return s !== null && (s.caps & ROOM_CAP_CAMERA) !== 0;
}

// The roster entry of one participant's camera, or null.
export function cameraOf(roster: RoomCamera[] | null, participantId: number): RoomCamera | null {
  return roster?.find((c) => c.participantId === participantId) ?? null;
}

// Who attached a stream (docs/93 D4), or null when the roster does not say.
export function streamOwnerOf(owners: RoomStreamOwner[], broadcastId: string): number | null {
  return owners.find((o) => o.broadcastId === broadcastId)?.participantId ?? null;
}

export function isDynamicRoom(s: RoomState | null): boolean {
  return s !== null && (s.flags & ROOM_STATE_FLAG_DYNAMIC) !== 0;
}

export function isRoomCreator(s: RoomState | null): boolean {
  return s !== null && (s.flags & ROOM_STATE_FLAG_CREATOR) !== 0;
}

export function mayAttach(s: RoomState | null): boolean {
  return s !== null && (s.flags & ROOM_STATE_FLAG_ATTACH_OK) !== 0;
}

// R97: this client asked for Ask to join and the relay granted the bit.
export function roomUnderstandsAsk(s: RoomState | null): boolean {
  return s !== null && (s.caps & ROOM_CAP_ASK) !== 0;
}

// The one empty set: a RoomState that clears nobody changes nothing a
// component selects.
const NOBODY_LISTENING: number[] = [];
const NOBODY_WAITING: RoomKnockEntry[] = [];
// How many knock names are kept for late KnockAnswered events.
const KNOCK_NAMES_KEPT = 64;

const INITIAL = {
  status: 'idle' as RoomStatus,
  snapshot: null,
  retryNote: null,
  endReason: null,
  errorKind: null,
  errorMessage: null,
  lastRejection: null,
  lastRemoval: null,
  voiceRoster: null as VoiceRosterEntry[] | null,
  voiceAvailable: false,
  voicePrivate: false,
  voiceListening: NOBODY_LISTENING,
  cameraRoster: null as RoomCamera[] | null,
  streamOwners: [] as RoomStreamOwner[],
  askToJoin: null as RoomAskToJoin | null,
  knocks: NOBODY_WAITING,
  knocksAt: 0,
  knockNames: {} as Record<number, string>,
  lastKnockAnswer: null as RoomKnockAnswer | null,
  removed: false,
  lastShareEnded: null as RoomShareEnd | null,
  relayIdentity: null as RelayIdentityMessage | null,
};

export const useRoomStore = create<RoomStoreState>((set, get) => ({
  ...INITIAL,

  setStatus: (status, retryNote = null) => set({ status, retryNote }),

  connection: 0,

  noteConnected: () => set((s) => ({ connection: s.connection + 1 })),

  states: 0,

  replaceState: (snapshot) =>
    set((s) => ({
      states: s.states + 1,
      snapshot,
      status: 'joined',
      retryNote: null,
      voicePrivate: false,
      voiceListening: NOBODY_LISTENING,
      ...(roomHasVoice(snapshot) ? {} : { voiceRoster: null, voiceAvailable: false }),
      ...(roomHasCameras(snapshot) ? {} : { cameraRoster: null, streamOwners: [] }),
      // R97: a RoomState clears the waiting list (a fresh one follows it).
      // The setting stays until its own event, unless this room can no
      // longer ask this client anything.
      knocks: NOBODY_WAITING,
      ...(roomHasCameras(snapshot) && roomUnderstandsAsk(snapshot) ? {} : { askToJoin: null }),
    })),

  applyEvent: (ev) => {
    const s = get();
    if (ev.kind === ROOM_EVENT_COMMAND_REJECTED) {
      set({ lastRejection: { command: ev.command, reason: ev.reason, message: ev.message } });
      return;
    }
    if (ev.kind === ROOM_EVENT_ROOM_ENDING) {
      set({ endReason: ev.reason });
      return;
    }
    if (ev.kind === ROOM_EVENT_VOICE_ROSTER_UPDATED) {
      set({
        voiceRoster: ev.voiceRoster,
        voiceAvailable: (ev.voiceFlags & ROOM_VOICE_ROSTER_FLAG_AVAILABLE) !== 0,
      });
      return;
    }
    if (ev.kind === ROOM_EVENT_VOICE_PRIVACY) {
      set({ voicePrivate: (ev.voicePrivacyFlags & ROOM_VOICE_PRIVACY_FLAG_PRIVATE) !== 0 });
      return;
    }
    if (ev.kind === ROOM_EVENT_VOICE_LISTENING) {
      set({ voiceListening: ev.voiceListening.length === 0 ? NOBODY_LISTENING : ev.voiceListening });
      return;
    }
    if (ev.kind === ROOM_EVENT_CAMERA_ROSTER_UPDATED) {
      set({ cameraRoster: ev.cameras, streamOwners: ev.streamOwners });
      return;
    }
    // R100 (docs/103 D18): the same owner list, in every room. What a
    // person's block hides their streams through.
    if (ev.kind === ROOM_EVENT_STREAM_OWNERS) {
      set({ streamOwners: ev.streamOwners });
      return;
    }
    if (ev.kind === ROOM_EVENT_ASK_TO_JOIN) {
      set({
        askToJoin: { on: (ev.askFlags & ROOM_ASK_FLAG_ON) !== 0, keeper: (ev.askFlags & ROOM_ASK_FLAG_KEEPER) !== 0 },
      });
      return;
    }
    if (ev.kind === ROOM_EVENT_KNOCK_QUEUE) {
      const knockNames = { ...s.knockNames };
      for (const k of ev.knocks) knockNames[k.knockId] = k.nickname;
      const ids = Object.keys(knockNames);
      for (const id of ids.slice(0, Math.max(0, ids.length - KNOCK_NAMES_KEPT))) delete knockNames[Number(id)];
      set({ knocks: ev.knocks.length === 0 ? NOBODY_WAITING : ev.knocks, knocksAt: Date.now(), knockNames });
      return;
    }
    if (ev.kind === ROOM_EVENT_KNOCK_ANSWERED) {
      set({
        lastKnockAnswer: {
          knockId: ev.knockId,
          outcome: ev.knockOutcome,
          by: ev.knockBy,
          name: s.knockNames[ev.knockId] ?? '',
          at: Date.now(),
        },
        // The answer is final: the knock leaves the list now, whether or
        // not a new queue follows.
        knocks: s.knocks.some((k) => k.knockId === ev.knockId)
          ? s.knocks.filter((k) => k.knockId !== ev.knockId)
          : s.knocks,
      });
      return;
    }
    if (ev.kind === ROOM_EVENT_SHARE_ENDED) {
      set({ lastShareEnded: { reason: ev.reason, at: Date.now() } });
      return;
    }
    if (s.snapshot === null) return;
    const patch: Partial<RoomStoreState> = { snapshot: applyRoomEvent(s.snapshot, ev) };
    if (ev.kind === ROOM_EVENT_ATTACHMENT_REMOVED) {
      const gone = s.snapshot.attachments.find((a) => a.broadcastId === ev.attachment.broadcastId);
      patch.lastRemoval = {
        broadcastId: ev.attachment.broadcastId,
        label: gone?.label ?? '',
        reason: ev.reason,
        at: Date.now(),
      };
    }
    set(patch);
  },

  setEnded: (reason) => set((s) => ({ status: 'ended', retryNote: null, endReason: reason ?? s.endReason })),

  setError: (kind, message) => set({ status: 'error', retryNote: null, errorKind: kind, errorMessage: message }),

  setRemoved: () => set({ status: 'ended', retryNote: null, removed: true, knocks: NOBODY_WAITING }),

  clearRejection: () => set({ lastRejection: null }),

  setRelayIdentity: (relayIdentity) => set({ relayIdentity }),

  reset: () => set({ ...INITIAL }),
}));
