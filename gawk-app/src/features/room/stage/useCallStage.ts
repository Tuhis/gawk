// What the room view needs to draw the call (R89, docs/93 §5.5): the people
// on the stage, where each face goes, who is speaking, and the three things a
// viewer chooses about faces — docked or on streams, which edge Focus keeps
// them on, and whose camera is hidden for them. The model is stagePeople.ts;
// this reads the stores for it and holds the choices.
//
// In a room without cameras it returns nobody, and the room view draws
// nothing of the call (OD16).

import { useCallback, useMemo, useState } from 'react';
import { useRoomStore } from '../../../state/roomStore';
import type { RoomState } from '../../../transport/wire';
import { useVoiceStore } from '../voice/voiceStore';
import { useBlockMatcher } from '../../report/useBlockMatcher';
import { BLOCKED_PERSON } from '../../report/reportCopy';
import {
  loadFaceSpots,
  loadFacesDocked,
  loadFacesSide,
  loadHiddenCameras,
  saveFaceSpots,
  saveFacesDocked,
  saveFacesSide,
  saveHiddenCameras,
  withSpot,
  type FacesSide,
  type NamedSpot,
  type SpotKind,
} from './facePrefs';
import type { Spot } from './faceSpots';
import {
  placeFaces,
  stageLayoutOf,
  stagePeople,
  type FaceHome,
  type FaceMenuParts,
  type FacePlacement,
  type StageLayout,
  type StagePerson,
} from './stagePeople';

const NOBODY: StagePerson[] = [];

interface Options {
  // The room has cameras and this browser asked for them.
  capable: boolean;
  snapshot: RoomState | null;
  // The room code in lower case: what the hidden cameras are remembered by.
  roomKey: string;
  // Every stream in the room, and the ones on the stage, in room order.
  attachmentIds: readonly string[];
  shownIds: readonly string[];
  focusedId: string | null;
  // The layout segment as it applies (Grid and Fit show as Focus on a phone).
  mode: 'grid' | 'fit' | 'focus';
}

export interface CallStage {
  people: StagePerson[];
  layout: StageLayout;
  placement: FacePlacement;
  isSpeaking: (person: StagePerson) => boolean;
  // The owner of a stream on the stage is speaking: its tile's outline.
  streamSpeaking: (broadcastId: string) => boolean;
  // Their camera may play: not hidden "for you".
  canPlay: (person: StagePerson) => boolean;
  menuParts: (person: StagePerson) => FaceMenuParts;
  toggleHidden: (person: StagePerson) => void;
  docked: boolean;
  toggleDocked: () => void;
  side: FacesSide;
  setSide: (side: FacesSide) => void;
  // Your own streams in the room, and the one your own preview rides
  // (docs/95 OD18, OD19): a screen of yours among all the screens while the
  // faces are not docked, or your screen when it is the big one. Null
  // everywhere else (a thumbnail, not shown, docked): your preview is the
  // corner circle.
  yourStreams: readonly string[];
  selfStream: string | null;
  // CM10 (D28, D29): where dragged faces sit, by nickname. Focus's in the
  // order they were placed.
  focusSpots: readonly NamedSpot[];
  tileSpots: readonly NamedSpot[];
  // A face let go at a spot, or sent back to its default place with null.
  setSpot: (kind: SpotKind, person: StagePerson, spot: Spot | null) => void;
}

// R100 (docs/103 D18): the stage's people with every blocked one's name
// replaced, on the face and on its voice row.
export function maskBlocked(people: StagePerson[], blocked: (p: StagePerson) => boolean): StagePerson[] {
  if (!people.some(blocked)) return people;
  return people.map((p) =>
    blocked(p) ? { ...p, name: BLOCKED_PERSON, voice: p.voice ? { ...p.voice, label: BLOCKED_PERSON } : null } : p,
  );
}

export function useCallStage({ capable, snapshot, roomKey, attachmentIds, shownIds, focusedId, mode }: Options): CallStage {
  const voiceRoster = useRoomStore((s) => s.voiceRoster);
  const voiceListening = useRoomStore((s) => s.voiceListening);
  const cameraRoster = useRoomStore((s) => s.cameraRoster);
  const owners = useRoomStore((s) => s.streamOwners);
  const ownSession = useVoiceStore((s) => s.ownSession);
  const connected = useVoiceStore((s) => s.phase === 'connected');
  const speaking = useVoiceStore((s) => s.speaking);
  const talking = useVoiceStore((s) => s.talking);

  // R100 (docs/103 D18): a blocked person's face shows no nickname.
  const blocks = useBlockMatcher(roomKey === '' ? null : roomKey);
  const people = useMemo(
    () =>
      capable && snapshot
        ? maskBlocked(
            stagePeople({
              participants: snapshot.participants,
              yourId: snapshot.yourId,
              voice: voiceRoster,
              listening: voiceListening,
              ownSession,
              cameras: cameraRoster,
              owners,
              attachmentIds,
            }),
            (person) =>
              !person.you &&
              (person.participantId !== null
                ? blocks.person(person.participantId)
                : person.voice !== null && blocks.voice({ session: person.voice.session, participantId: 0, name: person.voice.mumbleName })),
          )
        : NOBODY,
    [capable, snapshot, voiceRoster, voiceListening, ownSession, cameraRoster, owners, attachmentIds, blocks],
  );

  const [docked, setDocked] = useState(loadFacesDocked);
  const toggleDocked = useCallback(() => {
    setDocked((d) => {
      saveFacesDocked(!d);
      return !d;
    });
  }, []);
  const [side, setSideState] = useState<FacesSide>(loadFacesSide);
  const setSide = useCallback((next: FacesSide) => {
    saveFacesSide(next);
    setSideState(next);
  }, []);

  // Whose camera is hidden for this viewer, per room, by nickname. Loaded
  // when the room becomes known or changes (adjusted during render, as the
  // room view does its picks).
  const [hidden, setHidden] = useState<{ key: string; names: string[] }>(() => ({ key: roomKey, names: loadHiddenCameras(roomKey) }));
  let hiddenNames = hidden.names;
  if (hidden.key !== roomKey) {
    hiddenNames = loadHiddenCameras(roomKey);
    setHidden({ key: roomKey, names: hiddenNames });
  }
  const toggleHidden = useCallback(
    (person: StagePerson) => {
      setHidden((prev) => {
        const names = prev.names.includes(person.name) ? prev.names.filter((n) => n !== person.name) : [...prev.names, person.name];
        saveHiddenCameras(prev.key, names);
        return { key: prev.key, names };
      });
    },
    [],
  );

  // Dragged faces, per room as the hidden cameras are.
  const [spots, setSpots] = useState<{ key: string; focus: NamedSpot[]; tile: NamedSpot[] }>(() => ({
    key: roomKey,
    focus: loadFaceSpots('focus', roomKey),
    tile: loadFaceSpots('tile', roomKey),
  }));
  let focusSpots = spots.focus;
  let tileSpots = spots.tile;
  if (spots.key !== roomKey) {
    focusSpots = loadFaceSpots('focus', roomKey);
    tileSpots = loadFaceSpots('tile', roomKey);
    setSpots({ key: roomKey, focus: focusSpots, tile: tileSpots });
  }
  const setSpot = useCallback((kind: SpotKind, person: StagePerson, spot: Spot | null) => {
    setSpots((prev) => {
      const next = withSpot(prev[kind], person.name, spot);
      saveFaceSpots(kind, prev.key, next);
      return { ...prev, [kind]: next };
    });
  }, []);

  const layout = stageLayoutOf(attachmentIds.length, shownIds.length, mode);
  const placement = useMemo(
    () => placeFaces(people, { layout, shownIds, focusedId, docked }),
    [people, layout, shownIds, focusedId, docked],
  );

  const yourId = capable && snapshot ? snapshot.yourId : null;
  const yourStreams = useMemo(
    () => (yourId === null ? [] : attachmentIds.filter((id) => owners.some((o) => o.broadcastId === id && o.participantId === yourId))),
    [yourId, attachmentIds, owners],
  );
  const selfStream =
    layout === 'all'
      ? docked
        ? null
        : (shownIds.find((id) => yourStreams.includes(id)) ?? null)
      : layout === 'focus' && focusedId !== null && shownIds.includes(focusedId) && yourStreams.includes(focusedId)
        ? focusedId
        : null;

  const speakingSet = useMemo(() => new Set(speaking), [speaking]);
  // OD14: speaking is shown only to people in voice, worked out locally.
  const isSpeaking = useCallback(
    (person: StagePerson) => {
      const row = person.voice;
      return connected && row !== null && (row.you ? talking : speakingSet.has(row.session));
    },
    [connected, talking, speakingSet],
  );
  const streamSpeaking = useCallback(
    (broadcastId: string) => people.some((p) => p.streamIds.includes(broadcastId) && isSpeaking(p)),
    [people, isSpeaking],
  );
  // Where "Back to …" would return a face: only while it is somewhere else
  // in the layout that is showing.
  const movedFrom = useCallback(
    (person: StagePerson): FaceHome | null => {
      const named = (list: readonly NamedSpot[]) => list.some((s) => s.name === person.name);
      // The circles beside several screens are dragged as Focus's are, and
      // keep the same spots (docs/95 OD17).
      if ((layout === 'focus' || layout === 'all') && placement.column.some((f) => f.person.key === person.key)) {
        return named(focusSpots) ? 'column' : null;
      }
      if ((layout === 'all' || layout === 'focus') && [...placement.onStream.values()].some((p) => p.key === person.key)) {
        return named(tileSpots) ? 'corner' : null;
      }
      return null;
    },
    [layout, placement, focusSpots, tileSpots],
  );
  const canPlay = useCallback((person: StagePerson) => !hiddenNames.includes(person.name), [hiddenNames]);
  const menuParts = useCallback(
    (person: StagePerson): FaceMenuParts => ({
      volume: connected && person.voice !== null && !person.you,
      cameraHidden: person.camera && !person.you ? hiddenNames.includes(person.name) : null,
      docked: layout === 'all' ? docked : null,
      moved: movedFrom(person),
    }),
    [connected, hiddenNames, layout, docked, movedFrom],
  );

  return {
    people,
    layout,
    placement,
    isSpeaking,
    streamSpeaking,
    canPlay,
    menuParts,
    toggleHidden,
    docked,
    toggleDocked,
    yourStreams,
    selfStream,
    side,
    setSide,
    focusSpots,
    tileSpots,
    setSpot,
  };
}
