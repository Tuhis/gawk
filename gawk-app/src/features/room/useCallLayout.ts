import { useCallback, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { RoomAttachment, RoomParticipant, RoomState } from '../../transport/wire';
import { useElementSize } from '../../lib/useElementSize';
import type { RoomMode, CallScreens } from './roomPrefs';
import type { NumberedStream } from './roomVisibility';
import { DEFAULT_ASPECT, aspectChanged, clampAspect } from './fitLayout';
import { usePageSwipe, usePhoneCall } from './stage/phonePages';
import { PHONE_SCREENS_GAP_PX, phoneScreensLayout, stepScreen } from './stage/phoneScreens';
import { BUBBLE_PX, PHONE_BUBBLE_PX, PHONE_THUMB_FACE_PX, focusBubbleSize, type StagePerson } from './stage/stagePeople';
import { tileFace } from './stage/TileFace';
import { useCallStage } from './stage/useCallStage';
import { useEdgeDrag } from './stage/useEdgeDrag';
import { rootFontPx } from './rootFontPx';

// R89 (docs/93 §5.5): the call. Only a room with cameras has one (OD16):
// everywhere else `capable` is false, nobody is on the stage, and the room
// is today's room. It follows every RoomState, so the camera UI appears and
// goes when a static room's setting changes (D25).
//
// This hook lays the call out: who is on the stage and where, the face
// menu, a phone's pages, and your own circle.
export function useCallLayout({
  rootRef,
  capable,
  narrow,
  snapshot,
  you,
  roomKey,
  attachments,
  shown,
  focused,
  setFocusedId,
  mode,
  callScreens,
  selfMicOff,
}: {
  rootRef: RefObject<HTMLDivElement | null>;
  capable: boolean;
  narrow: boolean;
  snapshot: RoomState | null;
  you: RoomParticipant | null;
  roomKey: string;
  attachments: RoomAttachment[];
  shown: NumberedStream[];
  focused: RoomAttachment | null;
  setFocusedId: (id: string) => void;
  mode: RoomMode;
  callScreens: CallScreens;
  // Your own circle's microphone mark on your own screen (docs/95 D9).
  selfMicOff: boolean;
}) {
  // Grid and Fit fell back to Focus on every phone, a v1 allowance (docs/44)
  // that was never measured: a portrait phone stacks streams well
  // (gridShape). The camera room's phone call keeps Focus; its two pages are
  // built on it (docs/93 CM6).
  // R91 (docs/95 D8): in a room with cameras the stage arranges itself. One
  // screen shown is Focus, whatever was chosen; two or more are the stored
  // choice, all of them (today's Fit) or one big (Focus). With none shown
  // the mode lays out nothing (the people are tiles, stagePeople.ts).
  const effectiveMode: RoomMode = !capable
    ? mode
    : narrow || shown.length < 2 || callScreens === 'one'
      ? 'focus'
      : 'fit';
  const attachmentIds = useMemo(() => attachments.map((a) => a.broadcastId), [attachments]);
  const shownIdList = useMemo(() => shown.map((s) => s.attachment.broadcastId), [shown]);
  const call = useCallStage({
    capable,
    snapshot,
    roomKey,
    attachmentIds,
    shownIds: shownIdList,
    focusedId: focused?.broadcastId ?? null,
    mode: effectiveMode,
  });
  // The face whose menu is open, by who it is: it closes when they leave.
  const [faceMenu, setFaceMenu] = useState<{ key: string; x: number; y: number } | null>(null);
  const openFaceMenu = useCallback((person: StagePerson, x: number, y: number) => {
    setFaceMenu({ key: person.key, x, y });
  }, []);
  const closeFaceMenu = useCallback(() => setFaceMenu(null), []);
  const faceMenuPerson = faceMenu ? (call.people.find((p) => p.key === faceMenu.key) ?? null) : null;
  // R91 CL13 as revised (docs/95 OD17, D8): with several screens all shown,
  // Fit has the whole stage and the people who are not sharing are circles
  // where the screens leave room (stage/screenFaces.ts).
  const facesBeside = capable && !narrow && call.layout === 'all' && call.placement.column.length > 0;
  const rootSize = useElementSize(rootRef, capable);
  // D27: Focus's bubbles grow a little with the window, and so do the ones
  // beside several screens; the column that waits beside an empty stage
  // keeps the base size. One size either way, whoever speaks (docs/95 D9).
  const bubblePx = call.layout === 'focus' || call.layout === 'all' ? focusBubbleSize(rootSize.height) : BUBBLE_PX;
  // docs/95 D9: everyone else on the stage. You are the corner circle.
  const othersOnStage = call.people.some((p) => !p.you);
  // Dragging the thumbnails to the left puts the faces on the right.
  // docs/95 D9: your own circle, whenever the room is a call and you are in
  // it. As the stage knows you (in voice, or with the camera on), else as
  // the room does: your initial, no camera, no voice.
  const selfPerson: StagePerson | null = !capable
    ? null
    : (call.people.find((p) => p.you) ??
      (you
        ? {
            key: `p${you.id}`,
            participantId: you.id,
            name: you.nickname || 'Guest',
            you: true,
            mumble: false,
            camera: false,
            voice: null,
            streamIds: [],
          }
        : null));
  const thumbDrag = useEdgeDrag({
    enabled: capable && !narrow && call.layout === 'focus',
    cssVar: '--thumbs-dx',
    match: (t) => t.closest('[data-variant="small"]') !== null,
    onDrop: (half) => call.setSide(half === 'left' ? 'right' : 'left'),
  });

  // R83 Fit (docs/87): each stream's shape by broadcast ID, from its decoded
  // frames (D7). Kept here, not in the tile, so a tile's retry (a remount) or
  // a mode switch never forgets it; a move under the deadband is ignored.
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [shapes, setShapes] = useState<Record<string, number>>({});
  const onAspect = useCallback((id: string, width: number, height: number) => {
    const next = clampAspect(width / height);
    setShapes((prev) => (aspectChanged(prev[id], next) ? { ...prev, [id]: next } : prev));
  }, []);

  // CM6 (OD23): at phone width the call is two pages, the stream and the
  // people, with a swipe between them. Only the page that is showing draws
  // its faces.
  const phone = capable && narrow;
  // R91 CL13 (docs/95 §5.5; canvas board S3): several screens on a phone held
  // upright are one page instead: one screen at a time under the header, at
  // its own shape, tabs to switch, and the faces below it down to the bar
  // (4.25rem up, 56 px tall). A swipe on the screen goes to the next one.
  const phoneScreens =
    phone && shown.length >= 2 && rootSize.height > rootSize.width
      ? phoneScreensLayout(
          rootSize.width,
          rootSize.height,
          (focused && shapes[focused.broadcastId]) || DEFAULT_ASPECT,
          3.5 * rootFontPx(),
          4.25 * rootFontPx() + 56 + PHONE_SCREENS_GAP_PX,
        )
      : null;
  const phoneCall = usePhoneCall({
    phone,
    call,
    hasStreams: attachments.length > 0,
    heightPx: rootSize.height,
    screensFacesPx: phoneScreens ? phoneScreens.facesHeight : null,
  });
  const pageSwipe = usePageSwipe(
    phoneCall.twoPages || phoneScreens !== null,
    (to) => {
      if (phoneScreens === null) return phoneCall.setPage(to);
      const next = stepScreen(shownIdList, focused?.broadcastId ?? null, to === 'people' ? 1 : -1);
      if (next !== null) setFocusedId(next);
    },
    phoneScreens !== null ? '[data-testid="room-tile"]' : undefined,
  );
  // docs/95 OD18: your own preview goes to your own screen, and you are on
  // the stage once. That is where your screen is a tile of its own: among
  // all screens (not docked), and a phone's one screen under the header.
  // Everywhere else — your screen fills the window, is a thumbnail, is not
  // shown, or the faces are docked — it is the corner circle.
  // OD19: that includes your screen when it is the big one. On a phone it is
  // the screen that shows, while the page that shows it is up.
  const selfStreamId = !selfPerson
    ? null
    : !phone
      ? call.selfStream
      : (phoneScreens || phoneCall.page === 'stream') && focused && call.yourStreams.includes(focused.broadcastId)
        ? focused.broadcastId
        : null;
  const faceOn = (broadcastId: string, thumbnail: boolean): ReactNode => {
    if (selfPerson && selfStreamId === broadcastId && !thumbnail) {
      return tileFace(call, broadcastId, false, openFaceMenu, {
        sizePx: phone ? PHONE_BUBBLE_PX : undefined,
        self: { person: selfPerson, micOff: selfMicOff },
      });
    }
    return !phone
      ? tileFace(call, broadcastId, thumbnail, openFaceMenu)
      : phoneCall.page === 'stream'
        ? tileFace(call, broadcastId, thumbnail, openFaceMenu, { sizePx: thumbnail ? PHONE_THUMB_FACE_PX : PHONE_BUBBLE_PX, plays: phoneCall.plays })
        : undefined;
  };

  return {
    effectiveMode,
    call,
    faceMenu,
    faceMenuPerson,
    openFaceMenu,
    closeFaceMenu,
    facesBeside,
    rootSize,
    bubblePx,
    othersOnStage,
    selfPerson,
    thumbDrag,
    stageRef,
    shapes,
    onAspect,
    phone,
    phoneScreens,
    phoneCall,
    pageSwipe,
    selfStreamId,
    faceOn,
  };
}
