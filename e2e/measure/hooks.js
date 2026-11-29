// R89 CM0 (docs/93 §9.1): the instrumentation cm0.mjs loads into every page
// (addInitScript) and every worker (prepended to the worker scripts by a
// route) of the production app, before the app's own code runs. It changes
// nothing the app does: it wraps browser APIs (WebTransport, VideoEncoder,
// VideoDecoder, getUserMedia/getDisplayMedia, drawImage) and writes down
// when they were called and what went through them.
//
// Times are wall-clock milliseconds (performance.timeOrigin +
// performance.now()), so pages in two browsers on one host share a clock.
//
// A page reads its own record from window.__cm0; a worker posts its record
// on the BroadcastChannel 'cm0' once a second, and the page keeps the last
// one per worker in window.__cm0.workers.
//
// With window.__cm0cfg = { g2g: true } (set by an init script before this
// one), the synthetic camera's frame number (make-camera.mjs) is read from
// every frame handed to an encoder and from every decoded frame drawn on a
// 2D canvas: rec.encNums and rec.g2g. Off by default, because the readback
// costs main-thread time the encode-cost passes must not include.
(() => {
  const G = globalThis;
  if (G.__cm0) return;
  const inWorker = typeof document === 'undefined';
  const cfg = G.__cm0cfg ?? {};
  const now = () => performance.timeOrigin + performance.now();
  const rec = {
    where: inWorker ? 'worker' : 'page',
    marks: [], // {t, name, ...}
    wt: [], // WebTransport sessions
    enc: [], // VideoEncoders
    dec: [], // VideoDecoders
    draws: {}, // canvas key -> {n, first, perSec}
    encNums: [], // {n, t}: a synthetic frame handed to encode() (g2g only)
    g2g: [], // {n, key, tDecoded, tDrawn} (g2g only)
    longTasks: { n: 0, ms: 0, perSec: {} },
    raf: { perSec: {} },
    workers: {},
  };
  G.__cm0 = rec;
  const mark = (name, extra = {}) => rec.marks.push({ t: now(), name, ...extra });
  rec.mark = mark;
  const secOf = (t) => Math.floor(t / 1000);

  // ---- WebTransport ------------------------------------------------------
  const kindOf = (url) => {
    try {
      const u = new URL(url);
      const cam = u.searchParams.has('camera');
      const head = u.pathname.split('/')[1] ?? '';
      if (head === 'publish') return cam ? 'camera-publish' : 'publish';
      if (head === 'subscribe') return cam ? 'camera-subscribe' : 'subscribe';
      return head;
    } catch {
      return 'unknown';
    }
  };
  const WT = G.WebTransport;
  if (WT) {
    G.WebTransport = class extends WT {
      constructor(url, opts) {
        super(url, opts);
        // The path's kind only: a camera's URL carries its ticket.
        const e = { kind: kindOf(url), tNew: now(), tReady: null, tClosed: null, closeCode: null, failed: null };
        rec.wt.push(e);
        this.ready.then(
          () => (e.tReady = now()),
          (err) => (e.failed = String(err?.message ?? err)),
        );
        this.closed.then(
          (info) => {
            e.tClosed = now();
            e.closeCode = info?.closeCode ?? null;
          },
          () => (e.tClosed = now()),
        );
      }
    };
  }

  // ---- Capture -----------------------------------------------------------
  const md = G.navigator?.mediaDevices;
  if (md) {
    for (const fn of ['getUserMedia', 'getDisplayMedia']) {
      const orig = md[fn]?.bind(md);
      if (!orig) continue;
      md[fn] = async (...args) => {
        mark(`${fn}:call`, { constraints: JSON.parse(JSON.stringify(args[0] ?? {})) });
        try {
          const stream = await orig(...args);
          const s = stream.getVideoTracks()[0]?.getSettings?.() ?? {};
          mark(`${fn}:resolved`, { width: s.width, height: s.height, frameRate: s.frameRate });
          return stream;
        } catch (e) {
          mark(`${fn}:rejected`, { error: String(e?.name ?? e) });
          throw e;
        }
      };
    }
  }

  // ---- The synthetic frame number ----------------------------------------
  let scratch = null;
  const readFrameNumber = (frame) => {
    try {
      const w = frame.displayWidth;
      const h = frame.displayHeight;
      scratch ??= new OffscreenCanvas(8, 1).getContext('2d', { willReadFrequently: true });
      const cell = w / 16;
      // Each square sampled at its middle half, scaled to one pixel.
      scratch.drawImage(frame, w / 4, h / 2 - cell / 4, w / 2, cell / 2, 0, 0, 8, 1);
      const px = scratch.getImageData(0, 0, 8, 1).data;
      let n = 0;
      for (let i = 0; i < 8; i++) {
        const v = px[i * 4];
        if (v > 80 && v < 175) return null; // not a clean square
        n = (n << 1) | (v >= 128 ? 1 : 0);
      }
      return n;
    } catch {
      return null;
    }
  };

  // ---- VideoEncoder ------------------------------------------------------
  const VE = G.VideoEncoder;
  if (VE) {
    G.VideoEncoder = class extends VE {
      constructor(init) {
        const e = {
          tNew: now(),
          configs: [],
          frames: 0, // encode() calls
          frameSizes: {}, // "WxH" -> count, of the frames handed to encode()
          chunks: 0,
          bytes: 0,
          keyframes: 0,
          tFirstChunk: null,
          queueMax: 0,
          queueSum: 0,
          // Per wall second: encode() calls, outputs, bytes, the encode queue
          // depth found at each call, and the encode() → output latency.
          perSec: {},
          closed: false,
        };
        rec.enc.push(e);
        const pending = new Map(); // frame timestamp -> encode() time
        const sec = (t) => (e.perSec[secOf(t)] ??= { frames: 0, chunks: 0, bytes: 0, keyframes: 0, queueMax: 0, queueSum: 0, latSum: 0, latMax: 0, latN: 0 });
        super({
          ...init,
          output: (chunk, meta) => {
            const t = now();
            e.chunks++;
            e.bytes += chunk.byteLength;
            if (chunk.type === 'key') e.keyframes++;
            e.tFirstChunk ??= t;
            const s = sec(t);
            s.chunks++;
            s.bytes += chunk.byteLength;
            if (chunk.type === 'key') s.keyframes++;
            const t0 = pending.get(chunk.timestamp);
            if (t0 !== undefined) {
              pending.delete(chunk.timestamp);
              const lat = t - t0;
              s.latSum += lat;
              s.latN++;
              if (lat > s.latMax) s.latMax = lat;
            }
            init.output(chunk, meta);
          },
        });
        this.__cm0 = e;
        this.__cm0sec = sec;
        this.__cm0pending = pending;
      }
      configure(config) {
        const { codec, width, height, bitrate, framerate, hardwareAcceleration, latencyMode, bitrateMode, scalabilityMode } = config;
        this.__cm0.configs.push({ t: now(), codec, width, height, bitrate, framerate, hardwareAcceleration, latencyMode, bitrateMode, scalabilityMode });
        return super.configure(config);
      }
      encode(frame, opts) {
        const e = this.__cm0;
        const t = now();
        const q = this.encodeQueueSize;
        e.frames++;
        e.queueSum += q;
        if (q > e.queueMax) e.queueMax = q;
        const size = `${frame.codedWidth}x${frame.codedHeight}`;
        e.frameSizes[size] = (e.frameSizes[size] ?? 0) + 1;
        const s = this.__cm0sec(t);
        s.frames++;
        s.queueSum += q;
        if (q > s.queueMax) s.queueMax = q;
        if (this.__cm0pending.size > 300) this.__cm0pending.clear();
        this.__cm0pending.set(frame.timestamp, t);
        if (cfg.g2g) {
          const n = readFrameNumber(frame);
          if (n !== null) rec.encNums.push({ n, t });
        }
        return super.encode(frame, opts);
      }
      close() {
        this.__cm0.closed = true;
        return super.close();
      }
    };
  }

  // ---- VideoDecoder ------------------------------------------------------
  const decodedAt = new Map(); // frame timestamp -> output time (latest decoder wins)
  const VD = G.VideoDecoder;
  if (VD) {
    G.VideoDecoder = class extends VD {
      constructor(init) {
        const d = {
          tNew: now(),
          configs: [],
          chunks: 0, // decode() calls
          frames: 0, // outputs
          sizes: {},
          tFirstFrame: null,
          queueMax: 0,
          perSec: {}, // wall second -> {chunks, frames}
          closed: false,
        };
        rec.dec.push(d);
        const sec = (t) => (d.perSec[secOf(t)] ??= { chunks: 0, frames: 0 });
        super({
          ...init,
          output: (frame) => {
            const t = now();
            d.frames++;
            d.tFirstFrame ??= t;
            sec(t).frames++;
            const size = `${frame.displayWidth}x${frame.displayHeight}`;
            d.sizes[size] = (d.sizes[size] ?? 0) + 1;
            if (cfg.g2g) {
              if (decodedAt.size > 2000) decodedAt.clear();
              decodedAt.set(frame.timestamp, t);
            }
            init.output(frame);
          },
        });
        this.__cm0 = d;
        this.__cm0sec = sec;
      }
      configure(config) {
        this.__cm0.configs.push({ t: now(), codec: config.codec, hardwareAcceleration: config.hardwareAcceleration, optimizeForLatency: config.optimizeForLatency });
        return super.configure(config);
      }
      decode(chunk) {
        const d = this.__cm0;
        d.chunks++;
        this.__cm0sec(now()).chunks++;
        if (this.decodeQueueSize > d.queueMax) d.queueMax = this.decodeQueueSize;
        return super.decode(chunk);
      }
      close() {
        this.__cm0.closed = true;
        return super.close();
      }
    };
  }

  // ---- Drawing -----------------------------------------------------------
  // Every VideoFrame the app draws on a 2D canvas, keyed by the person whose
  // face it is (the nearest [data-person]) or the canvas's test ID.
  for (const C of [G.CanvasRenderingContext2D, G.OffscreenCanvasRenderingContext2D]) {
    if (!C) continue;
    const orig = C.prototype.drawImage;
    C.prototype.drawImage = function (src, ...rest) {
      const isFrame = typeof VideoFrame !== 'undefined' && src instanceof VideoFrame && this !== scratch;
      const r = orig.call(this, src, ...rest);
      if (isFrame) {
        const t = now();
        // Read after the draw, so tDrawn does not include the readback.
        const n = cfg.g2g ? readFrameNumber(src) : null;
        const el = this.canvas;
        const key =
          (el?.closest?.('[data-person]')?.getAttribute('data-person') ?? el?.getAttribute?.('data-testid') ?? 'canvas') + (inWorker ? ':worker' : '');
        const d = (rec.draws[key] ??= { n: 0, first: null, perSec: {} });
        d.n++;
        d.first ??= t;
        d.perSec[secOf(t)] = (d.perSec[secOf(t)] ?? 0) + 1;
        if (n !== null) rec.g2g.push({ n, key, tDecoded: decodedAt.get(src.timestamp) ?? null, tDrawn: t });
      }
      return r;
    };
  }

  // ---- The page's main thread --------------------------------------------
  if (!inWorker) {
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          rec.longTasks.n++;
          rec.longTasks.ms += e.duration;
          const k = secOf(performance.timeOrigin + e.startTime);
          rec.longTasks.perSec[k] = (rec.longTasks.perSec[k] ?? 0) + e.duration;
        }
      }).observe({ type: 'longtask', buffered: true });
    } catch {}
    const tick = () => {
      const k = secOf(now());
      rec.raf.perSec[k] = (rec.raf.perSec[k] ?? 0) + 1;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    document.addEventListener(
      'click',
      (ev) => {
        const b = ev.target?.closest?.('button');
        if (b) mark('click', { label: b.getAttribute('aria-label') ?? b.textContent?.trim().slice(0, 40) ?? '' });
      },
      true,
    );
    const bc = new BroadcastChannel('cm0');
    bc.onmessage = (m) => (rec.workers[m.data.id] = m.data.rec);
  } else {
    const id = `${G.name || 'worker'}-${Math.random().toString(36).slice(2, 8)}`;
    const bc = new BroadcastChannel('cm0');
    setInterval(() => {
      const { marks, wt, enc, dec, draws } = rec;
      bc.postMessage({ id, rec: JSON.parse(JSON.stringify({ where: 'worker', marks, wt, enc, dec, draws })) });
    }, 1000);
  }
})();
