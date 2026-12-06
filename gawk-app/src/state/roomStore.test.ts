import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyRoomEvent,
  cameraOf,
  isDynamicRoom,
  isRoomCreator,
  mayAttach,
  roomHasCameras,
  roomHasVoice,
  streamOwnerOf,
  useRoomStore,
} from './roomStore';
import {
  ROOM_CAP_CAMERA,
  ROOM_CAP_VOICE,
  ROOM_EVENT_CAMERA_ROSTER_UPDATED,
  ROOM_CLIENT_WEB_VIEWER,
  ROOM_COMMAND_ATTACH,
  ROOM_EVENT_VOICE_LISTENING,
  ROOM_EVENT_VOICE_PRIVACY,
  ROOM_EVENT_VOICE_ROSTER_UPDATED,
  ROOM_EVENT_VOICE_TICKET,
  ROOM_VOICE_PRIVACY_FLAG_PRIVATE,
  ROOM_VOICE_ROSTER_FLAG_AVAILABLE,
  ROOM_DETACH_REASON_CREATOR,
  ROOM_END_REASON_EMPTY,
  ROOM_EVENT_ATTACHMENT_ADDED,
  ROOM_EVENT_ATTACHMENT_REMOVED,
  ROOM_EVENT_ATTACHMENT_UPDATED,
  ROOM_EVENT_COMMAND_REJECTED,
  ROOM_EVENT_PARTICIPANT_JOINED,
  ROOM_EVENT_PARTICIPANT_LEFT,
  ROOM_EVENT_PARTICIPANT_UPDATED,
  ROOM_EVENT_ROOM_ENDING,
  ROOM_REJECT_LIMIT,
  ROOM_STATE_FLAG_ATTACH_OK,
  ROOM_STATE_FLAG_CREATOR,
  ROOM_STATE_FLAG_DYNAMIC,
  type RoomState,
} from '../transport/wire';

function state(over: Partial<RoomState> = {}): RoomState {
  return {
    flags: 0,
    caps: 0,
    seq: 5,
    yourId: 1,
    code: 'AB2CD3',
    displayName: '',
    creatorToken: new Uint8Array(0),
    key: new Uint8Array(0),
    attachments: [{ broadcastId: 'ABCDEF', label: 'tuhis', live: true, viewerCount: 1 }],
    participants: [{ id: 1, kind: ROOM_CLIENT_WEB_VIEWER, flags: 0, nickname: 'me', identity: '' }],
    ...over,
  };
}

const p = (id: number, nickname = `p${id}`) => ({
  id,
  kind: ROOM_CLIENT_WEB_VIEWER,
  flags: 0,
  nickname,
  identity: '',
});

describe('applyRoomEvent', () => {
  it('upserts participants and removes on left', () => {
    let s = applyRoomEvent(state(), { seq: 6, kind: ROOM_EVENT_PARTICIPANT_JOINED, participant: p(2) });
    expect(s.participants.map((x) => x.id)).toEqual([1, 2]);
    s = applyRoomEvent(s, { seq: 7, kind: ROOM_EVENT_PARTICIPANT_UPDATED, participant: p(2, 'renamed') });
    expect(s.participants[1].nickname).toBe('renamed');
    expect(s.participants).toHaveLength(2);
    s = applyRoomEvent(s, { seq: 8, kind: ROOM_EVENT_PARTICIPANT_LEFT, participant: { id: 2 } });
    expect(s.participants.map((x) => x.id)).toEqual([1]);
    expect(s.seq).toBe(8);
  });

  it('upserts attachments and removes on removed', () => {
    let s = applyRoomEvent(state(), {
      seq: 6,
      kind: ROOM_EVENT_ATTACHMENT_ADDED,
      attachment: { broadcastId: 'GHJKMN', label: 'second', live: true, viewerCount: 0 },
    });
    expect(s.attachments).toHaveLength(2);
    s = applyRoomEvent(s, {
      seq: 7,
      kind: ROOM_EVENT_ATTACHMENT_UPDATED,
      attachment: { broadcastId: 'ABCDEF', label: 'tuhis', live: false, viewerCount: 4 },
    });
    expect(s.attachments[0]).toEqual({ broadcastId: 'ABCDEF', label: 'tuhis', live: false, viewerCount: 4 });
    s = applyRoomEvent(s, {
      seq: 8,
      kind: ROOM_EVENT_ATTACHMENT_REMOVED,
      attachment: { broadcastId: 'ABCDEF' },
      reason: ROOM_DETACH_REASON_CREATOR,
    });
    expect(s.attachments.map((a) => a.broadcastId)).toEqual(['GHJKMN']);
  });

  it('leaves the snapshot alone for ending and rejection', () => {
    const s = state();
    expect(applyRoomEvent(s, { seq: 6, kind: ROOM_EVENT_ROOM_ENDING, reason: ROOM_END_REASON_EMPTY })).toBe(s);
    expect(
      applyRoomEvent(s, {
        seq: 5,
        kind: ROOM_EVENT_COMMAND_REJECTED,
        command: ROOM_COMMAND_ATTACH,
        reason: ROOM_REJECT_LIMIT,
        message: 'full',
      }),
    ).toBe(s);
  });
});

describe('flag helpers', () => {
  it('read the grants off the snapshot', () => {
    expect(isDynamicRoom(null)).toBe(false);
    expect(isDynamicRoom(state({ flags: ROOM_STATE_FLAG_DYNAMIC }))).toBe(true);
    expect(isRoomCreator(state({ flags: ROOM_STATE_FLAG_CREATOR }))).toBe(true);
    expect(isRoomCreator(state())).toBe(false);
    expect(mayAttach(state({ flags: ROOM_STATE_FLAG_ATTACH_OK }))).toBe(true);
    expect(mayAttach(state())).toBe(false);
  });
});

describe('useRoomStore', () => {
  beforeEach(() => useRoomStore.getState().reset());

  it('replaceState marks joined and clears the retry note', () => {
    useRoomStore.getState().setStatus('reconnecting', 'Reconnecting…');
    useRoomStore.getState().replaceState(state());
    const s = useRoomStore.getState();
    expect(s.status).toBe('joined');
    expect(s.retryNote).toBeNull();
    expect(s.snapshot?.code).toBe('AB2CD3');
  });

  it('records a rejection and a removal (with the label the snapshot knew) beside the snapshot', () => {
    const st = useRoomStore.getState();
    st.replaceState(state());
    st.applyEvent({
      seq: 5,
      kind: ROOM_EVENT_COMMAND_REJECTED,
      command: ROOM_COMMAND_ATTACH,
      reason: ROOM_REJECT_LIMIT,
      message: 'full',
    });
    expect(useRoomStore.getState().lastRejection).toEqual({
      command: ROOM_COMMAND_ATTACH,
      reason: ROOM_REJECT_LIMIT,
      message: 'full',
    });
    st.clearRejection();
    expect(useRoomStore.getState().lastRejection).toBeNull();
    st.applyEvent({
      seq: 6,
      kind: ROOM_EVENT_ATTACHMENT_REMOVED,
      attachment: { broadcastId: 'ABCDEF' },
      reason: ROOM_DETACH_REASON_CREATOR,
    });
    const after = useRoomStore.getState();
    expect(after.snapshot?.attachments).toEqual([]);
    expect(after.lastRemoval).toMatchObject({ broadcastId: 'ABCDEF', label: 'tuhis', reason: ROOM_DETACH_REASON_CREATOR });
  });

  it('keeps the RoomEnding reason for the 4007 that follows', () => {
    const st = useRoomStore.getState();
    st.replaceState(state());
    st.applyEvent({ seq: 6, kind: ROOM_EVENT_ROOM_ENDING, reason: ROOM_END_REASON_EMPTY });
    st.setEnded(null);
    expect(useRoomStore.getState().status).toBe('ended');
    expect(useRoomStore.getState().endReason).toBe(ROOM_END_REASON_EMPTY);
  });

  it('an event before any snapshot is ignored, an error is terminal', () => {
    const st = useRoomStore.getState();
    st.applyEvent({ seq: 1, kind: ROOM_EVENT_PARTICIPANT_JOINED, participant: p(2) });
    expect(useRoomStore.getState().snapshot).toBeNull();
    st.setError('full', 'The room is full');
    expect(useRoomStore.getState()).toMatchObject({ status: 'error', errorKind: 'full' });
  });
});

// R79 (docs/80 D15, §11.1 C2): the voice roster is its own snapshot.
describe('room store voice roster', () => {
  beforeEach(() => useRoomStore.getState().reset());
  const roster = (voiceFlags: number) => ({
    seq: 5,
    kind: ROOM_EVENT_VOICE_ROSTER_UPDATED,
    voiceFlags,
    voiceRoster: [{ session: 3, kind: 0, participantId: 0, flags: 0, name: 'bob' }],
  });

  it('replaces the roster whole and keeps the availability flag', () => {
    const st = useRoomStore.getState();
    st.replaceState(state({ caps: ROOM_CAP_VOICE }));
    expect(roomHasVoice(useRoomStore.getState().snapshot)).toBe(true);
    st.applyEvent(roster(ROOM_VOICE_ROSTER_FLAG_AVAILABLE) as Parameters<typeof st.applyEvent>[0]);
    expect(useRoomStore.getState().voiceRoster?.map((e) => e.name)).toEqual(['bob']);
    expect(useRoomStore.getState().voiceAvailable).toBe(true);
    // The snapshot (and its seq) is untouched: the event is out of sequence.
    expect(useRoomStore.getState().snapshot?.seq).toBe(5);
    st.applyEvent({ ...roster(0), voiceRoster: [] } as Parameters<typeof st.applyEvent>[0]);
    expect(useRoomStore.getState().voiceRoster).toEqual([]);
    expect(useRoomStore.getState().voiceAvailable).toBe(false);
  });

  it('keeps the roster over a RoomState that still has voice, drops it with one that does not', () => {
    const st = useRoomStore.getState();
    st.replaceState(state({ caps: ROOM_CAP_VOICE }));
    st.applyEvent(roster(ROOM_VOICE_ROSTER_FLAG_AVAILABLE) as Parameters<typeof st.applyEvent>[0]);
    st.replaceState(state({ caps: ROOM_CAP_VOICE, seq: 9 }));
    expect(useRoomStore.getState().voiceRoster).toHaveLength(1);
    st.replaceState(state({ caps: 0 }));
    expect(useRoomStore.getState().voiceRoster).toBeNull();
    expect(roomHasVoice(useRoomStore.getState().snapshot)).toBe(false);
    expect(roomHasVoice(null)).toBe(false);
  });

  it('applyRoomEvent leaves the snapshot alone for both voice events', () => {
    const s = state();
    expect(applyRoomEvent(s, roster(1) as Parameters<typeof applyRoomEvent>[1])).toBe(s);
    expect(
      applyRoomEvent(s, { seq: 5, kind: ROOM_EVENT_VOICE_TICKET, voiceUrl: 'https://b', voiceTicket: new Uint8Array([1]) }),
    ).toBe(s);
  });
});

// R91 (docs/95 D13, D14): the private mark follows the VoicePrivacy event.
describe('room store voice privacy', () => {
  beforeEach(() => useRoomStore.getState().reset());
  const privacy = (voicePrivacyFlags: number) => ({ seq: 5, kind: ROOM_EVENT_VOICE_PRIVACY, voicePrivacyFlags }) as const;

  it('is false until an event says private, and false again when one says not', () => {
    const st = useRoomStore.getState();
    st.replaceState(state({ caps: ROOM_CAP_VOICE | ROOM_CAP_CAMERA }));
    expect(useRoomStore.getState().voicePrivate).toBe(false);
    st.applyEvent(privacy(ROOM_VOICE_PRIVACY_FLAG_PRIVATE));
    expect(useRoomStore.getState().voicePrivate).toBe(true);
    // The snapshot (and its seq) is untouched: the event is out of sequence.
    expect(useRoomStore.getState().snapshot?.seq).toBe(5);
    st.applyEvent(privacy(0));
    expect(useRoomStore.getState().voicePrivate).toBe(false);
  });

  it('a RoomState clears it until the event that follows says so again', () => {
    const st = useRoomStore.getState();
    st.replaceState(state({ caps: ROOM_CAP_VOICE | ROOM_CAP_CAMERA }));
    st.applyEvent(privacy(ROOM_VOICE_PRIVACY_FLAG_PRIVATE));
    st.replaceState(state({ caps: ROOM_CAP_VOICE | ROOM_CAP_CAMERA, seq: 9 }));
    expect(useRoomStore.getState().voicePrivate).toBe(false);
    st.applyEvent(privacy(ROOM_VOICE_PRIVACY_FLAG_PRIVATE));
    expect(useRoomStore.getState().voicePrivate).toBe(true);
    st.reset();
    expect(useRoomStore.getState().voicePrivate).toBe(false);
  });

  it('applyRoomEvent leaves the snapshot alone', () => {
    const s = state();
    expect(applyRoomEvent(s, privacy(ROOM_VOICE_PRIVACY_FLAG_PRIVATE))).toBe(s);
  });
});

// R89 (docs/93 D2–D4): the camera roster and the stream owners.
describe('room store cameras', () => {
  const cameraRoster = (cameras: { participantId: number; broadcastId: string; live: boolean }[], owners: { broadcastId: string; participantId: number }[] = []) =>
    ({ seq: 5, kind: ROOM_EVENT_CAMERA_ROSTER_UPDATED, cameras, streamOwners: owners }) as Parameters<
      ReturnType<typeof useRoomStore.getState>['applyEvent']
    >[0];

  it('a camera roster is a snapshot: each one replaces the last, cameras and owners both', () => {
    const st = useRoomStore.getState();
    st.replaceState(state({ caps: ROOM_CAP_CAMERA }));
    expect(useRoomStore.getState().cameraRoster).toBeNull();
    st.applyEvent(
      cameraRoster(
        [
          { participantId: 2, broadcastId: 'CAM002', live: true },
          { participantId: 3, broadcastId: 'CAM003', live: false },
        ],
        [{ broadcastId: 'AAAAAA', participantId: 2 }],
      ),
    );
    let s = useRoomStore.getState();
    expect(s.cameraRoster?.map((c) => c.broadcastId)).toEqual(['CAM002', 'CAM003']);
    expect(cameraOf(s.cameraRoster, 3)).toEqual({ participantId: 3, broadcastId: 'CAM003', live: false });
    expect(cameraOf(s.cameraRoster, 9)).toBeNull();
    expect(streamOwnerOf(s.streamOwners, 'AAAAAA')).toBe(2);
    expect(streamOwnerOf(s.streamOwners, 'ZZZZZZ')).toBeNull();
    // Out of sequence: the snapshot's seq does not move.
    expect(s.snapshot?.seq).toBe(5);

    // The next snapshot names one camera under a new ID and no owners: never merged.
    st.applyEvent(cameraRoster([{ participantId: 3, broadcastId: 'CAM033', live: true }]));
    s = useRoomStore.getState();
    expect(s.cameraRoster).toEqual([{ participantId: 3, broadcastId: 'CAM033', live: true }]);
    expect(s.streamOwners).toEqual([]);
    expect(cameraOf(s.cameraRoster, 2)).toBeNull();
  });

  it('keeps the roster over a RoomState that still has cameras, drops it with one that does not', () => {
    const st = useRoomStore.getState();
    st.replaceState(state({ caps: ROOM_CAP_CAMERA }));
    st.applyEvent(cameraRoster([{ participantId: 2, broadcastId: 'CAM002', live: true }], [{ broadcastId: 'AAAAAA', participantId: 2 }]));
    st.replaceState(state({ caps: ROOM_CAP_CAMERA, seq: 9 }));
    expect(useRoomStore.getState().cameraRoster).toHaveLength(1);
    expect(roomHasCameras(useRoomStore.getState().snapshot)).toBe(true);
    // A static room's cameras were turned off (D25).
    st.replaceState(state({ caps: ROOM_CAP_VOICE }));
    expect(useRoomStore.getState().cameraRoster).toBeNull();
    expect(useRoomStore.getState().streamOwners).toEqual([]);
    expect(roomHasCameras(useRoomStore.getState().snapshot)).toBe(false);
    expect(roomHasCameras(null)).toBe(false);
  });

  it('counts the control session\'s connections, and a reset does not rewind the count', () => {
    const before = useRoomStore.getState().connection;
    useRoomStore.getState().noteConnected();
    useRoomStore.getState().noteConnected();
    expect(useRoomStore.getState().connection).toBe(before + 2);
    useRoomStore.getState().reset();
    expect(useRoomStore.getState().connection).toBe(before + 2);
  });

  it('counts the RoomStates it takes (a second one on a connection is a resync), and a reset does not rewind the count', () => {
    const before = useRoomStore.getState().states;
    useRoomStore.getState().replaceState(state({}));
    useRoomStore.getState().replaceState(state({}));
    expect(useRoomStore.getState().states).toBe(before + 2);
    useRoomStore.getState().reset();
    expect(useRoomStore.getState().states).toBe(before + 2);
  });
});

// R91 CL11 (docs/95 OD15): who is in voice listen-only, from the
// VoiceListening event.
describe('room store voice listening', () => {
  beforeEach(() => useRoomStore.getState().reset());
  const listening = (voiceListening: number[]) => ({ seq: 5, kind: ROOM_EVENT_VOICE_LISTENING, voiceListening }) as const;

  it('is empty until an event names someone, and is replaced whole by the next', () => {
    const st = useRoomStore.getState();
    st.replaceState(state({ caps: ROOM_CAP_VOICE }));
    expect(useRoomStore.getState().voiceListening).toEqual([]);
    st.applyEvent(listening([2, 7]));
    expect(useRoomStore.getState().voiceListening).toEqual([2, 7]);
    // The snapshot (and its seq) is untouched: the event is out of sequence.
    expect(useRoomStore.getState().snapshot?.seq).toBe(5);
    st.applyEvent(listening([7]));
    expect(useRoomStore.getState().voiceListening).toEqual([7]);
    st.applyEvent(listening([]));
    expect(useRoomStore.getState().voiceListening).toEqual([]);
  });

  // The relay sends the set after a RoomState only while someone is in it.
  it('a RoomState clears it until an event that follows names someone again', () => {
    const st = useRoomStore.getState();
    st.replaceState(state({ caps: ROOM_CAP_VOICE }));
    st.applyEvent(listening([2]));
    st.replaceState(state({ caps: ROOM_CAP_VOICE, seq: 9 }));
    expect(useRoomStore.getState().voiceListening).toEqual([]);
    st.applyEvent(listening([2]));
    expect(useRoomStore.getState().voiceListening).toEqual([2]);
    st.reset();
    expect(useRoomStore.getState().voiceListening).toEqual([]);
  });

  it('keeps the same empty array across RoomStates, so nothing re-renders for it', () => {
    const st = useRoomStore.getState();
    st.replaceState(state({ caps: ROOM_CAP_VOICE }));
    const before = useRoomStore.getState().voiceListening;
    st.replaceState(state({ caps: ROOM_CAP_VOICE, seq: 9 }));
    expect(useRoomStore.getState().voiceListening).toBe(before);
  });

  it('applyRoomEvent leaves the snapshot alone', () => {
    const s = state();
    expect(applyRoomEvent(s, listening([2]))).toBe(s);
  });
});
