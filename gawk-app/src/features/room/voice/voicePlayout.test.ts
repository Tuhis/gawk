// The playout worklet (docs/94), its source run in a fake worklet scope with
// the real opus.wasm and real Opus packets: a tone, because a break in one
// is exactly measurable.
import { describe, expect, it } from 'vitest';
import { PLAYOUT, PLAYOUT_PROCESSOR_NAME, PLAYOUT_PROCESSOR_SOURCE } from './voicePlayout';
import { playTrace, runPlayout, silences, toneBreaks, tonePackets, type TracePacket } from './voiceTestKit';

// n packets on a steady 10 ms clock from t0, seq from seq0.
function steady(n: number, t0 = 0, seq0 = 0, payload0 = 0): TracePacket[] {
  return Array.from({ length: n }, (_, i) => ({ t: t0 + i * 10, seq: seq0 + i, payload: payload0 + i }));
}

// The trace with the bare terminator a gawk web speaker ends on.
function ended(trace: TracePacket[]): TracePacket[] {
  const last = trace.reduce((a, b) => (b.seq > a.seq ? b : a));
  const t = Math.max(...trace.map((p) => p.t));
  return [...trace, { t, seq: last.seq + 1, payload: -1, end: true }];
}

// The first sample at or after fromMs that is sound.
function onset(x: Float32Array, fromMs: number, rate = 48000): number {
  let i = Math.floor((fromMs * rate) / 1000);
  while (i < x.length && Math.abs(x[i]) < 1e-3) i++;
  return i;
}

// x between its first and last sound, less the faded frames at each end.
function body(x: Float32Array, rate = 48000): Float32Array {
  const [from, to] = extent(x, rate);
  return x.subarray(Math.floor(((from + 15) * rate) / 1000), Math.floor(((to - 15) * rate) / 1000));
}

// Where the sound starts and ends (ms), by a level floor.
function extent(x: Float32Array, rate = 48000): [number, number] {
  let a = 0;
  while (a < x.length && Math.abs(x[a]) < 1e-3) a++;
  let b = x.length - 1;
  while (b > a && Math.abs(x[b]) < 1e-3) b--;
  return [(a / rate) * 1000, (b / rate) * 1000];
}

describe('the playout worklet', () => {
  it('registers the processor under the name the node is built with', () => {
    expect(PLAYOUT_PROCESSOR_SOURCE).toContain(`registerProcessor('${PLAYOUT_PROCESSOR_NAME}'`);
  });

  it('reports ready with the module and an error without it', () => {
    expect(runPlayout().events[0]).toEqual({ t: 'ready' });
    const bad = runPlayout(48000, null);
    expect(bad.events[0].t).toBe('error');
    expect(bad.render(10).every((v) => v === 0)).toBe(true);
    expect(bad.alive()).toBe(false);
  });

  it('plays a steady transmission whole, once, after the seed delay', () => {
    const run = runPlayout();
    const trace = steady(200);
    trace.push({ t: 2000, seq: 200, payload: -1, end: true });
    const out = playTrace(run, trace, tonePackets());
    const [from, to] = extent(out);
    const st = run.stats(1)!;
    // The first packet waits out the seed delay; everything is decoded, and
    // what plays is that less the delay taken back out once the speaker
    // proved steady.
    expect(from).toBeGreaterThan(PLAYOUT.SEED_DELAY_MS - 5);
    expect(from).toBeLessThan(PLAYOUT.SEED_DELAY_MS + 15);
    expect(st.decodedMs).toBe(2000);
    expect(to - from).toBeGreaterThan(2000 - st.accelMs - 12);
    expect(to - from).toBeLessThan(2000 - st.accelMs + 3);
    expect(toneBreaks(body(out), 440)).toEqual([]);
    expect(silences(body(out))).toEqual([]);
    expect(st.lostMs + st.expandMs + st.stallMs).toBe(0);
    expect(st.transmissions).toBe(1);
  });

  it('brings a steady speaker down from the seed delay without a break', () => {
    const run = runPlayout();
    const out = playTrace(run, steady(250), tonePackets(), { tailMs: 20 });
    const st = run.stats(1)!;
    expect(st.targetMs).toBe(PLAYOUT.MIN_DELAY_MS);
    expect(st.accelMs).toBeGreaterThan(5);
    expect(st.bufferedMs).toBeLessThanOrEqual(PLAYOUT.MIN_DELAY_MS + PLAYOUT.ACCEL_SLACK_MS + 10);
    expect(toneBreaks(body(out), 440)).toEqual([]);
  });

  it('conceals a lost packet in place and keeps the timeline', () => {
    const run = runPlayout();
    const trace = steady(200).filter((p) => p.seq !== 120);
    trace.push({ t: 2000, seq: 200, payload: -1, end: true });
    const out = playTrace(run, trace, tonePackets());
    const st = run.stats(1)!;
    expect(st.lostMs).toBe(10);
    expect(st.decodedMs).toBe(1990);
    expect(st.expandMs + st.stallMs).toBe(0);
    // Opus conceals a tone with a tone: no silence, no break.
    expect(silences(body(out))).toEqual([]);
    expect(toneBreaks(body(out), 440)).toEqual([]);
  });

  it('plays packets that arrive out of order in order', () => {
    const run = runPlayout();
    const trace = steady(200);
    [trace[100], trace[101]] = [{ ...trace[101], t: trace[100].t }, { ...trace[100], t: trace[101].t }];
    const out = playTrace(run, trace, tonePackets(), { tailMs: 200 });
    const st = run.stats(1)!;
    expect(st.decodedMs).toBe(2000);
    expect(st.lostMs + st.latePackets).toBe(0);
    expect(toneBreaks(body(out), 440)).toEqual([]);
  });

  it('conceals while a late clump is on its way, then plays all of it', () => {
    const run = runPlayout();
    // Packets 100-114 are stuck and arrive together 150 ms late: far past
    // what a steady speaker's delay covers.
    const trace = steady(250).map((p) => (p.seq >= 100 && p.seq < 115 ? { ...p, t: 1150 } : p));
    trace.sort((a, b) => a.t - b.t || a.seq - b.seq);
    playTrace(run, ended(trace), tonePackets(), { tailMs: 400 });
    const st = run.stats(1)!;
    expect(st.decodedMs).toBe(2500);
    expect(st.lostMs + st.latePackets).toBe(0);
    // Concealed, not cut: at most the fade to quiet at the end of the budget.
    expect(st.expandMs).toBeGreaterThan(60);
    expect(st.expandMs).toBeLessThanOrEqual(PLAYOUT.MAX_EXPAND_MS);
    expect(st.stallMs).toBeLessThan(60);
    // Some of the delay that grew comes straight back out; the rest stays
    // while the speaker's lateness remembers the clump.
    expect(st.accelMs).toBeGreaterThan(20);
    expect(st.targetMs).toBeGreaterThan(100);
    // Seven steady seconds later it is forgotten and the delay is back.
    playTrace(run, ended(steady(700, 0, 300)), tonePackets(), { tailMs: 20 });
    const after = run.stats(1)!;
    expect(after.targetMs).toBe(PLAYOUT.MIN_DELAY_MS);
    expect(after.expandMs).toBe(st.expandMs);
    expect(after.accelMs).toBeGreaterThan(st.accelMs + 60);
  });

  it('a short late run is covered without any silence', () => {
    const run = runPlayout();
    // 70 ms late: inside the concealment budget.
    const trace = steady(250).map((p) => (p.seq >= 100 && p.seq < 107 ? { ...p, t: 1070 } : p));
    trace.sort((a, b) => a.t - b.t || a.seq - b.seq);
    const out = playTrace(run, trace, tonePackets(), { tailMs: 20 });
    const st = run.stats(1)!;
    expect(st.stallMs).toBe(0);
    expect(st.expandMs).toBeGreaterThan(0);
    expect(silences(body(out))).toEqual([]);
  });

  it('holds a stalled transmission and plays what was stuck when it comes', () => {
    const run = runPlayout();
    // 400 ms of nothing, then the 40 packets at once.
    const trace = steady(200).map((p) => (p.seq >= 100 && p.seq < 140 ? { ...p, t: 1400 } : p));
    trace.sort((a, b) => a.t - b.t || a.seq - b.seq);
    playTrace(run, ended(trace), tonePackets(), { tailMs: 800 });
    const st = run.stats(1)!;
    expect(st.decodedMs).toBe(2000);
    expect(st.latePackets + st.lostMs).toBe(0);
    expect(st.expandMs).toBe(PLAYOUT.MAX_EXPAND_MS);
    expect(st.stallMs).toBeGreaterThan(200);
    expect(st.transmissions).toBe(1);
  });

  it('gives up on a transmission that stops without a terminator and plays the next', () => {
    const run = runPlayout();
    const tone = tonePackets();
    const trace = [...steady(50), ...ended(steady(50, 3000, 400))];
    const out = playTrace(run, trace, tone, { tailMs: 300 });
    const st = run.stats(1)!;
    expect(st.decodedMs).toBe(1000);
    expect(st.transmissions).toBe(2);
    // The first fades out over the concealment budget and no further.
    expect(st.expandMs).toBe(PLAYOUT.MAX_EXPAND_MS);
    expect(onset(out, 800)).toBeGreaterThan(2990 * 48);
    // The second starts about when it arrived.
    expect(onset(out, 800)).toBeLessThan(3100 * 48);
  });

  it('plays the sender\'s pause between transmissions when its seq counts through it', () => {
    const run = runPlayout();
    // A web speaker: 1 s, a terminator, a 50 ms pause (five seqs), 1 s more,
    // whose first packets are 40 ms late. The pause still plays as 50 ms.
    const second = steady(100, 1050, 105, 0).map((p) => (p.seq < 109 ? { ...p, t: 1090 } : p));
    const trace: TracePacket[] = [...steady(100), { t: 1000, seq: 100, payload: -1, end: true }, ...second];
    trace.push({ t: 2050, seq: 205, payload: -1, end: true });
    const out = playTrace(run, trace, tonePackets());
    const [from] = extent(out);
    const pause = silences(out, 48000, 10).filter(([at]) => at > from + 500 && at < from + 1500);
    expect(pause.length).toBe(1);
    expect(pause[0][1]).toBeGreaterThan(50 - 8);
    expect(pause[0][1]).toBeLessThan(50 + 8);
    const st = run.stats(1)!;
    expect(st.transmissions).toBe(2);
    expect(st.decodedMs).toBe(2000);
    expect(st.expandMs + st.stallMs + st.lostMs).toBe(0);
  });

  it('places a transmission whose seq restarted by its arrival (a Mumble client)', () => {
    const run = runPlayout();
    const first = steady(100);
    first[99].end = true;
    const trace = [...first, ...steady(100, 1070, 0)];
    const out = playTrace(run, trace, tonePackets());
    const [from] = extent(out);
    const pause = silences(out, 48000, 10).filter(([at]) => at > from + 500 && at < from + 1500);
    expect(pause.length).toBe(1);
    // 70 ms between the last packet's end (t = 990 + 10) and the next.
    expect(pause[0][1]).toBeGreaterThan(70 - 12);
    expect(pause[0][1]).toBeLessThan(70 + 12);
    expect(run.stats(1)!.transmissions).toBe(2);
  });

  it('decodes each transmission on a reset decoder, as Mumble does', () => {
    const tone = tonePackets();
    // The reference: the fixture's first 50 packets on their own (they
    // came out of a fresh encoder).
    const ref = runPlayout();
    const alone = playTrace(ref, steady(50), tone, { tailMs: 300 });
    // The same packets as a second transmission, after one from mid-stream.
    const run = runPlayout();
    const first = steady(60, 0, 0, 150);
    first[59].end = true;
    const out = playTrace(run, [...first, ...steady(50, 2000, 0, 0)], tone, { tailMs: 300 });
    const r0 = onset(alone, 0);
    const o0 = onset(out, 1000);
    // Sample for sample over the onset, past the fade's first samples.
    let err = 0;
    let sig = 0;
    for (let i = 48; i < 1440; i++) {
      err += (out[o0 + i] - alone[r0 + i]) ** 2;
      sig += alone[r0 + i] ** 2;
    }
    expect(10 * Math.log10(sig / (err + 1e-20))).toBeGreaterThan(40);
  });

  it('fades a transmission in and its end-flagged last frame out', () => {
    const run = runPlayout();
    const trace = steady(100);
    trace[99].end = true;
    const out = playTrace(run, trace, tonePackets());
    const [from, to] = extent(out);
    const peak = (ms: number, len = 2) => {
      let m = 0;
      for (let i = Math.floor(ms * 48); i < Math.floor((ms + len) * 48); i++) m = Math.max(m, Math.abs(out[i]));
      return m;
    };
    const full = peak(from + 500, 5);
    // The decoder's own first samples are its pre-skip, so the fade-in
    // shows as a slower rise; the fade-out is Mumble's sine, exactly.
    expect(peak(from, 1)).toBeLessThan(full * 0.6);
    expect(peak(to - 2, 2)).toBeLessThan(full * 0.5);
    expect(peak(to - 30, 5)).toBeGreaterThan(full * 0.8);
  });

  it('counts a packet whose place was already concealed as late, and plays it once', () => {
    const run = runPlayout();
    const trace = steady(200).map((p) => (p.seq === 100 ? { ...p, t: 1500 } : p));
    trace.sort((a, b) => a.t - b.t || a.seq - b.seq);
    playTrace(run, trace, tonePackets(), { tailMs: 300 });
    const st = run.stats(1)!;
    expect(st.lostMs).toBe(10);
    expect(st.latePackets).toBe(1);
    expect(st.decodedMs).toBe(1990);
  });

  it('treats a packet libopus refuses as a lost one', () => {
    const run = runPlayout();
    const tone = tonePackets();
    const payloads = tone.slice(0, 200);
    // A valid TOC over garbage.
    payloads[80] = Uint8Array.from([tone[80][0], ...Array.from({ length: 40 }, (_, i) => (i * 37) & 0xff)]);
    playTrace(run, steady(200), payloads, { tailMs: 300 });
    expect(run.alive()).toBe(true);
    expect(run.events.some((e) => e.t === 'error')).toBe(false);
    expect(run.stats(1)!.decodedMs).toBe(2000);
    // Not a packet at all: dropped on arrival.
    run.packet(1, 500, new Uint8Array([0xff]));
    run.packet(1, 501, new Uint8Array(2000));
    run.render(100);
    expect(run.alive()).toBe(true);
  });

  it('learns a bursty speaker\'s lateness, stops running dry, and remembers it across a release', () => {
    const run = runPlayout();
    const tone = tonePackets();
    // Clumps: every eighth packet is 70 ms late and the seven behind it
    // arrive with it.
    const clumpy = (n: number, t0: number, seq0: number) =>
      steady(n, t0, seq0).map((p, i) => ({ ...p, t: t0 + (Math.floor(i / 8) + 1) * 80 - 10 }));
    playTrace(run, ended(clumpy(800, 0, 0)), tone, { tailMs: 100 });
    const learning = run.stats(1)!;
    expect(learning.targetMs).toBeGreaterThanOrEqual(70 + PLAYOUT.SAFETY_MS);
    expect(learning.targetMs).toBeLessThanOrEqual(70 + PLAYOUT.SAFETY_MS + 2 * PLAYOUT.LATE_BIN_MS);
    // Once learned, more of the same costs nothing.
    playTrace(run, ended(clumpy(800, 0, 900)), tone, { tailMs: 100 });
    const learned = run.stats(1)!;
    expect(learned.expandMs).toBe(learning.expandMs);
    expect(learned.stallMs).toBe(0);
    // Released and back: the first clump is already covered.
    run.send({ t: 'drop', k: 1 });
    run.render(500);
    playTrace(run, ended(clumpy(160, 0, 0)), tone, { tailMs: 300 });
    const back = run.stats(1)!;
    expect(back.decodedMs).toBe(1600);
    expect(back.expandMs + back.stallMs).toBe(0);
  });

  it('does not chase one late run, but covers a peak that comes back', () => {
    const run = runPlayout();
    const tone = tonePackets();
    // Steady, but every two seconds 15 packets arrive together 150 ms late.
    const trace = steady(1000).map((p) => {
      const at = p.seq % 200;
      return at >= 100 && at < 115 ? { ...p, t: p.t - at * 10 + 1150 } : p;
    });
    trace.sort((a, b) => a.t - b.t || a.seq - b.seq);
    const first = trace.filter((p) => p.seq < 300);
    playTrace(run, first, tone, { tailMs: 0 });
    const once = run.stats(1)!;
    // One run: concealed, and the delay is back where a steady speaker's is.
    expect(once.expandMs).toBeGreaterThan(60);
    expect(once.peakMs).toBe(0);
    playTrace(run, trace.filter((p) => p.seq >= 300 && p.seq < 500).map((p) => ({ ...p, t: p.t - 3000 })), tone, { tailMs: 0 });
    const twice = run.stats(1)!;
    // The second says it is how this speaker's packets run.
    expect(twice.peakMs).toBeGreaterThanOrEqual(140);
    expect(twice.targetMs).toBeGreaterThanOrEqual(140 + PLAYOUT.SAFETY_MS);
    playTrace(run, ended(trace.filter((p) => p.seq >= 500).map((p) => ({ ...p, t: p.t - 5000 }))), tone, { tailMs: 300 });
    const after = run.stats(1)!;
    // The third and the fourth and the fifth cost nothing.
    expect(after.expandMs).toBe(twice.expandMs);
    expect(after.stallMs).toBe(twice.stallMs);
    expect(after.decodedMs).toBe(10_000);
  });

  it('mixes speakers, applies each one\'s volume, and drops one on command', () => {
    const tone = tonePackets();
    const level = (x: Float32Array) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);
    // The level of 300-900 ms of a steady second of tone.
    const second = (run: ReturnType<typeof runPlayout>, key: number) => {
      const out: Float32Array[] = [];
      for (let i = 0; i < 100; i++) {
        run.packet(key, i, tone[i]);
        out.push(run.render(10));
      }
      return level(Float32Array.from(out.slice(30, 90).flatMap((c) => Array.from(c))));
    };
    const solo = second(runPlayout(), 1);
    const run = runPlayout();
    run.send({ t: 'vol', k: 2, v: 0.5 });
    const half = second(run, 2);
    expect(half / solo).toBeGreaterThan(0.45);
    expect(half / solo).toBeLessThan(0.55);
    // A second speaker at full volume on top: louder than either.
    run.send({ t: 'vol', k: 2, v: 1 });
    for (let i = 0; i < 20; i++) {
      run.packet(2, 100 + i, tone[100 + i]);
      run.packet(3, i, tone[i]);
      run.render(10);
    }
    expect(run.stats(3)!.decodedMs).toBeGreaterThan(0);
    expect(run.stats(2)).toBeDefined();
    run.send({ t: 'drop', k: 2 });
    run.send({ t: 'drop', k: 3 });
    run.render(10);
    expect(level(run.render(100))).toBe(0);
    // The last report still carries the dropped speaker's counters.
    expect(run.stats(2)!.decodedMs).toBeGreaterThan(0);
  });

  it('resamples to a 44.1 kHz context without changing pitch or length', () => {
    const run = runPlayout(44100);
    const trace = steady(200);
    trace[199].end = true;
    const out = playTrace(run, trace, tonePackets());
    const [from, to] = extent(out, 44100);
    const st = run.stats(1)!;
    expect(to - from).toBeGreaterThan(2000 - st.accelMs - 12);
    expect(to - from).toBeLessThan(2000 - st.accelMs + 3);
    const mid = out.subarray(Math.floor(((from + 100) * 44100) / 1000), Math.floor(((to - 100) * 44100) / 1000));
    expect(toneBreaks(mid, 440, 44100)).toEqual([]);
  });

  it('drops the oldest packets of a backlog nothing will wait for', () => {
    const run = runPlayout();
    const tone = tonePackets();
    for (let i = 0; i < 400; i++) run.packet(1, i, tone[i % tone.length]);
    run.render(3000);
    const st = run.stats(1)!;
    expect(st.overflowPackets).toBe(400 - PLAYOUT.MAX_BUFFER_MS / 10);
    expect(st.decodedMs).toBe(PLAYOUT.MAX_BUFFER_MS);
  });

  // Review of #869: a packet's place comes from its seq and its length from
  // its TOC, and nothing says they agree. A packet that lands inside the span
  // of one still buffered was left behind the decode point, the loss branch
  // then saw a negative gap, and the timeline ran backwards.
  it('survives a sender whose seq counts less than its packets hold', () => {
    const tone = tonePackets();
    // 20 ms packets (two of the fixture's frames, Opus code 2), seq + 1 each.
    const twenty = (i: number) => {
      const a = tone[2 * i];
      const b = tone[2 * i + 1];
      return Uint8Array.from([(a[0] & 0xfc) | 2, a.length - 1, ...a.subarray(1), ...b.subarray(1)]);
    };
    const run = runPlayout();
    const out: Float32Array[] = [];
    for (let i = 0; i < 100; i++) {
      run.packet(1, i, twenty(i));
      out.push(run.render(20));
    }
    out.push(run.render(300));
    const st = run.stats(1)!;
    expect(run.alive()).toBe(true);
    expect(run.events.some((e) => e.t === 'error')).toBe(false);
    // Every counter still counts up, and what overlapped is late, not played.
    expect(st.lostMs).toBeGreaterThanOrEqual(0);
    expect(st.latePackets).toBeGreaterThan(0);
    expect(st.decodedMs).toBeGreaterThan(500);
    expect(st.decodedMs).toBeLessThanOrEqual(2000);
    expect(st.bufferedMs).toBeGreaterThanOrEqual(0);
    const all = Float32Array.from(out.flatMap((c) => Array.from(c)));
    expect(all.every((v) => Number.isFinite(v))).toBe(true);
    expect(Math.max(...all.map(Math.abs))).toBeGreaterThan(0.05);
  });

  it('closes on command', () => {
    const run = runPlayout();
    run.packet(1, 0, tonePackets()[0]);
    run.send({ t: 'close' });
    run.render(10);
    expect(run.alive()).toBe(false);
  });
});
