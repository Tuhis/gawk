// The two pictures of a room camera (R89, docs/93 §5.3, §5.4, D20): FaceVideo
// is somebody else's camera, played from the relay at the live edge; SelfView
// is your own, drawn from the local track and never a round trip.
//
// Both fill the box they are given and crop to it ("cover"), so the layout
// can make the box a circle bubble or a tile without the picture knowing.
// Neither draws a name, a ring or a placeholder: FaceVideo reports its state
// (onState, data-state) and the layout decides what stands in for a face
// that is not live.

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { cameraOf, useRoomStore } from '../../../state/roomStore';
import { SELF_VIEW_LABEL, faceLabel } from './cameraCopy';
import { useCameraStore } from './cameraStore';
import { FacePlayer, type FaceState } from './facePlayer';
import { useRoomCameraContext } from './RoomCamera';

// The part of a w×h source that fills a box of the given shape, centred.
export function coverCrop(
  srcWidth: number,
  srcHeight: number,
  boxWidth: number,
  boxHeight: number,
): { sx: number; sy: number; sw: number; sh: number } {
  if (srcWidth <= 0 || srcHeight <= 0 || boxWidth <= 0 || boxHeight <= 0) {
    return { sx: 0, sy: 0, sw: Math.max(0, srcWidth), sh: Math.max(0, srcHeight) };
  }
  const boxAspect = boxWidth / boxHeight;
  if (srcWidth / srcHeight > boxAspect) {
    const sw = srcHeight * boxAspect;
    return { sx: (srcWidth - sw) / 2, sy: 0, sw, sh: srcHeight };
  }
  const sh = srcWidth / boxAspect;
  return { sx: 0, sy: (srcHeight - sh) / 2, sw: srcWidth, sh };
}

// Gives a canvas a new backing size and keeps what it showed. Setting a
// canvas's width or height clears it, and a face's box changes size while it
// plays (the speaker's bubble grows, tiles reflow): without this the initial
// behind the canvas shows until the next frame arrives. The old picture is
// put back cropped to the new shape, as a frame would be.
export function resizeKeepingPicture(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  makeScratch: () => HTMLCanvasElement = () => document.createElement('canvas'),
): void {
  if (canvas.width === width && canvas.height === height) return;
  let kept: HTMLCanvasElement | null = null;
  try {
    if (canvas.width > 0 && canvas.height > 0) {
      const scratch = makeScratch();
      scratch.width = canvas.width;
      scratch.height = canvas.height;
      const c2d = scratch.getContext('2d');
      if (c2d) {
        c2d.drawImage(canvas, 0, 0);
        kept = scratch;
      }
    }
  } catch {
    // Nothing to keep: the next frame draws the face.
  }
  canvas.width = width;
  canvas.height = height;
  if (kept === null) return;
  try {
    const { sx, sy, sw, sh } = coverCrop(kept.width, kept.height, width, height);
    canvas.getContext('2d')?.drawImage(kept, sx, sy, sw, sh, 0, 0, width, height);
  } catch {
    // As above.
  }
}

const FILL: CSSProperties = { display: 'block', width: '100%', height: '100%' };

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
  const id = participantId === undefined ? (broadcastId ?? null) : rosterId;
  const hidden = useDocumentHidden();
  const target = host !== null && !paused && !hidden && !ctx?.facesOff ? id : null;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const playerRef = useRef<FacePlayer | null>(null);
  const [state, setState] = useState<FaceState>('off');
  const onStateRef = useRef(onState);
  onStateRef.current = onState;
  // Read by the player when a session ends with 4014: the roster's ID for
  // this person right now, which may already be a new camera's.
  const participantRef = useRef(participantId);
  participantRef.current = participantId;
  const explicitRef = useRef(broadcastId ?? null);
  explicitRef.current = broadcastId ?? null;

  // The canvas's backing size follows its box, so the crop is computed
  // against what is on screen.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const fit = () => {
      const ratio = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1;
      const w = Math.max(1, Math.round(canvas.clientWidth * ratio));
      const h = Math.max(1, Math.round(canvas.clientHeight * ratio));
      resizeKeepingPicture(canvas, w, h);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  // One player per mount. It dials nothing until it has a target.
  useEffect(() => {
    if (host === null) return;
    const player = new FacePlayer({
      watch: host.watch,
      createPipeline: host.createFacePipeline,
      currentId: () => {
        const pid = participantRef.current;
        if (pid === undefined) return explicitRef.current;
        return cameraOf(useRoomStore.getState().cameraRoster, pid)?.broadcastId ?? null;
      },
      onFrame: (frame) => {
        try {
          const canvas = canvasRef.current;
          const c2d = canvas?.getContext('2d') ?? null;
          if (canvas && c2d) {
            const { sx, sy, sw, sh } = coverCrop(frame.displayWidth, frame.displayHeight, canvas.width, canvas.height);
            c2d.drawImage(frame, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
          }
        } finally {
          frame.close();
        }
      },
      onState: (s) => {
        setState(s);
        onStateRef.current?.(s);
      },
    });
    playerRef.current = player;
    return () => {
      if (playerRef.current === player) playerRef.current = null;
      player.dispose();
    };
  }, [host]);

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
