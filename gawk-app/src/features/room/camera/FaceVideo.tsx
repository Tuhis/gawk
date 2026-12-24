// The two pictures of a room camera (R89, docs/93 §5.3, §5.4, D20): FaceVideo
// is somebody else's camera, played from the relay at the live edge; SelfView
// is your own, drawn from the local track and never a round trip.
//
// Both fill the box they are given and crop to it (object-fit: cover), so the layout
// can make the box a circle bubble or a tile without the picture knowing.
// Neither draws a name, a ring or a placeholder: FaceVideo reports its state
// (onState, data-state) and the layout decides what stands in for a face
// that is not live.

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { cameraOf, useRoomStore } from '../../../state/roomStore';
import { useBlockMatcher } from '../../report/useBlockMatcher';
import { SELF_VIEW_LABEL, faceLabel } from './cameraCopy';
import { useCameraStore } from './cameraStore';
import { FacePlayer, type FaceState } from './facePlayer';
import { forgetFace, noteFace } from './faceCensus';
import { useRoomCameraContext } from './RoomCamera';

// A frame's own pixel size: the canvas takes it, so the frame is drawn whole
// with no source rectangle, and the stylesheet crops the canvas to its box
// (object-fit: cover). Owner report 2026-12-07: an iPhone squeezed a 16:9
// face into its tile when the crop was a nine-argument drawImage of the
// VideoFrame against a canvas sized to the box.
export function framePixels(frame: VideoFrame): { width: number; height: number } {
  const r = frame.visibleRect;
  return r ? { width: r.width, height: r.height } : { width: frame.displayWidth, height: frame.displayHeight };
}

const FILL: CSSProperties = { display: 'block', width: '100%', height: '100%', objectFit: 'cover' };

// True while the tab is in the background. Driven by the document's own
// event, so a face closes and reopens on a real visibility change only.
function useDocumentHidden(): boolean {
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
  useEffect(() => {
    const on = () => setHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return hidden;
}

export interface FaceVideoProps {
  // Whose camera, by room participant ID: the face follows the camera roster,
  // so a camera that comes back under a new broadcast ID keeps playing. Your
  // own ID draws the self view instead. Preferred.
  participantId?: number;
  // Or one camera broadcast, when the caller tracks the roster itself.
  broadcastId?: string;
  // Closes the session without unmounting ("Hide camera for you").
  paused?: boolean;
  // For the accessible name; never shown.
  name?: string;
  onState?: (state: FaceState) => void;
  className?: string;
}

// One camera of the room. It holds a /subscribe session exactly while it is
// mounted, not paused, has a camera to show, What to show is not None and the
// tab is visible (docs/93 D20: hiding is unsubscribing).
export function FaceVideo(props: FaceVideoProps) {
  const yourId = useRoomStore((s) => s.snapshot?.yourId ?? null);
  if (props.participantId !== undefined && props.participantId === yourId) {
    return <SelfView className={props.className} />;
  }
  return <RemoteFace {...props} />;
}

function RemoteFace({ participantId, broadcastId, paused = false, name = '', onState, className }: FaceVideoProps) {
  const ctx = useRoomCameraContext();
  const host = ctx?.host ?? null;
  const rosterId = useRoomStore((s) =>
    participantId === undefined ? null : (cameraOf(s.cameraRoster, participantId)?.broadcastId ?? null),
  );
  // R100 (docs/103 D18): a camera whose roster entry names a blocked
  // participant or broadcast is never dialled.
  const roomCode = useRoomStore((s) => s.snapshot?.code ?? null);
  const blocks = useBlockMatcher(roomCode);
  const isBlocked = (pid: number | undefined, bid: string | null) =>
    (pid !== undefined && blocks.person(pid)) || (bid !== null && blocks.stream(bid));
  const blockedRef = useRef(isBlocked);
  blockedRef.current = isBlocked;
  const rawId = participantId === undefined ? (broadcastId ?? null) : rosterId;
  const id = isBlocked(participantId, rawId) ? null : rawId;
  const hidden = useDocumentHidden();
  const target = host !== null && !paused && !hidden && !ctx?.facesOff ? id : null;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const playerRef = useRef<FacePlayer | null>(null);
  const [state, setState] = useState<FaceState>('off');
  // This face in the page's census (faceCensus.ts), for the call session's
  // telemetry.
  const [censusKey] = useState(() => ({}));
  useEffect(() => () => forgetFace(censusKey), [censusKey]);
  const onStateRef = useRef(onState);
  onStateRef.current = onState;
  // Read by the player when a session ends with 4014: the roster's ID for
  // this person right now, which may already be a new camera's.
  const participantRef = useRef(participantId);
  participantRef.current = participantId;
  const explicitRef = useRef(broadcastId ?? null);
  explicitRef.current = broadcastId ?? null;

  // One player per mount. It dials nothing until it has a target.
  useEffect(() => {
    if (host === null) return;
    const player = new FacePlayer({
      watch: host.watch,
      createPipeline: host.createFacePipeline,
      currentId: () => {
        const pid = participantRef.current;
        const bid = pid === undefined ? explicitRef.current : (cameraOf(useRoomStore.getState().cameraRoster, pid)?.broadcastId ?? null);
        return blockedRef.current(pid, bid) ? null : bid;
      },
      onFrame: (frame) => {
        try {
          const canvas = canvasRef.current;
          if (canvas) {
            const { width, height } = framePixels(frame);
            // Only a new size clears the canvas, and this frame covers it.
            if (canvas.width !== width) canvas.width = width;
            if (canvas.height !== height) canvas.height = height;
            canvas.getContext('2d')?.drawImage(frame, 0, 0, width, height);
          }
        } finally {
          frame.close();
        }
      },
      onState: (s) => {
        setState(s);
        noteFace(censusKey, s);
        onStateRef.current?.(s);
      },
    });
    playerRef.current = player;
    return () => {
      if (playerRef.current === player) playerRef.current = null;
      player.dispose();
    };
  }, [host, censusKey]);

  // The dial input. A change is a deliberate (re)dial or a close: the camera
  // this face shows, and whether it is on screen at all.
  useEffect(() => {
    playerRef.current?.setTarget(target);
  }, [target, host]);

  return (
    <canvas
      ref={canvasRef}
      className={className}
      style={FILL}
      role="img"
      aria-label={faceLabel(name, state)}
      data-testid="face-video"
      data-state={state}
    />
  );
}

// Your own camera: the local track, mirrored unless "Mirror my view" is off.
// Renders nothing while the camera is not open.
export function SelfView({ className }: { className?: string }) {
  const stream = useCameraStore((s) => s.localStream);
  const mirror = useCameraStore((s) => s.mirror);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    return () => {
      video.srcObject = null;
    };
  }, [stream]);
  if (stream === null) return null;
  return (
    <video
      ref={videoRef}
      className={className}
      style={{ ...FILL, objectFit: 'cover', transform: mirror ? 'scaleX(-1)' : undefined }}
      autoPlay
      muted
      playsInline
      aria-label={SELF_VIEW_LABEL}
      data-testid="self-view"
      data-mirrored={mirror ? 'true' : 'false'}
    />
  );
}
