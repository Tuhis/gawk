// The phone's two pages (R89 CM6, docs/93 OD12, OD23; canvas board P3): which
// page is showing, the swipe between them, and what each page draws under the
// phone's face limit. The components are in PhoneCall.tsx.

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

export type PhonePage = 'stream' | 'people';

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
export function usePageSwipe(enabled: boolean, onPage: (page: PhonePage) => void): PageSwipeHandlers {
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  return {
    onPointerDown: (e) => {
      start.current = null;
      if (!enabled || e.button !== 0) return;
      if (e.target instanceof Element && e.target.closest(NOT_A_SWIPE)) return;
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
  setPage: (page: PhonePage) => void;
  // The stream page's one floating bubble: the current speaker, or with no
  // one speaking your own camera (mobile review F10).
  speaker: ColumnFace | null;
  speakerIsSelf: boolean;
  // The people page's tile height (mobile review F10).
  tileHeightPx: number;
  // The people page's tiles and who is behind "+N"; null on the stream page.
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
}

export function usePhoneCall({ phone, call, hasStreams, heightPx }: Options): PhoneCall {
  const [chosen, setPage] = useState<PhonePage>('stream');
  const twoPages = phone && hasStreams && call.people.length > 0;
  const page: PhonePage | null = !phone ? null : twoPages ? chosen : hasStreams || call.people.length === 0 ? 'stream' : 'people';

  if (page === 'people') {
    const available = heightPx > 0 ? Math.max(1, heightPx - PHONE_PAGE_CHROME_PX) : 0;
    const capacity = phoneTileCapacity(available);
    const people = phonePeople(call.people, capacity, PHONE_VISIBLE_FACES, call.isSpeaking);
    return {
      page,
      twoPages,
      setPage,
      speaker: null,
      speakerIsSelf: false,
      tileHeightPx: phoneTileHeight(available, people.visible.length + (people.hidden.length > 0 ? 1 : 0)),
      people,
      plays: (person) => people.video.has(person.key) && call.canPlay(person),
    };
  }
  // The stream page: the speaker's bubble first, then the thumbnails' faces,
  // as far as the limit goes.
  const talking = page === 'stream' ? currentSpeaker(call.placement.column, (f) => call.isSpeaking(f.person)) : null;
  // No one talking: your own camera, so you see what you send.
  const self = page === 'stream' && talking === null ? (call.people.find((p) => p.you && p.camera) ?? null) : null;
  const speaker: ColumnFace | null = talking ?? (self ? { person: self, screen: false } : null);
  const budget = cameraBudget([...(speaker ? [speaker.person] : []), ...call.placement.onStream.values()], PHONE_VISIBLE_FACES);
  return {
    page,
    twoPages,
    setPage,
    speaker,
    speakerIsSelf: talking === null && self !== null,
    tileHeightPx: PHONE_TILE_HEIGHT_PX,
    people: null,
    plays: (person) => budget.has(person.key) && call.canPlay(person),
  };
}
