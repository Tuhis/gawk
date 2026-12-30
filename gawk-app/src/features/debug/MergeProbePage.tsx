// #/debug/merge: can this phone show several streams in the native fullscreen
// player by merging them into one? (docs/27 "Several streams at once".) Pick a
// count, Start, then Fullscreen for ten seconds, come back and copy the result.

import { useEffect, useRef, useState } from 'react';
import { useFullscreen } from '../../lib/useFullscreen';
import { MergeProbe, type MergeStats } from './mergeProbe';

const SIZES = [
  { label: '1080p', width: 1920, height: 1080, bitrate: 8_000_000 },
  { label: '720p', width: 1280, height: 720, bitrate: 4_000_000 },
];

export function MergeProbePage() {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const probeRef = useRef<MergeProbe | null>(null);
  const [sources, setSources] = useState(2);
  const [size, setSize] = useState(0);
  const [fps, setFps] = useState(30);
  const [running, setRunning] = useState(false);
  const [stats, setStats] = useState<MergeStats | null>(null);
  const [fullscreenStats, setFullscreenStats] = useState<MergeStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { isFullscreen, tier, toggle } = useFullscreen(rootRef, video, {
    onNativeEnter: () => probeRef.current?.reset(),
    onNativeExit: () => setFullscreenStats(probeRef.current?.stats() ?? null),
  });

  useEffect(() => {
    if (!running || !video) return;
    const probe = new MergeProbe(video, { sources, fps, ...SIZES[size] });
    probeRef.current = probe;
    probe.start().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    const t = setInterval(() => setStats(probe.stats()), 1000);
    return () => {
      clearInterval(t);
      probe.stop();
      probeRef.current = null;
    };
  }, [running, video, sources, size, fps]);

  const result = JSON.stringify(
    { userAgent: navigator.userAgent, sources, output: SIZES[size].label, fps, tier, error, inFullscreen: fullscreenStats, now: stats },
    null,
    1,
  );

  return (
    <div ref={rootRef} style={{ padding: 16, maxWidth: 720, margin: '0 auto' }}>
      <h2>Merged streams in native fullscreen</h2>
      <p>
        Press Start, wait for the picture, then Fullscreen. Stay there for ten seconds and look: every numbered colour
        should be there and moving. Come back and press Copy result.
      </p>
      <p>
        <label>
          Streams{' '}
          <select value={sources} disabled={running} onChange={(e) => setSources(Number(e.target.value))}>
            {[1, 2, 3, 4].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>{' '}
        <label>
          Picture{' '}
          <select value={size} disabled={running} onChange={(e) => setSize(Number(e.target.value))}>
            {SIZES.map((s, i) => (
              <option key={s.label} value={i}>
                {s.label}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          Rate{' '}
          <select value={fps} disabled={running} onChange={(e) => setFps(Number(e.target.value))}>
            <option value={30}>30 fps</option>
            <option value={60}>60 fps</option>
          </select>
        </label>
      </p>
      <p style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          onClick={() => {
            setError(null);
            setStats(null);
            setFullscreenStats(null);
            setRunning(!running);
          }}
        >
          {running ? 'Stop' : 'Start'}
        </button>
        <button disabled={!running} onClick={() => void video?.play().catch(() => {})}>
          Play here
        </button>
        <button disabled={!running} onClick={toggle}>
          {isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
        </button>
        <button onClick={() => void navigator.clipboard?.writeText(result)}>Copy result</button>
      </p>
      <video ref={setVideo} playsInline muted style={{ width: '100%', aspectRatio: '16 / 9', background: '#000' }} />
      <pre style={{ fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }} data-testid="merge-result">
        {result}
      </pre>
    </div>
  );
}
