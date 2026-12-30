import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RoomAttachment } from '../../transport/wire';
import { PORTRAIT_PHONE_QUERY } from '../../lib/useMediaMatch';
import { useHotkey } from '../../lib/useHotkey';
import {
  loadCallScreens,
  loadRoomAllMode,
  loadRoomMode,
  loadRoomPicks,
  loadVideosOff,
  saveCallScreens,
  saveRoomAllMode,
  saveRoomMode,
  saveRoomPicks,
  saveVideosOff,
  type CallScreens,
  type RoomAllMode,
  type RoomMode,
  type RoomVisibility,
} from './roomPrefs';
import {
  numberStreams,
  revealStream,
  shownStreams,
  toggleStreamByKey,
  visibilityOf,
  type VisState,
} from './roomVisibility';

// What the stage shows and how: the streams shown (R86, docs/90), the
// layout mode (grid, fit, focus) or a call's screens choice (docs/95 D8),
// the focused stream, and the number keys over all three.
// R100 (docs/103 D18): `blocked` streams are never on the stage, so never
// subscribed, whatever What to show says; they keep their room numbers.
const NOTHING_BLOCKED: ReadonlySet<string> = new Set();

export function useRoomLayout({
  picksKey,
  attachments,
  blocked = NOTHING_BLOCKED,
}: {
  picksKey: string;
  attachments: RoomAttachment[];
  blocked?: ReadonlySet<string>;
}) {
  // R86 (docs/90): what is shown — None (global, as Hide videos was) and
  // this room's picks, with the room they belong to (D5). One state, changed
  // only through roomVisibility's transitions, so two in one event (a layout
  // pick, then a reveal) compose; each fact is saved from the state, so once
  // per change whatever made it. When the room becomes known or changes, its
  // picks are loaded (adjusted during render, like the fit result in
  // useStageGeometry) — except a choice made before a mint's first state,
  // which is this room's and carries over. Keyed by the code in lower case,
  // as the grant handoff is: a link's code may be typed in either case
  // before the relay's own form of it arrives.
  const [visState, setVisState] = useState<VisState & { key: string; touched: boolean }>(() => ({
    key: picksKey,
    touched: false,
    videosOff: loadVideosOff(),
    picks: loadRoomPicks(picksKey),
  }));
  let vis = visState;
  if (visState.key !== picksKey) {
    const carried = visState.key === '' && visState.touched;
    vis = { ...visState, key: picksKey, picks: carried ? visState.picks : loadRoomPicks(picksKey) };
    setVisState(vis);
  }
  const visibility: RoomVisibility = visibilityOf(vis);
  const updateVis = useCallback((change: (s: VisState) => VisState) => {
    setVisState((prev) => {
      const next = change(prev);
      if (next === prev) return prev;
      return { key: prev.key, touched: prev.touched || next.picks !== prev.picks, videosOff: next.videosOff, picks: next.picks };
    });
  }, []);
  useEffect(() => saveVideosOff(vis.videosOff), [vis.videosOff]);
  useEffect(() => saveRoomPicks(vis.key, vis.picks), [vis.key, vis.picks]);
  const [visOpen, setVisOpen] = useState(false);

  // Layout mode, persisted. A phone lays out every mode, as a desktop does;
  // only a camera room's phone call is Focus (useCallLayout, docs/93 CM6).
  // allMode is the last all-POV mode chosen (grid or fit), where 0 returns
  // to (docs/87 D2).
  // Mobile review F5: with nothing saved, a portrait phone starts in Fit,
  // which stacks the streams and keeps each name on its video.
  const [initialMode] = useState<RoomMode>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PORTRAIT_PHONE_QUERY).matches
      ? 'fit'
      : 'grid',
  );
  const [mode, setModeState] = useState<RoomMode>(() => loadRoomMode(initialMode));
  const [allMode, setAllMode] = useState<RoomAllMode>(() => {
    const m = loadRoomMode(initialMode);
    return m === 'grid' || m === 'fit' ? m : loadRoomAllMode(initialMode === 'fit' ? 'fit' : 'grid');
  });
  // R91 (docs/95 D8): a room with cameras has no layout segment. Its stage
  // arranges itself, and the one choice left, with two or more screens on
  // it, is all of them or one big (gawk:call-screens). Such a room never
  // writes the layout above, and what is stored there does not reach it.
  // The view keeps camerasRef current (it knows when the room is a call).
  const camerasRef = useRef(false);
  const [callScreens, setCallScreensState] = useState<CallScreens>(loadCallScreens);
  const setCallScreens = useCallback(
    (next: CallScreens) => {
      setCallScreensState(next);
      saveCallScreens(next);
      // As picking a layout does (D8 of docs/90): it leaves None.
      updateVis((s) => revealStream(s, null));
    },
    [updateVis],
  );
  const setMode = useCallback(
    (next: RoomMode) => {
      if (camerasRef.current) {
        setCallScreens(next === 'focus' ? 'one' : 'all');
        return;
      }
      setModeState(next);
      saveRoomMode(next);
      if (next === 'grid' || next === 'fit') {
        setAllMode(next);
        saveRoomAllMode(next);
      }
      // D8: picking a layout leaves None, as clicking Grid left Hide videos.
      updateVis((s) => revealStream(s, null));
    },
    [updateVis, setCallScreens],
  );

  // Every stream with its room number, and the ones on the stage (D4, D7).
  const numbered = useMemo(() => numberStreams(attachments), [attachments]);
  const roomIds = useMemo(() => new Set(attachments.map((a) => a.broadcastId)), [attachments]);
  const shown = useMemo(() => {
    const all = shownStreams(numbered, vis);
    return blocked.size === 0 ? all : all.filter((n) => !blocked.has(n.attachment.broadcastId));
  }, [numbered, vis, blocked]);
  const shownIds = useMemo(() => new Set(shown.map((s) => s.attachment.broadcastId)), [shown]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  // D9: focus skips hidden streams.
  const focused =
    shown.find((s) => s.attachment.broadcastId === focusedId)?.attachment ?? shown[0]?.attachment ?? null;
  // ...and moves for good when the user hides the focused stream, so showing
  // it again doesn't pull focus (and audio) back from the stream being
  // watched. Only a hidden one: a stream that left the room keeps its claim,
  // and focus returns when it is attached again. Adjusted during render, like
  // the fit result in useStageGeometry.
  if (focusedId !== null && focused !== null && roomIds.has(focusedId) && !shownIds.has(focusedId)) {
    setFocusedId(focused.broadcastId);
  }
  // Every visibility change the user makes first pins focus nobody chose (the
  // first stream shown), so it can't move when a stream ahead of it comes and
  // goes. A chosen one is left alone: if it has left the room, its claim
  // stands.
  const changeVis = (change: (s: VisState) => VisState) => {
    if (focusedId === null && focused !== null) setFocusedId(focused.broadcastId);
    updateVis(change);
  };
  const focus = useCallback(
    (id: string) => {
      setFocusedId(id);
      setMode('focus');
      updateVis((s) => revealStream(s, id));
    },
    [setMode, updateVis],
  );
  // D7: a number is the stream's place in the room, hidden or not. The
  // plain key shows and focuses it; with Shift it hides or shows it.
  const focusIndex = useCallback(
    (i: number) => {
      const a = attachments[i];
      if (a) focus(a.broadcastId);
    },
    [attachments, focus],
  );
  const toggleIndex = (i: number) => {
    const a = attachments[i];
    if (a) changeVis((s) => toggleStreamByKey(s, a.broadcastId, roomIds));
  };
  useHotkey({ key: '1' }, () => focusIndex(0));
  useHotkey({ key: '2' }, () => focusIndex(1));
  useHotkey({ key: '3' }, () => focusIndex(2));
  useHotkey({ key: '4' }, () => focusIndex(3));
  useHotkey({ key: '1', shift: true }, () => toggleIndex(0));
  useHotkey({ key: '2', shift: true }, () => toggleIndex(1));
  useHotkey({ key: '3', shift: true }, () => toggleIndex(2));
  useHotkey({ key: '4', shift: true }, () => toggleIndex(3));
  useHotkey({ key: '0' }, () => setMode(allMode));

  return {
    visibility,
    updateVis,
    changeVis,
    visOpen,
    setVisOpen,
    mode,
    setMode,
    callScreens,
    setCallScreens,
    camerasRef,
    numbered,
    roomIds,
    shown,
    shownIds,
    setFocusedId,
    focused,
    focus,
  };
}
