// What the room view needs to draw the call (R89, docs/93 §5.5): the people
// on the stage, where each face goes, who is speaking, and the three things a
// viewer chooses about faces — docked or on streams, which edge Focus keeps
// them on, and whose camera is hidden for them. The model is stagePeople.ts;
// this reads the stores for it and holds the choices.
//
// In a room without cameras it returns nobody, and the room view draws
// nothing of the call (OD16).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRoomStore } from '../../../state/roomStore';
import type { RoomState } from '../../../transport/wire';
import type { CameraActions } from '../camera/RoomCamera';
import { inVoice, useVoiceStore } from '../voice/voiceStore';
import {
  loadFacesDocked,
  loadFacesSide,
  loadHiddenCameras,
  saveFacesDocked,
  saveFacesSide,
  saveHiddenCameras,
  type FacesSide,
} from './facePrefs';
import {
  placeFaces,
  stageLayoutOf,
  stagePeople,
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
}

export function useCallStage({ capable, snapshot, roomKey, attachmentIds, shownIds, focusedId, mode }: Options): CallStage {
  const voiceRoster = useRoomStore((s) => s.voiceRoster);
  const cameraRoster = useRoomStore((s) => s.cameraRoster);
  const owners = useRoomStore((s) => s.streamOwners);
  const ownSession = useVoiceStore((s) => s.ownSession);
  const connected = useVoiceStore((s) => s.phase === 'connected');
  const speaking = useVoiceStore((s) => s.speaking);
  const talking = useVoiceStore((s) => s.talking);

  const people = useMemo(
    () =>
      capable && snapshot
        ? stagePeople({
            participants: snapshot.participants,
            yourId: snapshot.yourId,
            voice: voiceRoster,
            ownSession,
            cameras: cameraRoster,
            owners,
            attachmentIds,
          })
        : NOBODY,
    [capable, snapshot, voiceRoster, ownSession, cameraRoster, owners, attachmentIds],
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

  const layout = stageLayoutOf(attachmentIds.length, shownIds.length, mode);
  const placement = useMemo(
    () => placeFaces(people, { layout, shownIds, focusedId, docked }),
    [people, layout, shownIds, focusedId, docked],
  );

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
  const canPlay = useCallback((person: StagePerson) => !hiddenNames.includes(person.name), [hiddenNames]);
  const menuParts = useCallback(
    (person: StagePerson): FaceMenuParts => ({
      volume: connected && person.voice !== null && !person.you,
      cameraHidden: person.camera && !person.you ? hiddenNames.includes(person.name) : null,
      docked: layout === 'all' ? docked : null,
    }),
    [connected, hiddenNames, layout, docked],
  );

  return { people, layout, placement, isSpeaking, streamSpeaking, canPlay, menuParts, toggleHidden, docked, toggleDocked, side, setSide };
}

// Joining voice with the join card's camera toggle on starts the camera once
// the voice session has connected (docs/93 §5.6). Armed by the join; fired by
// the voice store's own change to 'connected', never by a re-render; dropped
// if the join fails or is left.
export function useCameraAfterVoice(actions: CameraActions): () => void {
  const armed = useRef(false);
  // `actions` is the camera host's, stable for the life of the room view.
  useEffect(
    () =>
      useVoiceStore.subscribe((s, prev) => {
        if (!armed.current || s.phase === prev.phase) return;
        if (s.phase === 'connected') {
          armed.current = false;
          actions.turnOn();
        } else if (!inVoice(s.phase)) {
          armed.current = false;
        }
      }),
    [actions],
  );
  return useCallback(() => {
    armed.current = true;
  }, []);
}
