// A room's merged picture as the thing iPhone fullscreen presents: the hidden
// video, the merger behind it, and the streams' sound held back to match it.

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import viewerStyles from '../../viewer/viewer.module.css';
import type { RoomAudioMixer } from '../roomAudio';
import type { NativeSurface } from '../RoomTile';
import { ACTIVE_FPS, IDLE_FPS, mergeSupported, StreamMerger, type MergeSource } from './streamMerger';

// The merged picture's place among the broadcast IDs a surface is named by.
export const MERGED_SURFACE = 'merged';

// The delay until the player's own is known (measured 569–652 ms).
const FIRST_DELAY_MS = 600;
const DELAY_CHECK_MS = 500;
// A change of delay is a small jump in the sound, so not for less than this.
const DELAY_SLACK_MS = 60;

export function useMergedNative({
  wanted,
  sources,
  active,
  setActive,
  mixerRef,
  onSurface,
}: {
  wanted: boolean;
  sources: MergeSource[];
  // The player is up: the caller's state, which its layout reads too.
  active: boolean;
  setActive: (active: boolean) => void;
  mixerRef: RefObject<RoomAudioMixer | null>;
  onSurface: (id: string, surface: NativeSurface | null) => void;
}) {
  const [failed, setFailed] = useState(false);
  const [supported] = useState(mergeSupported);
  const on = wanted && supported && !failed;
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const mergerRef = useRef<StreamMerger | null>(null);
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;

  useEffect(() => {
    if (!video) return;
    const merger = new StreamMerger(video, () => setFailed(true));
    merger.setSources(sourcesRef.current);
    mergerRef.current = merger;
    onSurface(MERGED_SURFACE, {
      video,
      // The sound is delayed in the tap, before the player starts.
      onEnter: () => {
        merger.setActive(true);
        mixerRef.current?.setStreamDelay(FIRST_DELAY_MS);
        setActive(true);
      },
      onExit: () => {
        merger.setActive(false);
        mixerRef.current?.setStreamDelay(0);
        setActive(false);
      },
    });
    return () => {
      onSurface(MERGED_SURFACE, null);
      merger.dispose();
      mergerRef.current = null;
      // The player closes with its element, and reports nothing.
      mixerRef.current?.setStreamDelay(0);
      setActive(false);
    };
  }, [video, onSurface, mixerRef, setActive]);

  // By value: the list is built on every render of the room.
  const key = sources.map((s) => `${s.id}\n${s.label}\n${s.video ? 1 : 0}`).join('\n\n');
  useEffect(() => {
    mergerRef.current?.setSources(sourcesRef.current);
  }, [key]);

  useEffect(() => {
    if (!active) return;
    let set = FIRST_DELAY_MS;
    const t = setInterval(() => {
      const lag = mergerRef.current?.lagMs() ?? null;
      if (lag === null || lag < 0 || Math.abs(lag - set) < DELAY_SLACK_MS) return;
      set = lag;
      mixerRef.current?.setStreamDelay(lag);
    }, DELAY_CHECK_MS);
    return () => clearInterval(t);
  }, [active, mixerRef]);

  const onFrame = useCallback((id: string, frame: VideoFrame) => {
    if (mergerRef.current) mergerRef.current.setFrame(id, frame);
    else frame.close();
  }, []);

  return {
    // How many frames a second each tile hands over; 0 is none.
    fps: on ? (active ? ACTIVE_FPS : IDLE_FPS) : 0,
    onFrame,
    element: on ? (
      <video
        ref={setVideo}
        className={viewerStyles.presentationVideo}
        playsInline
        muted
        aria-hidden="true"
        data-testid="merged-video"
      />
    ) : null,
  };
}
