// #/debug/area-crop: may a shared area be cut without a copy on this machine
// (docs/105 PA0)? Two checks and the switch they decide on.
//
//   - A drawn picture: no permission needed, says whether the encoder honours
//     the crop at all.
//   - The captured screen: the page fills with the same picture and shares the
//     screen it is on, because captured frames reach the encoder another way
//     than drawn ones. It also times both ways.
//
// Everything stays in this browser: nothing connects to a relay.
import { useEffect, useRef, useState } from 'react';
import { acquireDisplayStream, startCapture, stopCapture, type CaptureHandle } from '../../media/capture';
import type { CropResult } from '../../media/areaCropCheck';
import { areaCaptureConfig, DEFAULT_CAPTURE_CONFIG } from '../../media/types';
import { areaCropSetting, setAreaCrop } from '../../state/areaCrop';
import { checkLeaks, checkWide, drawPicture, FrameFeed, timeWays, type LeakReport, type Spread, type Timing, type WideReport } from './areaCropRun';
import styles from './debug.module.css';

const VERDICTS = {
  safe: 'PASS: cutting without a copy kept the rest out',
  unsafe: 'FAIL: cutting without a copy sent something from outside the area',
  unsupported: 'NOT POSSIBLE: the copy is used here either way',
  inconclusive: 'NO ANSWER: the check did not work',
} as const;

const NAME = 24;
const percent = (n: number) => `${(n * 100).toFixed(2)} %`;
const ms = (n: number | null) => (n === null ? '-' : n.toFixed(1)).padStart(6);

function cropLine(r: CropResult): string {
  const padding = r.padding === null ? 'not readable' : percent(r.padding);
  return `${r.way.padEnd(NAME)} ${r.pictures}/${r.sent} pictures, outside ${percent(r.leak.red)}, reddest edge ${percent(r.leak.edge)}, hidden padding ${padding}`;
}

function leakLines(title: string, r: LeakReport): string[] {
  return [
    `${title}: ${VERDICTS[r.verdict]} (${r.why})`,
    `  source ${r.source.size}, coded ${r.source.coded}, ${r.source.format}; area ${r.inside.width}x${r.inside.height} at ${r.inside.x},${r.inside.y}`,
    `  sent whole on purpose: outside ${percent(r.whole.red)}`,
    `  encoders tested: ${r.direct.encoders}; a broadcast of ${r.inside.width}x${r.inside.height} at 60 fps gets ${r.broadcast}`,
    `  ${cropLine(r.copy)}`,
    `  ${cropLine(r.direct)}`,
  ];
}

function timingLines(timings: Timing[]): string[] {
  return [
    'Cost, in ms (middle / slowest 5 %):',
    ...timings.map(
      (t) =>
        `  ${t.way.padEnd(NAME)} ${t.size.padEnd(10)} ${t.encoder}  in the page ${ms(t.workMs.p50)} /${ms(t.workMs.p95)}  until encoded ${ms(t.totalMs.p50)} /${ms(t.totalMs.p95)}  ${t.arrivedFps.toFixed(0)} fps in, ${t.encodedFps.toFixed(0)} encoded, ${t.refused} refused`,
    ),
  ];
}

const aged = (label: string, a: Spread) =>
  `  ${label.padEnd(NAME)} pictures are ${ms(a.p50).trim()} / ${ms(a.p95).trim()} ms old on arrival (middle / oldest 5 %)`;

function wideLines(r: WideReport): string[] {
  const part = (title: string, p: { copy: CropResult; direct: CropResult; verdict: keyof typeof VERDICTS; why: string }) => [
    `${title}: ${VERDICTS[p.verdict]} (${p.why})`,
    `  encoders tested: ${p.direct.encoders}`,
    `  ${cropLine(p.copy)}`,
    `  ${cropLine(p.direct)}`,
  ];
  const s = r.shrunk;
  return [
    `Wide area: ${r.inside.width}x${r.inside.height} of ${r.source.size}, coded ${r.source.coded}, ${r.source.format}, sent at 1080p`,
    ...part('Wide area, A (the encoder scales)', r.scaled),
    ...(typeof s === 'string'
      ? [`Wide area, B (a smaller capture): NOT POSSIBLE: ${s}`]
      : [
          ...part('Wide area, B (a smaller capture)', s),
          `  asked for ${s.askedWidth} wide, got ${s.source.size}, coded ${s.source.coded}, ${s.source.format}`,
        ]),
    ...timingLines(typeof s === 'string' ? r.timings : [...r.timings, ...s.timings]),
    aged('full capture', r.nativeAge),
    ...(typeof s === 'string' ? [] : [aged('smaller capture', s.age)]),
  ];
}

export function AreaCropCheck() {
  const [lines, setLines] = useState<string[]>([]);
  const [progress, setProgress] = useState<string | null>(null);
  const [showing, setShowing] = useState(false);
  const [passed, setPassed] = useState(false);
  const [direct, setDirect] = useState(() => areaCropSetting() === 'direct');
  const [copied, setCopied] = useState(false);
  const picture = useRef<HTMLCanvasElement | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  // The picture that is captured: moving, so the screen keeps changing.
  useEffect(() => {
    const canvas = picture.current;
    const ctx = canvas?.getContext('2d', { alpha: false });
    if (!showing || !canvas || !ctx) return;
    let step = 0;
    let raf = 0;
    const draw = () => {
      const width = Math.round(window.innerWidth * window.devicePixelRatio);
      const height = Math.round(window.innerHeight * window.devicePixelRatio);
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
      drawPicture(ctx, width, height, step++, performance.now());
      raf = requestAnimationFrame(draw);
    };
    draw();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') abort.current?.abort();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey);
    };
  }, [showing]);

  const add = (more: string[]) => setLines((l) => [...l, ...more]);

  // One run: `work` gets a feed that ends with the run.
  const run = async (title: string, work: (feed: FrameFeed) => Promise<void>) => {
    const controller = new AbortController();
    abort.current = controller;
    setProgress('Starting');
    setCopied(false);
    setLines((l) =>
      l.length > 0
        ? l
        : [navigator.userAgent, `display ${Math.round(window.screen.width * window.devicePixelRatio)}x${Math.round(window.screen.height * window.devicePixelRatio)}, scale ${window.devicePixelRatio}`],
    );
    try {
      await work(new FrameFeed(controller.signal));
    } catch (e) {
      add([`${title}: did not finish: ${e instanceof Error ? e.message : String(e)}`]);
    } finally {
      controller.abort();
      setProgress(null);
      setShowing(false);
    }
  };

  const checkDrawn = () =>
    run('Drawn picture', async (feed) => {
      const canvas = new OffscreenCanvas(2560, 1440);
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) throw new Error('no 2D canvas');
      let step = 0;
      const timer = setInterval(() => {
        drawPicture(ctx, canvas.width, canvas.height, step);
        feed.push(new VideoFrame(canvas, { timestamp: Math.round((step++ * 1_000_000) / 30) }));
      }, 33);
      try {
        add(leakLines('Drawn picture', await checkLeaks(feed, setProgress)));
      } finally {
        clearInterval(timer);
      }
    });

  // Shares this screen, fills it with the picture, and stops after `work`.
  const captured = (title: string, work: (feed: FrameFeed, handle: CaptureHandle) => Promise<void>) => {
    const config = areaCaptureConfig(DEFAULT_CAPTURE_CONFIG);
    // Inside the click: Safari opens the picker only from there.
    const grant = acquireDisplayStream(config);
    grant.catch(() => {});
    void run(title, async (feed) => {
      let handle: CaptureHandle | null = null;
      try {
        handle = await startCapture(config, grant);
        handle.track.addEventListener('ended', () => abort.current?.abort());
        setShowing(true);
        await handle.startFrames((f) => feed.push(f));
        await work(feed, handle);
      } finally {
        if (handle) stopCapture(handle);
      }
    });
  };

  const checkScreen = () =>
    captured('Captured screen', async (feed, handle) => {
      setPassed(false);
      const report = await checkLeaks(feed, setProgress);
      add([...leakLines('Captured screen', report), `  captured by ${handle.capturePath}`]);
      if (report.verdict === 'safe') setPassed(true);
      else if (areaCropSetting() === 'direct') turn(false);
      add(timingLines(await timeWays(feed, report.inside, setProgress)));
    });

  const checkWideArea = () =>
    captured('Wide area', async (feed, handle) => add(wideLines(await checkWide(feed, handle.track, setProgress))));

  const turn = (on: boolean) => {
    setAreaCrop(on ? 'direct' : 'copy');
    setDirect(on);
  };

  const copyResults = async () => {
    await navigator.clipboard.writeText(lines.join('\n'));
    setCopied(true);
  };

  return (
    <div className={styles.index} style={{ maxWidth: 960 }}>
      <h1>Area crop check</h1>
      <p>
        When you share part of a screen, gawk cuts the area out by copying it. Handing the encoder the whole picture with
        a note of which part to use would save that copy, but an encoder that ignores the note would send everything. This
        page finds out what your browser and graphics card do. Nothing leaves this browser.
      </p>
      <div>
        <button type="button" disabled={progress !== null} onClick={() => void checkDrawn()}>
          1. Check with a drawn picture
        </button>
      </div>
      <p>
        For the second check, maximise this window first, then pick the screen it is on. The page fills with moving bars
        for up to a minute. Keep it in front. Esc stops it.
      </p>
      <div>
        <button type="button" disabled={progress !== null} onClick={checkScreen}>
          2. Check with this screen
        </button>
      </div>
      <p>
        The third check is for areas over 1920 pixels wide that are sent at 1080p. It compares today&apos;s way with two
        that need no copy. Same steps as the second check, on a screen wider than 1920 pixels.
      </p>
      <div>
        <button type="button" disabled={progress !== null} onClick={checkWideArea}>
          3. Check a wide area
        </button>
      </div>
      <p role="status">{progress ?? ''}</p>
      {lines.length > 0 && (
        <>
          <pre data-testid="area-crop-results" style={{ whiteSpace: 'pre-wrap', fontSize: 12, margin: 0 }}>
            {lines.join('\n')}
          </pre>
          <div>
            <button type="button" onClick={() => void copyResults()}>
              {copied ? 'Copied' : 'Copy results'}
            </button>
          </div>
        </>
      )}
      <label>
        <input
          type="checkbox"
          checked={direct}
          disabled={!direct && !passed}
          onChange={(e) => turn(e.currentTarget.checked)}
        />{' '}
        Cut without a copy when I share part of a screen in this browser
      </label>
      <p>
        A test switch, off by default. It can be turned on after check 2 passes. It has no effect when the quality setting
        makes the area smaller: that needs a copy anyway.
      </p>
      {showing && (
        <canvas
          ref={picture}
          aria-label="Test picture"
          style={{ position: 'fixed', inset: 0, width: '100vw', height: '100vh', zIndex: 1000 }}
        />
      )}
    </div>
  );
}
