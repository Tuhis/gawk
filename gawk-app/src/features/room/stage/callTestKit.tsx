// The fakes the call's component tests share (R89 CM5, CM6): a room state
// with people who talk, stream and show their cameras, and the records that
// put them there. The transports themselves are mocked in each test file
// (vi.mock is per file); these are the data and the small helpers.

import {
  ROOM_CAP_CAMERA,
  ROOM_CAP_VOICE,
  ROOM_CLIENT_WEB_VIEWER,
  ROOM_EVENT_CAMERA_ROSTER_UPDATED,
  ROOM_EVENT_VOICE_ROSTER_UPDATED,
  ROOM_STATE_FLAG_ATTACH_OK,
  ROOM_STATE_FLAG_DYNAMIC,
  ROOM_VOICE_KIND_GAWK,
  ROOM_VOICE_KIND_MUMBLE,
  ROOM_VOICE_ROSTER_FLAG_AVAILABLE,
  type RoomAttachment,
  type RoomParticipant,
  type RoomState,
} from '../../../transport/wire';

export const CALL_CAPS = ROOM_CAP_CAMERA | ROOM_CAP_VOICE;

const person = (id: number, nickname: string): RoomParticipant => ({
  id,
  kind: ROOM_CLIENT_WEB_VIEWER,
  flags: 0,
  nickname,
  identity: '',
});

// Aino talks with her camera on. Mika streams AAAAAA with a camera and is not
// in voice. Joonas streams BBBBBB and talks, with no camera. Sami is you, in
// voice. Elli streams CCCCCC with a camera. Otso only watches. Vera is in the
// Mumble channel from a native client.
export const PEOPLE: RoomParticipant[] = [
  person(1, 'Aino'),
  person(2, 'Mika'),
  person(3, 'Joonas'),
  person(4, 'Sami'),
  person(5, 'Elli'),
  person(6, 'Otso'),
];

export const STREAMS: RoomAttachment[] = [
  { broadcastId: 'AAAAAA', label: 'Mika', live: true, viewerCount: 2 },
  { broadcastId: 'BBBBBB', label: 'Joonas', live: true, viewerCount: 1 },
  { broadcastId: 'CCCCCC', label: 'Elli', live: true, viewerCount: 1 },
];

export function callState(over: Partial<RoomState> = {}): RoomState {
  return {
    flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_ATTACH_OK,
    caps: CALL_CAPS,
    seq: 3,
    yourId: 4,
    code: 'AB2CD3',
    displayName: '',
    creatorToken: new Uint8Array(0),
    key: new Uint8Array([1, 2, 3, 4, 5, 6]),
    attachments: STREAMS,
    participants: PEOPLE,
    ...over,
  };
}

// Mumble sessions: Aino 11, Joonas 13, Sami 14, Vera 20.
export const VOICE_ROSTER = {
  seq: 3,
  kind: ROOM_EVENT_VOICE_ROSTER_UPDATED,
  voiceFlags: ROOM_VOICE_ROSTER_FLAG_AVAILABLE,
  voiceRoster: [
    { session: 11, kind: ROOM_VOICE_KIND_GAWK, participantId: 1, flags: 0, name: 'Aino [web]' },
    { session: 13, kind: ROOM_VOICE_KIND_GAWK, participantId: 3, flags: 0, name: 'Joonas [web]' },
    { session: 14, kind: ROOM_VOICE_KIND_GAWK, participantId: 4, flags: 0, name: 'Sami [web]' },
    { session: 20, kind: ROOM_VOICE_KIND_MUMBLE, participantId: 0, flags: 0, name: 'Vera' },
  ],
};

export function cameraRoster(
  cameras: number[] = [1, 2, 5],
  owners: [string, number][] = [
    ['AAAAAA', 2],
    ['BBBBBB', 3],
    ['CCCCCC', 5],
  ],
) {
  return {
    seq: 3,
    kind: ROOM_EVENT_CAMERA_ROSTER_UPDATED,
    cameras: cameras.map((participantId) => ({ participantId, broadcastId: `CAM00${participantId}`, live: true })),
    streamOwners: owners.map(([broadcastId, participantId]) => ({ broadcastId, participantId })),
  };
}

// Every face on screen, and whose it is.
export function faceKeys(root: ParentNode = document): string[] {
  return [...root.querySelectorAll<HTMLElement>('[data-testid="face"]')].map((el) => el.dataset.person ?? '');
}

export function faceOf(key: string, root: ParentNode = document): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-testid="face"][data-person="${key}"]`);
}

export function stubMatchMedia(matching: string[]): (query: string) => MediaQueryList {
  return (query: string) =>
    ({
      matches: matching.includes(query),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
}
