// The room voice playout AudioWorklet (R90, docs/94 D1, D4–D12). Every
// speaker's Opus packets go to it as they arrive and it does what a native
// Mumble client does with them: holds them in a per-speaker packet buffer
// ordered by seq, decodes each one with libopus only when its turn to play
// comes, conceals what is missing at that moment with Opus's own loss
// concealment, and keeps each speaker's delay at what that speaker's packet
// lateness needs, growing it when packets run late and removing whole pitch
// periods when it is more than needed. One node mixes every speaker.
//
// WebCodecs cannot do this: an AudioDecoder decodes on arrival and has no
// concealment call, so a jitter buffer behind it can only cut to silence
// (docs/80 §12.6). That path (voicePlayback.ts) stays as the fallback.
//
// The processor is a source string for the same reason as audioSink.ts's
// PROCESSOR_SOURCE: addModule takes a URL. Its tests run the string in a
// fake worklet scope, with the real opus.wasm.

export const PLAYOUT_PROCESSOR_NAME = 'gawk-voice-playout';

// Tuning (docs/94 D6–D10), in ms. Exported for the tests and the doc's
// tables; the worklet gets them baked into its source.
export const PLAYOUT = {
  // The delay a speaker gets: SAFETY_MS over their lateness, inside [MIN,
  // MAX], and SEED until LEARN_PACKETS arrived. Their lateness is the
  // LATE_QUANTILE of their packets', or the peak their late runs keep
  // coming back to (the PEAK_RANK-th highest of the last PEAK_MEMORY
  // packets), whichever is more. One run on its own is not chased: Opus
  // conceals it for less than the delay would cost every listener.
  MIN_DELAY_MS: 30,
  MAX_DELAY_MS: 400,
  SEED_DELAY_MS: 60,
  SAFETY_MS: 20,
  LATE_QUANTILE: 0.98,
  LEARN_PACKETS: 50,
  // Lateness histogram: bin width, range, and what each new packet leaves
  // of the old ones (0.999 is a 10 s memory at 100 packets a second).
  LATE_BIN_MS: 5,
  LATE_RANGE_MS: 600,
  LATE_FORGET: 0.999,
  // A late run is a stretch of packets later than PEAK_FLOOR_MS (and than
  // the quantile); its peak is its latest packet.
  PEAK_FLOOR_MS: 20,
  PEAK_RANK: 2,
  PEAK_MEMORY: 3000,
  // The fastest path is the least (arrival - timeline) of the last one to
  // two windows of this length.
  BASE_WINDOW_MS: 5000,
  // Concealment while nothing is buffered: this much before going quiet.
  MAX_EXPAND_MS: 120,
  // A transmission that stops arriving without a terminator is held at its
  // place this long, so packets that were only stuck still all play.
  STALL_HOLD_MS: 1000,
  // More buffered than the target plus this is delay to remove.
  ACCEL_SLACK_MS: 20,
  // A pause no packet says anything about starts a new transmission.
  SPURT_GAP_MS: 200,
  // A new transmission whose seq carried on within this much of the time
  // that passed keeps the speaker's timeline: the pause is the sender's.
  CONTINUOUS_TOLERANCE_MS: 250,
  // A pause between transmissions is never played shorter than this (or
  // than it was).
  MIN_PAUSE_MS: 30,
  // Buffered further ahead than this is dropped from the old end.
  MAX_BUFFER_MS: 2000,
  REPORT_MS: 500,
} as const;

// One speaker's counters, cumulative since the speaker was created. Times
// are ms of audio.
export interface PlayoutSpeakerStats {
  key: number;
  // Buffered now (decoded and not yet played, plus packets in sequence
  // behind it), and the delay the speaker's lateness asks for.
  bufferedMs: number;
  targetMs: number;
  // The lateness the target comes from: the quantile, and the peak the
  // late runs keep reaching.
  lateMs: number;
  peakMs: number;
  decodedMs: number;
  // Concealed in place of a packet that never came (the timeline moved on):
  // from the next packet's in-band FEC when it carries any, else by PLC.
  lostMs: number;
  // Concealed while waiting for a late packet (the delay grew by this).
  expandMs: number;
  // Silence inside a transmission after the concealment budget ran out.
  stallMs: number;
  // Removed to bring the delay back down.
  accelMs: number;
  // Packets that arrived after their place had been concealed and passed.
  latePackets: number;
  overflowPackets: number;
  transmissions: number;
}

// Worklet → main thread.
export type PlayoutWorkletEvent =
  | { t: 'ready' }
  | { t: 'error'; reason: string }
  | { t: 'stats'; speakers: PlayoutSpeakerStats[] };

// Main thread → worklet.
export type PlayoutWorkletCommand =
  // One VoiceFrame: the speaker, its seq (10 ms units), the end flag and
  // the Opus payload (empty for a bare terminator), its buffer transferred.
  | { t: 'p'; k: number; q: number; e: boolean; d: Uint8Array }
  | { t: 'vol'; k: number; v: number }
  | { t: 'drop'; k: number }
  // Asks for a stats event now, ahead of the REPORT_MS clock.
  | { t: 'report' }
  | { t: 'close' };

// The compiled opus.wasm travels in processorOptions, as rnnoise.wasm does
// (docs/81 D5): Chromium ≤ 154 does not deliver a Module through the port.
export interface PlayoutProcessorOptions {
  module: WebAssembly.Module;
}

const P = PLAYOUT;

export const PLAYOUT_PROCESSOR_SOURCE = `
const RATE = 48000;
const MS = 48;
const UNIT = 480;
const MIN_DELAY = ${P.MIN_DELAY_MS} * MS;
const MAX_DELAY = ${P.MAX_DELAY_MS} * MS;
const SEED_DELAY = ${P.SEED_DELAY_MS} * MS;
const SAFETY = ${P.SAFETY_MS} * MS;
const LATE_QUANTILE = ${P.LATE_QUANTILE};
const LEARN_PACKETS = ${P.LEARN_PACKETS};
const LATE_BIN = ${P.LATE_BIN_MS} * MS;
const LATE_BINS = ${Math.round(P.LATE_RANGE_MS / P.LATE_BIN_MS)};
const LATE_FORGET = ${P.LATE_FORGET};
const PEAK_FLOOR = ${P.PEAK_FLOOR_MS} * MS;
const PEAK_RANK = ${P.PEAK_RANK};
const PEAK_MEMORY = ${P.PEAK_MEMORY};
const MAX_PEAKS = 64;
const BASE_WINDOW = ${P.BASE_WINDOW_MS} * MS;
const MAX_EXPAND = ${P.MAX_EXPAND_MS} * MS;
const STALL_HOLD = ${P.STALL_HOLD_MS} * MS;
const ACCEL_SLACK = ${P.ACCEL_SLACK_MS} * MS;
const SPURT_GAP = ${P.SPURT_GAP_MS} * MS;
const CONTINUOUS_TOLERANCE = ${P.CONTINUOUS_TOLERANCE_MS} * MS;
const MIN_PAUSE = ${P.MIN_PAUSE_MS} * MS;
const MAX_BUFFER = ${P.MAX_BUFFER_MS} * MS;
const REPORT = ${P.REPORT_MS} * MS;
// Opus's longest packet is 120 ms; Mumble sends 10-60 ms.
const MAX_FRAME = 5760;
const MAX_PACKET = 1500;
const FIFO_CAP = 4 * MAX_FRAME;
const MAX_REMEMBERED = 64;
const PAUSE = 0;
const RUN = 1;
const STALL = 2;

// The samples an Opus packet decodes to at 48 kHz, from its TOC byte
// (RFC 6716 §3.1), or 0 for one that is not a packet.
function packetSamples(d) {
  if (d.length === 0) return 0;
  const toc = d[0];
  const cfg = toc >> 3;
  let size;
  if (cfg < 12) size = [480, 960, 1920, 2880][cfg & 3];
  else if (cfg < 16) size = [480, 960][cfg & 1];
  else size = [120, 240, 480, 960][cfg & 3];
  const c = toc & 3;
  let count = c === 0 ? 1 : c === 3 ? (d.length > 1 ? d[1] & 63 : 0) : 2;
  const n = size * count;
  return n > 0 && n <= MAX_FRAME ? n : 0;
}

// How late a speaker's packets run. Each packet's offset is its arrival
// minus its place on the speaker's timeline; the least offset lately is the
// fastest path, and a packet's lateness is its offset above that. A
// forgetting histogram of lateness gives a quantile, and the peaks of the
// late runs give what the bursts keep reaching; the delay is set from the
// larger. Kept per speaker past their release: the bursts come back with
// their next sentence.
class Lateness {
  constructor() {
    this.bins = new Float32Array(LATE_BINS);
    this.total = 0;
    this.count = 0;
    this.cur = Infinity;
    this.prev = Infinity;
    this.windowAt = 0;
    // The late run in progress (its peak so far, 0 when none), and the
    // peaks of the finished ones with the packet count they ended at.
    this.run = 0;
    this.peaks = [];
  }

  base() {
    return Math.min(this.cur, this.prev);
  }

  add(offset, clk) {
    if (clk - this.windowAt > BASE_WINDOW) {
      this.prev = this.cur;
      this.cur = Infinity;
      this.windowAt = clk;
    }
    if (offset < this.cur) this.cur = offset;
    const late = offset - this.base();
    const b = this.bins;
    for (let i = 0; i < LATE_BINS; i++) b[i] *= LATE_FORGET;
    b[Math.min(LATE_BINS - 1, Math.floor(late / LATE_BIN))] += 1;
    this.total = this.total * LATE_FORGET + 1;
    this.count++;
    if (late > Math.max(PEAK_FLOOR, this.quantile())) {
      if (late > this.run) this.run = late;
    } else if (this.run > 0) {
      const p = this.peaks;
      while (p.length > 0 && (p.length >= MAX_PEAKS || this.count - p[0].n > PEAK_MEMORY)) p.shift();
      p.push({ n: this.count, v: this.run });
      this.run = 0;
    }
  }

  // The PEAK_RANK-th highest peak among the remembered late runs and the
  // one in progress; 0 when there are fewer.
  peak() {
    const top = [];
    const offer = (v) => {
      let i = top.length;
      while (i > 0 && top[i - 1] < v) i--;
      if (i < PEAK_RANK) {
        top.splice(i, 0, v);
        top.length = Math.min(top.length, PEAK_RANK);
      }
    };
    for (const p of this.peaks) if (this.count - p.n <= PEAK_MEMORY) offer(p.v);
    if (this.run > 0) offer(this.run);
    return top.length >= PEAK_RANK ? top[PEAK_RANK - 1] : 0;
  }

  // A timeline that restarted somewhere else: the offsets before it mean
  // nothing now, the lateness they measured still does.
  rebase() {
    this.cur = Infinity;
    this.prev = Infinity;
  }

  // The upper edge of the bin the quantile falls in.
  quantile() {
    if (this.total <= 0) return 0;
    const want = this.total * LATE_QUANTILE;
    let acc = 0;
    for (let i = 0; i < LATE_BINS; i++) {
      acc += this.bins[i];
      if (acc >= want) return (i + 1) * LATE_BIN;
    }
    return LATE_BINS * LATE_BIN;
  }

  target() {
    const t = Math.min(MAX_DELAY, Math.max(MIN_DELAY, Math.max(this.quantile(), this.peak()) + SAFETY));
    return this.count < LEARN_PACKETS ? Math.max(SEED_DELAY, t) : t;
  }
}

class Speaker {
  constructor(key, lateness, vol) {
    this.key = key;
    this.late = lateness;
    this.vol = vol;
    this.dec = 0;
    // pos -> { d, first, dur }: packets by their place on the timeline.
    this.pk = new Map();
    this.minPos = -1;
    // Places where a transmission ends (an end flag or a terminator).
    this.ends = new Set();
    this.mapped = false;
    this.seq0 = 0;
    this.pos0 = 0;
    this.nextSeq = 0;
    this.tail = 0;
    this.lastArr = 0;
    this.lastMediaArr = 0;
    this.lastOffset = 0;
    this.sawEnd = false;
    this.started = false;
    this.decPos = 0;
    this.mode = PAUSE;
    this.pauseAt = 0;
    this.pauseFrom = 0;
    this.endedClean = true;
    this.stallAt = 0;
    this.expand = 0;
    this.fadeIn = false;
    this.lastDur = UNIT;
    this.fifo = new Float32Array(FIFO_CAP);
    this.fr = 0;
    this.fw = 0;
    this.sinceAccel = 0;
    this.st = {
      decoded: 0, lost: 0, expand: 0, stall: 0, accel: 0, late: 0, overflow: 0, tx: 0,
    };
  }

  earliest() {
    if (this.minPos < 0 && this.pk.size > 0) {
      let m = Infinity;
      for (const p of this.pk.keys()) if (p < m) m = p;
      this.minPos = m;
    }
    return this.pk.size > 0 ? this.minPos : -1;
  }

  take(pos) {
    const p = this.pk.get(pos);
    if (p) {
      this.pk.delete(pos);
      if (pos === this.minPos) this.minPos = -1;
    }
    return p;
  }

  // Decoded and waiting, plus the packets in sequence behind it.
  buffered() {
    let n = this.fw - this.fr;
    let pos = this.decPos;
    for (;;) {
      const p = this.pk.get(pos);
      if (!p) break;
      n += p.dur;
      pos += p.dur;
    }
    return n;
  }
}

class GawkVoicePlayout extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.speakers = new Map();
    this.lateness = new Map();
    this.volumes = new Map();
    this.clk = 0;
    this.ratio = RATE / sampleRate;
    this.ph = 0;
    this.h0 = 0;
    this.h1 = 0;
    this.mix = new Float32Array(1024);
    this.lastReport = 0;
    this.closed = false;
    this.x = null;
    this.port.onmessage = (e) => this.command(e.data);
    this.port.onmessageerror = () => this.fail('a message could not reach the audio worklet');
    try {
      const mod = options && options.processorOptions && options.processorOptions.module;
      const x = new WebAssembly.Instance(mod, {}).exports;
      x._initialize();
      this.inP = x.malloc(MAX_PACKET);
      this.outP = x.malloc(MAX_FRAME * 4);
      if (!this.inP || !this.outP) throw new Error('out of memory');
      // One view each for good: opus/build.sh links with
      // ALLOW_MEMORY_GROWTH=0, so malloc never detaches the buffer.
      this.u8 = new Uint8Array(x.memory.buffer);
      this.f32 = new Float32Array(x.memory.buffer);
      this.outO = this.outP >> 2;
      this.x = x;
      this.port.postMessage({ t: 'ready' });
    } catch (err) {
      this.fail(String((err && err.message) || err));
    }
  }

  fail(reason) {
    if (this.closed) return;
    this.closed = true;
    this.port.postMessage({ t: 'error', reason });
  }

  command(m) {
    if (!m || this.closed) return;
    try {
      if (m.t === 'p') this.packet(m.k, m.q, !!m.e, m.d);
      else if (m.t === 'vol') {
        this.volumes.set(m.k, m.v);
        const sp = this.speakers.get(m.k);
        if (sp) sp.vol = m.v;
      } else if (m.t === 'drop') this.drop(m.k);
      else if (m.t === 'report') this.report(true);
      else if (m.t === 'close') {
        for (const k of [...this.speakers.keys()]) this.drop(k);
        this.closed = true;
      }
    } catch (err) {
      this.fail(String((err && err.message) || err));
    }
  }

  drop(key) {
    const sp = this.speakers.get(key);
    if (!sp) return;
    // Its last counters, before it goes.
    this.report(true);
    this.speakers.delete(key);
    // The volume comes again with the speaker's next first frame.
    this.volumes.delete(key);
    if (sp.dec) this.x.gawk_dec_destroy(sp.dec);
  }

  latenessFor(key) {
    let l = this.lateness.get(key);
    if (l) this.lateness.delete(key);
    else {
      l = new Lateness();
      if (this.lateness.size >= MAX_REMEMBERED) this.lateness.delete(this.lateness.keys().next().value);
    }
    // Most recently heard last, so the first key is the one to forget.
    this.lateness.set(key, l);
    return l;
  }

  packet(key, seq, end, d) {
    const a = this.clk;
    let sp = this.speakers.get(key);
    if (!sp) {
      if (d.length === 0) return;
      const dec = this.x.gawk_dec_create();
      if (!dec) throw new Error('gawk_dec_create returned null');
      const lateness = this.latenessFor(key);
      // A new timeline: only the lateness carries over.
      lateness.rebase();
      sp = new Speaker(key, lateness, this.volumes.has(key) ? this.volumes.get(key) : 1);
      sp.dec = dec;
      this.speakers.set(key, sp);
    }
    if (d.length === 0) {
      // A bare terminator: the transmission ends after what has arrived.
      if (end && sp.mapped) {
        sp.ends.add(sp.tail);
        sp.sawEnd = true;
      }
      sp.lastArr = a;
      return;
    }
    const dur = packetSamples(d);
    if (dur === 0 || d.length > MAX_PACKET) return;

    // A new transmission: after an end, or after a silence the seq did not
    // simply carry on from. Packets that were only stuck (the seq is the
    // next one, however late) belong to the transmission they left.
    let fresh = !sp.mapped || sp.sawEnd || (a - sp.lastArr > SPURT_GAP && seq !== sp.nextSeq);
    let pos = sp.pos0 + (seq - sp.seq0) * UNIT;
    if (!fresh && (pos < sp.tail - MAX_BUFFER || pos > sp.tail + MAX_BUFFER)) fresh = true;
    if (fresh) {
      // The sender's own pause, when its seq counted through it (a gawk web
      // speaker's does): the timeline carries on. A seq that restarted (a
      // Mumble client's, at every transmission) says nothing, so the new
      // transmission is placed as late as the last packet was.
      const expected = sp.lastMediaArr + sp.lastDur + (seq - sp.nextSeq) * UNIT;
      const continuous =
        sp.mapped && seq >= sp.nextSeq && Math.abs(a - expected) < CONTINUOUS_TOLERANCE && pos >= sp.tail;
      if (!continuous) {
        pos = sp.mapped ? Math.max(sp.tail, a - sp.lastOffset) : 0;
        sp.seq0 = seq;
        sp.pos0 = pos;
        sp.mapped = true;
      }
      sp.sawEnd = false;
      sp.st.tx++;
    }
    sp.lastArr = a;
    sp.lastMediaArr = a;
    sp.lastOffset = a - pos;
    sp.late.add(a - pos, a);
    if (sp.started && pos < sp.decPos) {
      // Its place was concealed and passed.
      sp.st.late++;
    } else if (!sp.pk.has(pos)) {
      sp.pk.set(pos, { d, first: fresh, dur });
      if (sp.minPos >= 0 && pos < sp.minPos) sp.minPos = pos;
    }
    if (pos + dur > sp.tail) {
      sp.tail = pos + dur;
      sp.nextSeq = seq + Math.round(dur / UNIT);
      sp.lastDur = dur;
    }
    if (end) {
      sp.ends.add(pos + dur);
      sp.sawEnd = true;
    }
    // Further ahead than anything will ever wait for: drop from the old end.
    while (sp.pk.size > 0 && sp.tail - sp.earliest() > MAX_BUFFER) {
      sp.take(sp.earliest());
      sp.st.overflow++;
    }
  }

  // Opus PLC for n samples (data 0), or packet p decoded; fec recovers the
  // frame before p from p. Returns the samples now at outO.
  decode(sp, p, n, fec) {
    let got;
    if (p) {
      this.u8.set(p.d, this.inP);
      got = this.x.gawk_dec_decode(sp.dec, this.inP, p.d.length, this.outP, fec ? n : MAX_FRAME, fec ? 1 : 0);
    } else {
      got = this.x.gawk_dec_decode(sp.dec, 0, 0, this.outP, n, 0);
    }
    if (got > 0) return got;
    // A packet libopus refuses is a lost one.
    got = this.x.gawk_dec_decode(sp.dec, 0, 0, this.outP, n, 0);
    if (got > 0) return got;
    this.f32.fill(0, this.outO, this.outO + n);
    return n;
  }

  // Appends n samples at outO to the speaker's FIFO, scaled from g0 to g1.
  push(sp, n, g0, g1) {
    if (sp.fr === sp.fw) sp.fr = sp.fw = 0;
    if (sp.fw + n > FIFO_CAP) {
      sp.fifo.copyWithin(0, sp.fr, sp.fw);
      sp.fw -= sp.fr;
      sp.fr = 0;
    }
    const src = this.f32;
    const o = this.outO;
    const dst = sp.fifo;
    const w = sp.fw;
    if (g0 === 1 && g1 === 1) {
      dst.set(src.subarray(o, o + n), w);
    } else {
      const step = (g1 - g0) / n;
      for (let i = 0; i < n; i++) dst[w + i] = src[o + i] * (g0 + step * i);
    }
    sp.fw += n;
  }

  // Mumble's fade (AudioOutputSpeech fFadeIn / fFadeOut): sin(i·π/2N) over
  // the n samples just pushed.
  fade(sp, n, out) {
    const mul = Math.PI / (2 * n);
    const base = sp.fw - n;
    for (let i = 0; i < n; i++) sp.fifo[base + i] *= Math.sin((out ? n - 1 - i : i) * mul);
  }

  // Puts the next stretch of audio in the speaker's FIFO. False when there
  // is nothing to play now.
  fill(sp) {
    if (!sp.started) {
      const first = sp.earliest();
      if (first < 0) return false;
      sp.started = true;
      sp.decPos = first;
      sp.mode = PAUSE;
      sp.pauseAt = this.clk - MIN_PAUSE;
      sp.pauseFrom = first;
    }
    for (;;) {
      // A packet's place comes from its seq and its length from its TOC, and
      // a sender need not make them agree: one that landed inside the span
      // of a packet just decoded is behind the decode point now. It is late
      // like any other, and nothing below may see it, or the timeline would
      // run backwards.
      for (let e = sp.earliest(); e >= 0 && e < sp.decPos; e = sp.earliest()) {
        sp.take(e);
        sp.st.late++;
      }
      if (sp.mode === PAUSE) {
        const q = sp.earliest();
        if (q < 0) return false;
        // Where this packet belongs: the fastest path plus the delay. Never
        // further off than the delay itself (a base that went stale).
        const target = sp.late.target();
        let due = q + sp.late.base() + target;
        if (due > this.clk + target) due = this.clk + target;
        // The pause is the sender's, less whatever delay there was too
        // much of, but never played shorter than MIN_PAUSE.
        if (sp.endedClean) {
          const floor = sp.pauseAt + Math.min(MIN_PAUSE, Math.max(0, q - sp.pauseFrom));
          if (due < floor) due = floor;
        }
        if (this.clk < due) return false;
        for (const e of sp.ends) if (e <= q) sp.ends.delete(e);
        sp.decPos = q;
        sp.mode = RUN;
        sp.expand = 0;
      }
      const p = sp.take(sp.decPos);
      if (p) {
        if (p.first) this.x.gawk_dec_reset(sp.dec);
        const n = this.decode(sp, p, p.dur, false);
        this.push(sp, n, 1, 1);
        if (p.first || sp.fadeIn) this.fade(sp, n, false);
        sp.fadeIn = false;
        sp.decPos += p.dur;
        sp.lastDur = p.dur;
        sp.mode = RUN;
        sp.expand = 0;
        sp.st.decoded += n;
        if (sp.ends.has(sp.decPos)) this.fade(sp, n, true);
        else this.accelerate(sp);
        return true;
      }
      if (sp.ends.has(sp.decPos)) {
        sp.ends.delete(sp.decPos);
        this.pause(sp, true);
        continue;
      }
      const later = sp.earliest();
      if (later >= 0) {
        const lp = sp.pk.get(later);
        if (lp.first) {
          // The rest of this transmission never came, and its terminator
          // neither: the next one is waiting.
          this.pause(sp, true);
          continue;
        }
        // Lost: the timeline moves on over a concealed frame. With the very
        // next packet in hand libopus decodes its in-band FEC, or conceals
        // when it carries none (no gawk or Mumble sender enables it today).
        const gap = later - sp.decPos;
        const fec = gap === lp.dur;
        const n = fec ? lp.dur : Math.min(gap, sp.lastDur);
        const got = this.decode(sp, fec ? lp : null, n, fec);
        this.push(sp, got, 1, 1);
        if (sp.fadeIn) this.fade(sp, got, false);
        sp.fadeIn = false;
        sp.decPos += n;
        sp.mode = RUN;
        sp.expand = 0;
        sp.st.lost += n;
        return true;
      }
      // Nothing buffered: the next packet is late. Conceal without moving
      // on, fading, so it still plays when it comes; then go quiet.
      if (sp.expand < MAX_EXPAND) {
        const n = sp.lastDur;
        const got = this.decode(sp, null, n, false);
        const g0 = Math.max(0, 1 - sp.expand / MAX_EXPAND);
        const g1 = Math.max(0, 1 - (sp.expand + n) / MAX_EXPAND);
        this.push(sp, got, g0, g1);
        sp.expand += n;
        sp.st.expand += n;
        sp.mode = RUN;
        return true;
      }
      if (sp.mode !== STALL) {
        sp.mode = STALL;
        sp.stallAt = this.clk;
        sp.fadeIn = true;
      }
      if (this.clk - sp.stallAt > STALL_HOLD) {
        this.pause(sp, false);
        continue;
      }
      return false;
    }
  }

  pause(sp, clean) {
    sp.mode = PAUSE;
    sp.pauseAt = this.clk + (sp.fw - sp.fr);
    sp.pauseFrom = sp.decPos;
    sp.endedClean = clean;
  }

  // More buffered than the speaker's lateness needs: take one pitch period
  // out of what was just decoded, cross-faded, so the delay comes down
  // without a skip or a change of pitch.
  accelerate(sp) {
    sp.sinceAccel += sp.lastDur;
    const excess = sp.buffered() - sp.late.target() - ACCEL_SLACK;
    if (excess <= 0) return;
    // Further over, more often: every frame past 100 ms, else every 60 ms.
    if (sp.sinceAccel < (excess > 100 * MS ? 0 : 60 * MS)) return;
    // Two frames of 10 ms to search in.
    while (sp.fw - sp.fr < 2 * UNIT) {
      const next = sp.pk.get(sp.decPos);
      if (!next || next.first) break;
      const p = sp.take(sp.decPos);
      const n = this.decode(sp, p, p.dur, false);
      this.push(sp, n, 1, 1);
      sp.decPos += p.dur;
      sp.lastDur = p.dur;
      sp.st.decoded += n;
      if (sp.ends.has(sp.decPos)) {
        this.fade(sp, n, true);
        return;
      }
    }
    const len = sp.fw - sp.fr;
    const W = 240;
    const maxLag = Math.min(600, len - W);
    if (maxLag < 120) return;
    const x = sp.fifo;
    const s = sp.fr;
    let energy = 0;
    for (let i = 0; i < len; i += 4) energy += x[s + i] * x[s + i];
    let lag = 0;
    if (energy / (len / 4) < 1e-7) {
      // Near silence: any stretch will do.
      lag = Math.min(maxLag, UNIT);
    } else {
      // The lag at which the start best matches itself, on every fourth
      // sample: one pitch period, or a few. Only where the match is good
      // (voiced speech); far over the target, a rougher one will do.
      let best = excess > 100 * MS ? 0.5 : 0.7;
      for (let l = 120; l <= maxLag; l += 4) {
        let ab = 0;
        let aa = 0;
        let bb = 0;
        for (let i = 0; i < W; i += 4) {
          const u = x[s + i];
          const v = x[s + l + i];
          ab += u * v;
          aa += u * u;
          bb += v * v;
        }
        const c = ab / Math.sqrt(aa * bb + 1e-12);
        if (c > best) {
          best = c;
          lag = l;
        }
      }
      if (lag > 0) {
        // Refine to the sample around the coarse peak.
        let bestC = -1;
        let bestL = lag;
        for (let l = Math.max(120, lag - 3); l <= Math.min(maxLag, lag + 3); l++) {
          let ab = 0;
          let aa = 0;
          let bb = 0;
          for (let i = 0; i < W; i++) {
            const u = x[s + i];
            const v = x[s + l + i];
            ab += u * v;
            aa += u * u;
            bb += v * v;
          }
          const c = ab / Math.sqrt(aa * bb + 1e-12);
          if (c > bestC) {
            bestC = c;
            bestL = l;
          }
        }
        lag = bestL;
      }
    }
    if (lag === 0) return;
    // x[0..W) fades into x[lag..lag+W), and the lag samples between go.
    for (let i = 0; i < W; i++) {
      const g = i / W;
      x[s + lag + i] = x[s + i] * (1 - g) + x[s + lag + i] * g;
    }
    sp.fr += lag;
    sp.st.accel += lag;
    sp.sinceAccel = 0;
  }

  // Adds n samples of this speaker to the mix.
  render(sp, mix, n) {
    let i = 0;
    while (i < n) {
      if (sp.fr === sp.fw) {
        // The clock the fill sees is the first sample still to render.
        this.clk += i;
        let ok = false;
        try {
          ok = this.fill(sp);
        } finally {
          this.clk -= i;
        }
        if (!ok) {
          if (sp.mode === STALL) sp.st.stall += n - i;
          return;
        }
      }
      const take = Math.min(n - i, sp.fw - sp.fr);
      const f = sp.fifo;
      const r = sp.fr;
      const v = sp.vol;
      for (let j = 0; j < take; j++) mix[i + j] += f[r + j] * v;
      sp.fr += take;
      i += take;
    }
  }

  report(force) {
    if (!force && this.clk - this.lastReport < REPORT) return;
    this.lastReport = this.clk;
    const speakers = [];
    for (const sp of this.speakers.values()) {
      const s = sp.st;
      speakers.push({
        key: sp.key,
        bufferedMs: sp.buffered() / MS,
        targetMs: sp.late.target() / MS,
        lateMs: sp.late.quantile() / MS,
        peakMs: sp.late.peak() / MS,
        decodedMs: s.decoded / MS,
        lostMs: s.lost / MS,
        expandMs: s.expand / MS,
        stallMs: s.stall / MS,
        accelMs: s.accel / MS,
        latePackets: s.late,
        overflowPackets: s.overflow,
        transmissions: s.tx,
      });
    }
    if (speakers.length > 0 || force) this.port.postMessage({ t: 'stats', speakers });
  }

  process(_inputs, outputs) {
    if (this.closed) return false;
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const quantum = output[0].length;
    // The mix at 48 kHz, then to the context's rate by linear interpolation
    // two samples behind (so the sample after the last one needed exists),
    // phase and history carried across quanta.
    const z = this.ph + quantum * this.ratio;
    const need = Math.floor(z);
    if (this.mix.length < need) this.mix = new Float32Array(need + 64);
    const mix = this.mix;
    mix.fill(0, 0, need);
    try {
      for (const sp of this.speakers.values()) this.render(sp, mix, need);
    } catch (err) {
      this.fail(String((err && err.message) || err));
      return false;
    }
    this.clk += need;
    const out0 = output[0];
    const h0 = this.h0;
    const h1 = this.h1;
    // Index 0 is h0, 1 is h1, and 2 onwards the new samples.
    for (let i = 0; i < quantum; i++) {
      const idx = this.ph + i * this.ratio;
      const k = Math.floor(idx);
      const f = idx - k;
      const a = k === 0 ? h0 : k === 1 ? h1 : mix[k - 2];
      const b = k === 0 ? h1 : mix[k - 1];
      out0[i] = a + (b - a) * f;
    }
    this.ph = z - need;
    if (need >= 2) {
      this.h0 = mix[need - 2];
      this.h1 = mix[need - 1];
    } else if (need === 1) {
      this.h0 = h1;
      this.h1 = mix[0];
    }
    for (let c = 1; c < output.length; c++) output[c].set(out0);
    this.report(false);
    return true;
  }
}
registerProcessor('${PLAYOUT_PROCESSOR_NAME}', GawkVoicePlayout);
`;
