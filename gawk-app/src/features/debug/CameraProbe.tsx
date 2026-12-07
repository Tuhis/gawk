// #/debug/camera: what this browser's camera frames carry, measured on the
// device (owner reports 2026-12-07: an iPhone's camera reaches viewers on its
// side, and a phone squeezes another person's face into its square).
//
// Nothing runs until Start is pressed. The camera is opened exactly as a room
// camera is (media/camera.ts' constraints), frames are taken the way
// capture.ts takes them where there is no MediaStreamTrackProcessor (a
// <video> and requestVideoFrameCallback), and the page shows, for one frame:
//
//   - the frame's own numbers (rotation, flip, coded/visible/display size)
//     beside the <video> element's size;
//   - the frame drawn as is, the <video> drawn into a 2D canvas, and a
//     VideoFrame made from a 2D canvas drawn back (is it black on iOS?);
//   - a centre-square crop with drawImage's nine arguments, from the frame
//     and from a VP8 encode → decode round trip, with the decoded frame's
//     numbers (does the crop squeeze?);
//   - the same two frames cropped the way a room tile crops a face
//     (FaceVideo.tsx: the canvas is the frame's own size, the frame is drawn
//     whole, and CSS object-fit: cover crops it), for comparison.
//
// One screenshot of the page answers both reports.

import { useRef, useState } from 'react';
import { cameraConstraints } from '../../media/camera';
import { framePixels } from '../room/camera/FaceVideo';
import styles from './debug.module.css';

type Lines = [string, string][];

function frameLines(prefix: string, f: VideoFrame): Lines {
  const o = f as VideoFrame & { rotation?: unknown; flip?: unknown };
  const vr = f.visibleRect;
  return [
    [`${prefix} rotation`, o.rotation === undefined ? '(absent)' : String(o.rotation)],
    [`${prefix} flip`, o.flip === undefined ? '(absent)' : String(o.flip)],
    [`${prefix} coded`, `${f.codedWidth}×${f.codedHeight}`],
    [`${prefix} visibleRect`, vr ? `${vr.x},${vr.y} ${vr.width}×${vr.height}` : '(null)'],
    [`${prefix} display`, `${f.displayWidth}×${f.displayHeight}`],
    [`${prefix} format`, String(f.format)],
  ];
}

// The frame's upright-looking size, for the canvases: its display size.
function sized(canvas: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D | null {
  canvas.width = Math.max(1, w);
  canvas.height = Math.max(1, h);
  return canvas.getContext('2d');
}

function cropSquare(ctx: CanvasRenderingContext2D, src: CanvasImageSource, w: number, h: number, box: number): void {
  const side = Math.min(w, h);
  ctx.drawImage(src, (w - side) / 2, (h - side) / 2, side, side, 0, 0, box, box);
}

// A room tile's crop: the frame drawn whole at its own pixel size; the
// canvas's object-fit: cover (pic's `cover`) does the cropping.
function drawWhole(canvas: HTMLCanvasElement, frame: VideoFrame): void {
  const { width, height } = framePixels(frame);
  sized(canvas, width, height)?.drawImage(frame, 0, 0, width, height);
}

async function roundTrip(frame: VideoFrame): Promise<VideoFrame> {
  const width = frame.displayWidth - (frame.displayWidth % 2);
  const height = frame.displayHeight - (frame.displayHeight % 2);
  return new Promise<VideoFrame>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('round trip timed out')), 8000);
    const decoder = new VideoDecoder({
      output: (out) => {
        clearTimeout(timer);
        resolve(out);
        decoder.close();
      },
      error: (e) => reject(e),
    });
    const encoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (meta?.decoderConfig) decoder.configure(meta.decoderConfig);
        decoder.decode(chunk);
        void decoder.flush().catch(() => {});
      },
      error: (e) => reject(e),
    });
    encoder.configure({ codec: 'vp8', width, height, bitrate: 1_000_000, framerate: 30, latencyMode: 'realtime' });
    encoder.encode(frame, { keyFrame: true });
    void encoder.flush().then(() => encoder.close(), reject);
  });
}

export function CameraProbe() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const asIs = useRef<HTMLCanvasElement | null>(null);
  const fromVideo = useRef<HTMLCanvasElement | null>(null);
  const fromCanvasFrame = useRef<HTMLCanvasElement | null>(null);
  const cropFrame = useRef<HTMLCanvasElement | null>(null);
  const cropDecoded = useRef<HTMLCanvasElement | null>(null);
  const coverFrame = useRef<HTMLCanvasElement | null>(null);
  const coverDecoded = useRef<HTMLCanvasElement | null>(null);
  const [lines, setLines] = useState<Lines>([]);
  const [busy, setBusy] = useState(false);

  const add = (more: Lines) => setLines((l) => [...l, ...more]);

  const start = async () => {
    setBusy(true);
    setLines([
      ['userAgent', navigator.userAgent],
      ['MSTP on window', String(typeof (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor === 'function')],
      ['VideoFrame.prototype.rotation', String('rotation' in VideoFrame.prototype)],
    ]);
    try {
      const stream = await navigator.mediaDevices.getUserMedia(cameraConstraints({ facing: 'user' }));
      const track = stream.getVideoTracks()[0];
      const s = track.getSettings();
      add([['getSettings (reference only)', `${s.width}×${s.height}`]]);
      const video = videoRef.current!;
      video.srcObject = stream;
      await video.play();
      if (typeof video.requestVideoFrameCallback !== 'function') throw new Error('no requestVideoFrameCallback');
      await new Promise<void>((resolve) => video.requestVideoFrameCallback(() => resolve()));
      add([['<video> videoWidth×videoHeight', `${video.videoWidth}×${video.videoHeight}`]]);

      const frame = new VideoFrame(video, { timestamp: 0 });
      add(frameLines('frame', frame));

      const a = sized(asIs.current!, frame.displayWidth, frame.displayHeight);
      a?.drawImage(frame, 0, 0, frame.displayWidth, frame.displayHeight);

      const b = sized(fromVideo.current!, video.videoWidth, video.videoHeight);
      b?.drawImage(video, 0, 0, video.videoWidth, video.videoHeight);

      // A VideoFrame made from a 2D canvas, drawn back.
      if (typeof OffscreenCanvas !== 'undefined') {
        const off = new OffscreenCanvas(video.videoWidth, video.videoHeight);
        off.getContext('2d')?.drawImage(video, 0, 0, video.videoWidth, video.videoHeight);
        const viaCanvas = new VideoFrame(off, { timestamp: 0 });
        add(frameLines('canvas frame', viaCanvas));
        sized(fromCanvasFrame.current!, viaCanvas.displayWidth, viaCanvas.displayHeight)?.drawImage(viaCanvas, 0, 0);
        viaCanvas.close();
      } else {
        add([['OffscreenCanvas', '(absent)']]);
      }

      const c = sized(cropFrame.current!, 160, 160);
      if (c) cropSquare(c, frame, frame.displayWidth, frame.displayHeight, 160);
      drawWhole(coverFrame.current!, frame);

      try {
        const decoded = await roundTrip(frame);
        add(frameLines('decoded', decoded));
        const d = sized(cropDecoded.current!, 160, 160);
        if (d) cropSquare(d, decoded, decoded.displayWidth, decoded.displayHeight, 160);
        drawWhole(coverDecoded.current!, decoded);
        decoded.close();
      } catch (e) {
        add([['round trip', String(e)]]);
      }
      frame.close();
      for (const t of stream.getTracks()) t.stop();
    } catch (e) {
      add([['error', String(e)]]);
    } finally {
      setBusy(false);
    }
  };

  const pic = (label: string, ref: React.RefObject<HTMLCanvasElement | null>, cover = false) => (
    <figure style={{ margin: 0 }}>
      <canvas
        ref={ref}
        style={
          cover
            ? { width: 160, height: 160, objectFit: 'cover', background: '#222', display: 'block' }
            : { width: 160, height: 'auto', maxHeight: 220, objectFit: 'contain', background: '#222', display: 'block' }
        }
      />
      <figcaption style={{ fontSize: 12 }}>{label}</figcaption>
    </figure>
  );

  return (
    <div className={styles.index}>
      <h1>Camera probe</h1>
      <p>Hold the phone the way you hold it in a call, press Start, and take one screenshot of the whole page.</p>
      <button type="button" onClick={() => void start()} disabled={busy}>
        {busy ? 'Measuring…' : 'Start'}
      </button>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
        <figure style={{ margin: 0 }}>
          <video ref={videoRef} muted playsInline style={{ width: 160, background: '#222', display: 'block' }} />
          <figcaption style={{ fontSize: 12 }}>&lt;video&gt;</figcaption>
        </figure>
        {pic('frame as is', asIs)}
        {pic('<video> → 2D canvas', fromVideo)}
        {pic('2D canvas → VideoFrame', fromCanvasFrame)}
        {pic('frame, square crop', cropFrame)}
        {pic('decoded, square crop', cropDecoded)}
        {pic('frame, CSS crop (tile)', coverFrame, true)}
        {pic('decoded, CSS crop (tile)', coverDecoded, true)}
      </div>
      <table style={{ marginTop: 12, fontSize: 12, borderCollapse: 'collapse' }}>
        <tbody>
          {lines.map(([k, v], i) => (
            <tr key={i}>
              <td style={{ paddingRight: 12, verticalAlign: 'top', whiteSpace: 'nowrap' }}>{k}</td>
              <td style={{ wordBreak: 'break-all' }}>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
