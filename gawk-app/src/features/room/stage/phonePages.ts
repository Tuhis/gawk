// The phone's two pages (R89 CM6, docs/93 OD12, OD23; canvas board P3): which
// page is showing, the swipe between them, and what each page draws under the
// phone's face limit. The components are in PhoneCall.tsx.
//
// R91 CL13 (docs/95 §5.5; canvas board S3): with several screens on a phone
// held upright there is one page, 'screens': one screen at a time under the
// header, tabs to switch, and everyone else as tiles below. A sideways swipe
// on the screen goes to the next one.

import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  PHONE_TILE_HEIGHT_PX,
  PHONE_VISIBLE_FACES,
  cameraBudget,
  currentSpeaker,
  phonePeople,
  phoneTileCapacity,
  phoneTileHeight,
  type ColumnFace,
  type Overflow,
  type StagePerson,
} from './stagePeople';
import type { CallStage } from './useCallStage';

export type PhonePage = 'stream' | 'people' | 'screens';
// A swipe's direction, as the page it used to mean: to the left is 'people'
// (or the next screen), to the right 'stream' (or the one before).
export type SwipeTo = 'stream' | 'people';

// A swipe is at least this far, and more sideways than up or down.
export const SWIPE_MIN_PX = 48;
const SWIPE_SLOPE = 1.5;
// A swipe that starts in one of these is theirs: a slider, a panel's list, a
// popover, a menu.
const NOT_A_SWIPE = 'input, [role="slider"], [role="complementary"], [role="dialog"], [role="menu"]';

// The header, the page indicator, the call bar and the footer around the
// people page: what the window's height is not available for.
export const PHONE_PAGE_CHROME_PX = 300;

export interface PageSwipeHandlers {
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: () => void;
}

// The swipe between the two pages: left for the people, right for the
// stream. The handlers go on the room's root; a page change follows a real
// pointer gesture, never a re-render.
//
// `within`: only a swipe that starts inside an element matching it counts
// (the screens page: the screen itself).
export function usePageSwipe(enabled: boolean, onPage: (page: SwipeTo) => void, within?: string): PageSwipeHandlers {
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  return {
    onPointerDown: (e) => {
      start.current = null;
      if (!enabled || e.button !== 0) return;
      if (e.target instanceof Element && e.target.closest(NOT_A_SWIPE)) return;
      if (within && !(e.target instanceof Element && e.target.closest(within))) return;
      start.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    },
    onPointerUp: (e) => {
      const from = start.current;
      start.current = null;
      if (!from || from.id !== e.pointerId) return;
      const dx = e.clientX - from.x;
      const dy = e.clientY - from.y;
      if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * SWIPE_SLOPE) return;
      onPage(dx < 0 ? 'people' : 'stream');
    },
    onPointerCancel: () => {
      start.current = null;
    },
  };
}

export interface PhoneCall {
  // The page that is showing; null when this is not a phone in a call.
  page: PhonePage | null;
  // Both pages exist: there is a stream and there are people. Otherwise the
  // one page there is has no indicator and nothing to swipe to.
  twoPages: boolean;
  setPage: (page: SwipeTo) => void;
  // The stream page's one floating bubble: whoever is talking, or nobody.
  // Never you: your own circle is always there (docs/95 D9).
  speaker: ColumnFace | null;
  // The people page's tile height (mobile review F10).
  tileHeightPx: number;
  // The people page's tiles (the screens page's too) and who is behind
  // "+N"; null on the stream page.
  people: Overflow<StagePerson> | null;
  // This person's camera plays on the page that is showing: inside the face
  // limit and not hidden "for you".
  plays: (person: StagePerson) => boolean;
}

interface Options {
  // A phone-width window in a room with cameras.
  phone: boolean;
  call: CallStage;
  // The room has a stream at all.
  hasStreams: boolean;
  // The window's height, or 0 where it is unknown.
  heightPx: number;
  // Several screens on a phone held upright: the height the faces have under
  // the screen and its tabs (phoneScreens.ts' phoneScreensLayout). Null
  // everywhere else.
  screensFacesPx?: number | null;
}

export function usePhoneCall({ phone, call, hasStreams, heightPx, screensFacesPx = null }: Options): PhoneCall {
  const [chosen, setPage] = useState<SwipeTo>('stream');
  // The people page is the others': you are the corner circle on both pages.
  const others = call.people.filter((p) => !p.you);
  const screens = phone && screensFacesPx !== null;
  const twoPages = phone && !screens && hasStreams && others.length > 0;
  const page: PhonePage | null = !phone
    ? null
    : screens
      ? 'screens'
      : twoPages
        ? chosen
        : hasStreams || others.length === 0
          ? 'stream'
          : 'people';

  if (page === 'people' || page === 'screens') {
    const available =
      page === 'screens' ? Math.max(1, screensFacesPx ?? 0) : heightPx > 0 ? Math.max(1, heightPx - PHONE_PAGE_CHROME_PX) : 0;
    const capacity = phoneTileCapacity(available);
    const people = phonePeople(others, capacity, PHONE_VISIBLE_FACES, call.isSpeaking);
    return {
      page,
      twoPages,
      setPage,
      speaker: null,
      // Under a screen on a short phone one row may have less than a tile's
      // base height: it takes what there is.
      tileHeightPx: Math.min(
        phoneTileHeight(available, people.visible.length + (people.hidden.length > 0 ? 1 : 0)),
        page === 'screens' ? available : Number.POSITIVE_INFINITY,
      ),
      people,
      plays: (person) => people.video.has(person.key) && call.canPlay(person),
    };
  }
  // The stream page: the speaker's bubble first, then the thumbnails' faces,
  // as far as the limit goes.
  const speaker = page === 'stream' ? currentSpeaker(call.placement.column, (f) => call.isSpeaking(f.person)) : null;
  const budget = cameraBudget([...(speaker ? [speaker.person] : []), ...call.placement.onStream.values()], PHONE_VISIBLE_FACES);
  return {
    page,
    twoPages,
    setPage,
    speaker,
    tileHeightPx: PHONE_TILE_HEIGHT_PX,
    people: null,
    plays: (person) => budget.has(person.key) && call.canPlay(person),
  };
}
