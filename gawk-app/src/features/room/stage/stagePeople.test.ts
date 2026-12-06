// The call's layout model (R89, docs/93 §5.5): one test per row of the table
// and per rule that is a matter of who goes where. Sami is you: since R91
// (docs/95 D9) you are in `stagePeople` and in no placement, and no bubble
// has a speaker's size.
import { describe, expect, it } from 'vitest';
import { ROOM_CLIENT_WEB_VIEWER, ROOM_VOICE_KIND_GAWK, ROOM_VOICE_KIND_MUMBLE, type RoomParticipant } from '../../../transport/wire';
import {
  BUBBLE_PX,
  COLUMN_BOTTOM_PX,
  COLUMN_GAP_PX,
  COLUMN_TOP_PX,
  GUTTER_PX,
  PHONE_BAR_MAX_CONTROLS,
  PHONE_VISIBLE_FACES,
  NARROWEST_PHONE_PX,
  THUMB_HEIGHT_PX,
  THUMB_WIDTH_PX,
  TILE_FACE_PX,
  TOUCH_TARGET_PX,
  CALL_BAR_FOOTER_MIN_PX,
  CALL_BAR_FOOTER_SWITCH_MIN_PX,
  callBarLifted,
  cameraBudget,
  columnCapacity,
  focusBubbleSize,
  phoneBarFits,
  tileFaceCss,
  tileFacePx,
  currentSpeaker,
  phonePeople,
  phoneTileCapacity,
  placeFaces,
  splitOverflow,
  stageLayoutOf,
  stagePeople,
  type StageInput,
  type StagePerson,
} from './stagePeople';

const person = (id: number, nickname: string): RoomParticipant => ({
  id,
  kind: ROOM_CLIENT_WEB_VIEWER,
  flags: 0,
  nickname,
  identity: '',
});
const gawk = (session: number, participantId: number, name: string) => ({
  session,
  kind: ROOM_VOICE_KIND_GAWK,
  participantId,
  flags: 0,
  name: `${name} [web]`,
});

// Aino (1) in voice with a camera; Mika (2) streams AAAAAA with a camera;
// Joonas (3) streams BBBBBB, in voice, no camera; Sami (4, you) in voice;
// Elli (5) streams CCCCCC with a camera; Otso (6) only watches; Vera is a
// native Mumble user.
function input(over: Partial<StageInput> = {}): StageInput {
  return {
    participants: [person(1, 'Aino'), person(2, 'Mika'), person(3, 'Joonas'), person(4, 'Sami'), person(5, 'Elli'), person(6, 'Otso')],
    yourId: 4,
    voice: [
      gawk(11, 1, 'Aino'),
      gawk(13, 3, 'Joonas'),
      gawk(14, 4, 'Sami'),
      { session: 20, kind: ROOM_VOICE_KIND_MUMBLE, participantId: 0, flags: 0, name: 'Vera' },
    ],
    ownSession: 14,
    cameras: [
      { participantId: 1, broadcastId: 'CAM001', live: true },
      { participantId: 2, broadcastId: 'CAM002', live: true },
      { participantId: 5, broadcastId: 'CAM005', live: true },
    ],
    owners: [
      { broadcastId: 'AAAAAA', participantId: 2 },
      { broadcastId: 'BBBBBB', participantId: 3 },
      { broadcastId: 'CCCCCC', participantId: 5 },
    ],
    attachmentIds: ['AAAAAA', 'BBBBBB', 'CCCCCC'],
    ...over,
  };
}
const names = (faces: { person: StagePerson }[]) => faces.map((f) => f.person.name);
const ALL = ['AAAAAA', 'BBBBBB', 'CCCCCC'];

describe('who gets a face (D14)', () => {
  it('everyone in voice and everyone with a camera on; watchers stay in the People panel', () => {
    const people = stagePeople(input());
    expect(people.map((p) => p.name)).toEqual(['Aino', 'Mika', 'Joonas', 'Sami', 'Elli', 'Vera']);
    expect(people.find((p) => p.name === 'Otso')).toBeUndefined();
  });

  it('a native Mumble user has no camera and carries the Mumble tag', () => {
    const vera = stagePeople(input()).find((p) => p.name === 'Vera')!;
    expect(vera).toMatchObject({ mumble: true, camera: false, participantId: null, key: 'm20' });
  });

  it('knows who is you, who has a camera, who is in voice and which streams are theirs', () => {
    const people = stagePeople(input());
    const by = (n: string) => people.find((p) => p.name === n)!;
    expect(by('Sami')).toMatchObject({ you: true, camera: false, key: 'p4' });
    expect(by('Sami').voice).not.toBeNull();
    expect(by('Mika')).toMatchObject({ camera: true, voice: null, streamIds: ['AAAAAA'] });
    expect(by('Joonas')).toMatchObject({ camera: false, streamIds: ['BBBBBB'] });
  });

  // docs/95 OD15: the relay's VoiceListening set, by participant ID.
  it('knows who is listening: the participants the relay names, and nobody without the set', () => {
    const marked = (people: StagePerson[]) => people.filter((p) => p.voice?.listening).map((p) => p.name);
    expect(marked(stagePeople(input()))).toEqual([]);
    expect(marked(stagePeople(input({ listening: [3] })))).toEqual(['Joonas']);
    // Mika is named but not in voice; Vera is a native Mumble user.
    expect(marked(stagePeople(input({ listening: [1, 2, 20] })))).toEqual(['Aino']);
  });

  it('a room without voice or cameras has nobody on the stage', () => {
    expect(stagePeople(input({ voice: null, cameras: null }))).toEqual([]);
  });

  it('a stream that left the room is nobody’s any more', () => {
    const people = stagePeople(input({ attachmentIds: ['BBBBBB'] }));
    expect(people.find((p) => p.name === 'Mika')!.streamIds).toEqual([]);
  });
});

describe('the stage layout', () => {
  it('follows what is in the room and the layout segment (D13)', () => {
    expect(stageLayoutOf(0, 0, 'grid')).toBe('tiles');
    expect(stageLayoutOf(0, 0, 'focus')).toBe('tiles');
    expect(stageLayoutOf(3, 3, 'focus')).toBe('focus');
    expect(stageLayoutOf(3, 3, 'grid')).toBe('all');
    expect(stageLayoutOf(3, 2, 'fit')).toBe('all');
    expect(stageLayoutOf(3, 0, 'grid')).toBe('aside');
  });
});

describe('where each face goes (§5.5)', () => {
  const people = () => stagePeople(input());

  it('no stream: everyone on the stage is a tile, nobody rides anything', () => {
    const nobody = stagePeople(input({ owners: [], attachmentIds: [] }));
    const placed = placeFaces(nobody, { layout: 'tiles', shownIds: [], focusedId: null, docked: false });
    // docs/95 D9: everyone but you. The full list still has you.
    expect(names(placed.column)).toEqual(['Aino', 'Mika', 'Joonas', 'Elli', 'Vera']);
    expect(nobody.map((p) => p.name)).toContain('Sami');
    expect(placed.column.every((f) => !f.screen)).toBe(true);
    expect(placed.onStream.size).toBe(0);
  });

  // docs/95 D9: you are the corner circle, in every layout.
  it('you are in no placement: not in the column, and not on your own stream’s tile', () => {
    // You stream AAAAAA with your camera on, and are in voice.
    const mine = stagePeople(
      input({
        cameras: [
          { participantId: 4, broadcastId: 'CAM004', live: true },
          { participantId: 5, broadcastId: 'CAM005', live: true },
        ],
        owners: [
          { broadcastId: 'AAAAAA', participantId: 4 },
          { broadcastId: 'CCCCCC', participantId: 5 },
        ],
      }),
    );
    expect(mine.find((p) => p.you)).toMatchObject({ name: 'Sami', camera: true, streamIds: ['AAAAAA'] });
    for (const layout of ['tiles', 'focus', 'all', 'aside'] as const) {
      for (const docked of [false, true]) {
        for (const focusedId of [null, 'AAAAAA', 'CCCCCC']) {
          const shownIds = layout === 'tiles' || layout === 'aside' ? [] : ALL;
          const placed = placeFaces(mine, { layout, shownIds, focusedId, docked });
          expect(placed.column.some((f) => f.person.you)).toBe(false);
          expect([...placed.onStream.values()].some((p) => p.you)).toBe(false);
          expect(placed.onStream.has('AAAAAA')).toBe(false);
        }
      }
    }
    // Everyone else is placed as before.
    const all = placeFaces(mine, { layout: 'all', shownIds: ALL, focusedId: null, docked: false });
    expect(all.onStream.get('CCCCCC')!.name).toBe('Elli');
  });

  // docs/95 OD19: was "the left column holds the focused stream's owner
  // with a screen icon".
  it('Focus: the left column holds everyone not streaming, and nobody with a screen icon', () => {
    const placed = placeFaces(people(), { layout: 'focus', shownIds: ALL, focusedId: 'AAAAAA', docked: false });
    expect(names(placed.column)).toEqual(['Aino', 'Vera']);
    expect(placed.column.some((f) => f.screen)).toBe(false);
  });

  it('Focus: the big stream carries its streamer’s face, and each thumbnail its own', () => {
    const placed = placeFaces(people(), { layout: 'focus', shownIds: ALL, focusedId: 'AAAAAA', docked: false });
    expect([...placed.onStream].map(([id, p]) => [id, p.name])).toEqual([
      ['AAAAAA', 'Mika'],
      ['CCCCCC', 'Elli'],
    ]);
  });

  it('Grid and Fit: each streamer’s face sits on their own tile, everyone else in the gutter', () => {
    const placed = placeFaces(people(), { layout: 'all', shownIds: ALL, focusedId: 'AAAAAA', docked: false });
    expect(names(placed.column)).toEqual(['Aino', 'Vera']);
    expect(placed.column.every((f) => !f.screen)).toBe(true);
    expect([...placed.onStream].map(([id, p]) => [id, p.name])).toEqual([
      ['AAAAAA', 'Mika'],
      ['CCCCCC', 'Elli'],
    ]);
  });

  it('Grid and Fit, docked (OD4): the streamers’ faces are in the gutter with a screen icon, the tiles carry none', () => {
    const placed = placeFaces(people(), { layout: 'all', shownIds: ALL, focusedId: null, docked: true });
    expect(placed.onStream.size).toBe(0);
    expect(placed.column.filter((f) => f.screen).map((f) => f.person.name)).toEqual(['Mika', 'Elli']);
    expect(names(placed.column)).toEqual(['Aino', 'Mika', 'Elli', 'Vera']);
  });

  it('docking does not touch Focus: its thumbnails keep their faces', () => {
    const placed = placeFaces(people(), { layout: 'focus', shownIds: ALL, focusedId: 'AAAAAA', docked: true });
    expect(placed.onStream.get('CCCCCC')!.name).toBe('Elli');
  });

  it('a streamer with no camera has no bubble, on their stream or beside it', () => {
    for (const opts of [
      { layout: 'focus' as const, focusedId: 'BBBBBB', docked: false },
      { layout: 'focus' as const, focusedId: 'AAAAAA', docked: false },
      { layout: 'all' as const, focusedId: null, docked: false },
      { layout: 'all' as const, focusedId: null, docked: true },
    ]) {
      const placed = placeFaces(people(), { ...opts, shownIds: ALL });
      expect(names(placed.column)).not.toContain('Joonas');
      expect([...placed.onStream.values()].map((p) => p.name)).not.toContain('Joonas');
    }
  });

  it('a face appears once, whatever the layout (D15)', () => {
    for (const layout of ['tiles', 'focus', 'all', 'aside'] as const) {
      for (const docked of [false, true]) {
        for (const focusedId of [null, ...ALL]) {
          const placed = placeFaces(people(), { layout, shownIds: layout === 'tiles' || layout === 'aside' ? [] : ALL, focusedId, docked });
          const seen = [...placed.column.map((f) => f.person.key), ...[...placed.onStream.values()].map((p) => p.key)];
          expect(new Set(seen).size).toBe(seen.length);
        }
      }
    }
  });

  it('a streamer whose stream is hidden stands in the column like anyone else', () => {
    const placed = placeFaces(people(), { layout: 'all', shownIds: ['BBBBBB', 'CCCCCC'], focusedId: null, docked: false });
    expect(names(placed.column)).toEqual(['Aino', 'Mika', 'Vera']);
    expect(placed.column.find((f) => f.person.name === 'Mika')!.screen).toBe(false);
  });

  // D14: everyone in voice gets a face. "A streamer with no camera has no
  // bubble on their stream" holds only while that stream is on the stage.
  it('a streamer in voice with no camera, whose stream is not on the stage, is in the column with their initial', () => {
    for (const opts of [
      { layout: 'all' as const, focusedId: null },
      { layout: 'focus' as const, focusedId: 'AAAAAA' },
    ]) {
      const placed = placeFaces(people(), { ...opts, shownIds: ['AAAAAA', 'CCCCCC'], docked: false });
      const joonas = placed.column.find((f) => f.person.name === 'Joonas');
      expect(joonas).toBeDefined();
      expect(joonas!.person.camera).toBe(false);
      expect(joonas!.screen).toBe(false);
    }
  });

  it('with streams in the room but none shown, everyone waits in the column', () => {
    const placed = placeFaces(people(), { layout: 'aside', shownIds: [], focusedId: null, docked: false });
    expect(names(placed.column)).toEqual(['Aino', 'Mika', 'Joonas', 'Elli', 'Vera']);
    expect(placed.onStream.size).toBe(0);
  });

  it('a streamer with two streams rides the focused one, else their first', () => {
    const two = stagePeople(input({ owners: [{ broadcastId: 'AAAAAA', participantId: 2 }, { broadcastId: 'BBBBBB', participantId: 2 }] }));
    const grid = placeFaces(two, { layout: 'all', shownIds: ALL, focusedId: null, docked: false });
    expect([...grid.onStream.keys()]).toEqual(['AAAAAA']);
    const focus = placeFaces(two, { layout: 'focus', shownIds: ALL, focusedId: 'BBBBBB', docked: false });
    expect([...focus.onStream].map(([id, p]) => [id, p.name])).toEqual([['BBBBBB', 'Mika']]);
    expect(focus.column.some((f) => f.person.name === 'Mika')).toBe(false);
    // …and their first when neither is the big one.
    const other = placeFaces(two, { layout: 'focus', shownIds: ALL, focusedId: 'CCCCCC', docked: false });
    expect(other.onStream.get('AAAAAA')?.name).toBe('Mika');
  });

  it('someone who is only watching never reserves the gutter', () => {
    const watchers = stagePeople(input({ voice: null, cameras: [{ participantId: 2, broadcastId: 'CAM002', live: true }] }));
    const placed = placeFaces(watchers, { layout: 'all', shownIds: ALL, focusedId: null, docked: false });
    expect(placed.column).toEqual([]);
  });
});

describe('the sizes §5.5 names', () => {
  it('are the ones in the design', () => {
    expect(BUBBLE_PX).toBe(84);
    expect([THUMB_WIDTH_PX, THUMB_HEIGHT_PX]).toEqual([216, 122]);
    expect(TILE_FACE_PX).toBe(72);
    expect(GUTTER_PX).toBe(170);
    expect(TOUCH_TARGET_PX).toBe(44);
  });

  // D27: faces grow with the screen, within bounds, never absurdly small or
  // large.
  it('a face on a tile is a fifth of the tile’s shorter side, from 72 to 144 px', () => {
    expect(tileFacePx(540, 304)).toBe(72);
    expect(tileFacePx(900, 500)).toBe(100);
    expect(tileFacePx(1900, 1000)).toBe(144);
    expect(tileFacePx(100, 100)).toBe(72);
    expect(tileFaceCss()).toBe('clamp(72px, 20cqmin, 144px)');
  });

  // docs/95 D9 (revising docs/93 D27): was "…the speaker's 136 to 184 px".
  // There is one size, whoever speaks.
  it('Focus’s bubbles grow a little with the stage: 84 to 112 px, one size whoever speaks', () => {
    expect(focusBubbleSize(0)).toBe(84);
    expect(focusBubbleSize(800)).toBe(84);
    expect(focusBubbleSize(1100)).toBe(99);
    expect(focusBubbleSize(2160)).toBe(112);
  });

  it('a column of larger bubbles holds fewer', () => {
    expect(columnCapacity(2160, focusBubbleSize(2160))).toBeLessThan(columnCapacity(2160));
  });

  // docs/95 D10: Leave joined the bar, so the six every phone holds are the
  // microphone, Camera and its caret, Share screen, Deafen, Leave; Switch
  // camera is a seventh where it fits.
  it('a phone’s bar holds six controls on the narrowest phone, and a seventh from 368 px', () => {
    expect(phoneBarFits(PHONE_BAR_MAX_CONTROLS, NARROWEST_PHONE_PX)).toBe(true);
    expect(phoneBarFits(PHONE_BAR_MAX_CONTROLS + 1, NARROWEST_PHONE_PX)).toBe(false);
    expect(phoneBarFits(PHONE_BAR_MAX_CONTROLS + 1, 367)).toBe(false);
    expect(phoneBarFits(PHONE_BAR_MAX_CONTROLS + 1, 368)).toBe(true);
    // Not measured yet: nothing is dropped.
    expect(phoneBarFits(PHONE_BAR_MAX_CONTROLS + 1, 0)).toBe(true);
  });
});

describe('overflow', () => {
  const faces = ['a', 'b', 'c', 'd', 'e', 'f'];
  const none = () => false;

  // docs/95 D9: was "…one bubble larger in Focus". Every place is one size
  // in every layout, so the capacity no longer gives one up to the speaker.
  it('a column holds what fits its height, every place one size', () => {
    const three = COLUMN_TOP_PX + COLUMN_BOTTOM_PX + 3 * BUBBLE_PX + 2 * COLUMN_GAP_PX;
    expect(columnCapacity(three)).toBe(3);
    expect(columnCapacity(three + BUBBLE_PX - 1)).toBe(3);
    expect(columnCapacity(three + BUBBLE_PX + COLUMN_GAP_PX)).toBe(4);
    expect(columnCapacity(three, 112)).toBe(2);
    expect(columnCapacity(10)).toBe(1);
    expect(columnCapacity(0)).toBe(Number.POSITIVE_INFINITY);
  });

  it('shows everyone when they fit', () => {
    expect(splitOverflow(faces, 6, none)).toEqual({ visible: faces, hidden: [] });
  });

  it('the rest collapse into "+N", which takes a place of its own', () => {
    expect(splitOverflow(faces, 4, none)).toEqual({ visible: ['a', 'b', 'c'], hidden: ['d', 'e', 'f'] });
  });

  it('a speaker is promoted into the visible set, and nobody else moves', () => {
    const got = splitOverflow(faces, 4, (f) => f === 'e');
    expect(got).toEqual({ visible: ['a', 'b', 'e'], hidden: ['c', 'd', 'f'] });
  });

  it('a visible speaker is never the one who makes room', () => {
    const got = splitOverflow(faces, 4, (f) => f === 'c' || f === 'f');
    expect(got.visible).toEqual(['a', 'c', 'f']);
  });

  it('the current speaker is the first one speaking', () => {
    expect(currentSpeaker(faces, (f) => f === 'd' || f === 'b')).toBe('b');
    expect(currentSpeaker(faces, none)).toBeNull();
  });
});

describe('the phone’s face limit (OD12)', () => {
  const cam = (n: number, camera = true): StagePerson => ({
    key: `p${n}`,
    participantId: n,
    name: `P${n}`,
    you: false,
    mumble: false,
    camera,
    voice: null,
    streamIds: [],
  });

  it('has one default, for CM0 to change', () => {
    expect(PHONE_VISIBLE_FACES).toBe(4);
  });

  it('plays the first cameras up to the limit, in the order given', () => {
    const people = [cam(1), cam(2, false), cam(3), cam(4)];
    expect([...cameraBudget(people, 2)]).toEqual(['p1', 'p3']);
    expect([...cameraBudget(people, 0)]).toEqual([]);
  });

  it('the people page holds two columns of tiles for its height', () => {
    expect(phoneTileCapacity(132)).toBe(2);
    expect(phoneTileCapacity(132 * 3 + 8 * 2)).toBe(6);
    expect(phoneTileCapacity(0)).toBe(Number.POSITIVE_INFINITY);
  });

  it('cameras past the limit go behind "+N"; people without one are not counted', () => {
    const people = [cam(1), cam(2), cam(3, false), cam(4), cam(5), cam(6)];
    const got = phonePeople(people, 100, 4, () => false);
    expect(got.visible.map((p) => p.key)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
    expect(got.hidden.map((p) => p.key)).toEqual(['p6']);
    expect([...got.video].sort()).toEqual(['p1', 'p2', 'p4', 'p5']);
  });

  it('the speaker’s camera comes first', () => {
    const people = [cam(1), cam(2), cam(3), cam(4), cam(5)];
    const got = phonePeople(people, 100, 4, (p) => p.key === 'p5');
    expect(got.visible.map((p) => p.key)).toEqual(['p1', 'p2', 'p3', 'p5']);
    expect(got.hidden.map((p) => p.key)).toEqual(['p4']);
  });

  it('"+N" takes a place of its own when the page is full', () => {
    const people = [cam(1), cam(2), cam(3, false), cam(4, false), cam(5), cam(6), cam(7)];
    const got = phonePeople(people, 6, 4, () => false);
    // Six places: five people and "+N" for the camera past the limit and
    // whoever lost their place to it.
    expect(got.visible).toHaveLength(5);
    expect(got.hidden.map((p) => p.key).sort()).toEqual(['p6', 'p7']);
  });

  it('with nobody past the limit, the page shows everyone who fits', () => {
    const people = [cam(1, false), cam(2, false), cam(3)];
    expect(phonePeople(people, 4, 4, () => false)).toMatchObject({ visible: people, hidden: [] });
  });
});

// docs/93 D17: the bar is centred in the footer where the footer has room
// for it beside the layout segment and the volume, and on the band above
// where it has not.
describe('callBarLifted', () => {
  it('is lifted below the width the footer needs, and not at or above it', () => {
    expect(callBarLifted(CALL_BAR_FOOTER_MIN_PX - 1)).toBe(true);
    expect(callBarLifted(CALL_BAR_FOOTER_MIN_PX)).toBe(false);
    expect(callBarLifted(1280)).toBe(false);
  });

  it('is not lifted before the stage has been measured', () => {
    expect(callBarLifted(0)).toBe(false);
    expect(callBarLifted(0, true)).toBe(false);
  });

  // R91 (docs/95 D8, D10): the two-way screens switch in the footer, beside
  // a bar that Leave and the Share arrow made wider.
  it('needs a wider footer where the footer also holds the screens switch', () => {
    expect(CALL_BAR_FOOTER_SWITCH_MIN_PX).toBeGreaterThan(CALL_BAR_FOOTER_MIN_PX);
    expect(callBarLifted(1280, true)).toBe(true);
    expect(callBarLifted(CALL_BAR_FOOTER_SWITCH_MIN_PX - 1, true)).toBe(true);
    expect(callBarLifted(CALL_BAR_FOOTER_SWITCH_MIN_PX, true)).toBe(false);
    expect(callBarLifted(1280, false)).toBe(false);
  });
});
