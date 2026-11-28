// The audio jitter buffer's policies, pure and clock-injected — gap ⇒ skip
// or conceal, late ⇒ drop, overflow ⇒ drop, underrun ⇒ counted, restart ⇒
// flush + re-anchor — plus the profile widening under resilient mode.

import { describe, expect, it } from 'vitest';

import {
  AudioJitterBuffer,
  DEFAULT_AUDIO_PROFILE,
  getDvrAudioProfile,
  MAX_ALIGNMENT_HOLD_MS,
  RESILIENT_AUDIO_PROFILE,
  audioProfileForDeliveryMode,
  type AudioChunk,
} from './audio-buffer';
import { getDvrBufferMs } from '../config';

const SAMPLE_RATE = 48000;
// 20 ms Opus frames — the production cadence.
const FRAME_COUNT = SAMPLE_RATE / 50;
const FRAME_US = 20_000;

function chunk(timestampUs: number, fill = 0.5): AudioChunk {
  return {
    timestampUs,
    channels: [new Float32Array(FRAME_COUNT).fill(fill), new Float32Array(FRAME_COUNT).fill(fill)],
    sampleRate: SAMPLE_RATE,
    frameCount: FRAME_COUNT,
  };
}

// A frozen, injectable clock: the buffer extrapolates the sink's drain between
// playhead reports, so a test that let the wall clock run would race its own
// assertions.
function collecting() {
  const emitted: AudioChunk[] = [];
  const clock = { t: 1000 };
  const buffer = new AudioJitterBuffer((c) => void emitted.push(c), DEFAULT_AUDIO_PROFILE, {
    now: () => clock.t,
  });
  return { emitted, buffer, clock };
}

function isSilence(c: AudioChunk): boolean {
  return c.channels[0].every((s) => s === 0);
}

describe('AudioJitterBuffer policies', () => {
  it('accepts a contiguous run without gaps or drops', () => {
    const { emitted, buffer } = collecting();
    for (let i = 0; i < 5; i++) {
      expect(buffer.push(chunk(i * FRAME_US))).toBe('accepted');
    }
    expect(emitted).toHaveLength(5);
    const stats = buffer.getStats();
    expect(stats.gapsConcealed).toBe(0);
    expect(stats.lateDrops).toBe(0);
    expect(stats.overflowDrops).toBe(0);
  });

  it('a gap past the lead budget ⇒ silence of exactly the missing duration', () => {
    const { emitted, buffer } = collecting();
    buffer.push(chunk(0));
    // Packets 1..8 never arrive: a 160 ms hole. Skipping one this big would
    // put audio 160 ms ahead of the video it was aligned to, so it is filled.
    expect(buffer.push(chunk(9 * FRAME_US))).toBe('gap-filled');

    expect(buffer.getStats().gapsConcealed).toBe(1);
    // Emitted: the first chunk, the silence, then the late-arriving one.
    expect(emitted).toHaveLength(3);
    const silence = emitted[1];
    expect(silence.frameCount).toBe((SAMPLE_RATE * 0.16) | 0);
    expect(isSilence(silence)).toBe(true);
    // The real audio still plays after the concealment.
    expect(emitted[2].channels[0][0]).toBeCloseTo(0.5);
  });

  it('late ⇒ dropped, never played — delay must not grow for stragglers', () => {
    const { emitted, buffer } = collecting();
    buffer.push(chunk(0));
    buffer.push(chunk(FRAME_US));
    const before = emitted.length;
    // A packet from before the playhead arrives out of order.
    expect(buffer.push(chunk(0))).toBe('late');
    expect(emitted).toHaveLength(before);
    expect(buffer.getStats().lateDrops).toBe(1);
  });

  it('overflow ⇒ the incoming chunk is dropped once the sink is backlogged', () => {
    const { emitted, buffer } = collecting();
    // Fill well past target + slack without ever draining (noteDepth).
    let ts = 0;
    let overflowed = 0;
    for (let i = 0; i < 100; i++, ts += FRAME_US) {
      if (buffer.push(chunk(ts)) === 'overflow') overflowed++;
    }
    expect(overflowed).toBeGreaterThan(0);
    expect(buffer.getStats().overflowDrops).toBe(overflowed);
    // Draining relieves it: the next push is accepted again.
    buffer.noteDepth(0);
    expect(buffer.push(chunk(ts))).not.toBe('overflow');
    expect(emitted.length).toBeGreaterThan(0);
  });

  it('underruns are counted from the sink once playback has started', () => {
    const { buffer, emitted } = collecting();
    // Pre-roll underruns (the connected worklet pulling silence before the
    // first release) are expected, not a defect, and are not counted.
    buffer.noteUnderrun(5);
    expect(buffer.getStats().underruns).toBe(0);
    // Start playback: no schedule ⇒ the 60 ms seed floor gates the release.
    for (let i = 0; i < 3; i++) buffer.push(chunk(i * FRAME_US));
    expect(emitted.length).toBeGreaterThan(0);
    // Now a dry underrun is a real dry-after-playback event and is counted.
    buffer.noteDepth(0);
    buffer.noteUnderrun();
    buffer.noteUnderrun(3);
    expect(buffer.getStats().underruns).toBe(4);
  });

  it('bufferedMs tracks queue depth as the sink drains', () => {
    const { buffer } = collecting();
    // Prime first: before that the sink holds nothing, so there is nothing for
    // it to report draining.
    for (let i = 0; i < 3; i++) buffer.push(chunk(i * FRAME_US));
    expect(buffer.getStats().bufferedMs).toBeCloseTo(60, 5);
    buffer.noteDepth(40);
    expect(buffer.getStats().bufferedMs).toBeCloseTo(40, 5);
    // Never negative, even if the sink reports nonsense.
    buffer.noteDepth(-5);
    expect(buffer.getStats().bufferedMs).toBe(0);
  });

  // The restart criterion: without flush/re-anchor, every packet on the new
  // timeline reads as "older than the playhead" and is late-dropped forever.
  it('a restarted timeline re-anchors instead of late-dropping forever', () => {
    const { emitted, buffer } = collecting();
    for (let i = 0; i < 5; i++) buffer.push(chunk(1_000_000 + i * FRAME_US));
    const before = emitted.length;

    // Broadcaster restart: timestamps jump back to a fresh timeline. The
    // re-anchor flushes, so the new timeline primes its cushion before playing
    // — three 20 ms chunks, then everything flows again.
    expect(buffer.push(chunk(0))).toBe('accepted');
    expect(buffer.push(chunk(FRAME_US))).toBe('accepted');
    expect(buffer.push(chunk(2 * FRAME_US))).toBe('accepted');
    expect(emitted.length).toBe(before + 3);
    expect(buffer.getStats().lateDrops).toBe(0);
  });

  it('explicit flush drops the queue and re-anchors', () => {
    const { buffer } = collecting();
    buffer.push(chunk(0));
    buffer.push(chunk(FRAME_US));
    expect(buffer.getStats().bufferedMs).toBeGreaterThan(0);

    buffer.flush();
    expect(buffer.getStats().bufferedMs).toBe(0);
    expect(buffer.getStats().resets).toBe(1);

    // A far-future timestamp after a flush is an anchor, not a giant gap.
    expect(buffer.push(chunk(9_000_000))).toBe('accepted');
    expect(buffer.getStats().gapsConcealed).toBe(0);
  });

  it('flush zeroes the per-timeline counters but keeps counting resets', () => {
    // The sink outlives individual sessions, so counters left running across
    // flushes would be cumulative over the whole page view while everything
    // beside them in a Copy-diagnostics capture is per-attempt — two time
    // bases that read as a wild accounting bug. The counters describe the
    // CURRENT timeline; `resets` says how many came before.
    const { buffer } = collecting();
    buffer.push(chunk(0));
    buffer.push(chunk(3 * FRAME_US)); // a 40 ms hole: skipped inside the budget
    buffer.push(chunk(9 * FRAME_US)); // 100 ms more: past it, so concealed
    buffer.push(chunk(4 * FRAME_US)); // now late: dropped
    const before = buffer.getStats();
    expect(before.gapsConcealed).toBeGreaterThan(0);
    expect(before.gapsSkipped).toBeGreaterThan(0);
    expect(before.lateDrops).toBeGreaterThan(0);
    buffer.noteUnderrun(3);
    expect(buffer.getStats().underruns).toBe(3);

    buffer.flush();

    const after = buffer.getStats();
    expect(after.gapsConcealed).toBe(0);
    expect(after.gapsSkipped).toBe(0);
    expect(after.lateDrops).toBe(0);
    expect(after.overflowDrops).toBe(0);
    expect(after.underruns).toBe(0);
    // The one counter that must survive: it is what tells a reader how many
    // timelines the surviving numbers are NOT describing.
    expect(after.resets).toBe(1);
    buffer.flush();
    expect(buffer.getStats().resets).toBe(2);
  });
});

// The target is a release gate, not only an overflow *ceiling*: sending every
// chunk to the worklet on arrival plays at ~0 ms depth and any jitter runs it
// dry. And the release is a scheduling decision: hold audio until the video
// presentation schedule says it is due, because after playback starts the
// worklet runs at 1x and the alignment can never be changed again by
// buffering.
// A Mumble client ends and restarts its transmission inside a sentence when
// its voice activation flaps: one measured on the reference server sent 18
// terminators in 30 s of speech, the next packet often 0–50 ms later, with
// its seq reset to 0. A flush at each of those threw away the ~150 ms still
// queued in the worklet and then played silence until the cushion refilled
// — the speech "broke" every second for that speaker only (docs/80 §12.7).
describe('AudioJitterBuffer talk-spurt re-anchor', () => {
  it('re-anchors the timeline without dropping what is queued', () => {
    const { emitted, buffer } = collecting();
    for (let i = 0; i < 5; i++) buffer.push(chunk(1_000_000 + i * FRAME_US));
    expect(emitted).toHaveLength(5);
    buffer.reanchor();
    // Still queued: nothing was thrown away, and it is not a reset.
    expect(buffer.getStats().bufferedMs).toBe(100);
    expect(buffer.getStats().resets).toBe(0);
    // The new spurt's seq restarted: neither late nor a hole, and with the
    // cushion still in the worklet it plays straight on.
    expect(buffer.push(chunk(0))).toBe('accepted');
    expect(emitted).toHaveLength(6);
    expect(emitted.some(isSilence)).toBe(false);
    expect(buffer.getStats().lateDrops).toBe(0);
  });

  it('a forward seq jump across the pause is not a hole to conceal', () => {
    const { emitted, buffer } = collecting();
    for (let i = 0; i < 5; i++) buffer.push(chunk(i * FRAME_US));
    buffer.reanchor();
    buffer.push(chunk(2_000_000));
    expect(emitted.some(isSilence)).toBe(false);
    expect(buffer.getStats().gapsConcealed).toBe(0);
    expect(buffer.getStats().gapsSkipped).toBe(0);
  });

  it('holds the new spurt until queue + pending reach the cushion when the queue is shallow', () => {
    const { emitted, buffer } = collecting();
    for (let i = 0; i < 3; i++) buffer.push(chunk(i * FRAME_US));
    expect(emitted).toHaveLength(3);
    // The worklet has drained to 20 ms when the new spurt starts.
    buffer.noteDepth(20);
    buffer.reanchor();
    buffer.push(chunk(5_000_000));
    expect(emitted).toHaveLength(3);
    buffer.push(chunk(5_000_000 + FRAME_US));
    // 20 queued + 40 pending = the 60 ms seed target: released, in order.
    expect(emitted).toHaveLength(5);
    expect(emitted[3].timestampUs).toBe(5_000_000);
    expect(emitted.some(isSilence)).toBe(false);
  });
});

// docs/94 D14: a jittery speaker's queue is below the cushion whenever
// their last packet ran late, so rebuilding the cushion at every short pause
// stretched a 0-50 ms flap of their talk gate into an audible gap.
describe('AudioJitterBuffer talk-spurt re-anchor with the sender\'s pause', () => {
  it('plays the pause behind the end of the last spurt and keeps the cushion as it is', () => {
    const { emitted, buffer } = collecting();
    for (let i = 0; i < 3; i++) buffer.push(chunk(i * FRAME_US));
    // The worklet has drained to 20 ms when the new spurt starts: shallow.
    buffer.noteDepth(20);
    buffer.reanchor(50);
    expect(emitted).toHaveLength(4);
    expect(isSilence(emitted[3])).toBe(true);
    expect(emitted[3].frameCount).toBe(Math.round(0.05 * emitted[0].sampleRate));
    expect(emitted[3].channels).toHaveLength(emitted[0].channels.length);
    // The new spurt plays straight on behind it: not held, not a hole.
    expect(buffer.push(chunk(5_000_000))).toBe('accepted');
    expect(emitted).toHaveLength(5);
    expect(emitted[4].timestampUs).toBe(5_000_000);
    expect(buffer.getStats().gapsConcealed + buffer.getStats().gapsSkipped + buffer.getStats().lateDrops).toBe(0);
    expect(buffer.getStats().bufferedMs).toBe(20 + 50 + 20);
  });

  it('a pause of nothing adds nothing', () => {
    const { emitted, buffer } = collecting();
    for (let i = 0; i < 3; i++) buffer.push(chunk(i * FRAME_US));
    buffer.noteDepth(20);
    buffer.reanchor(0);
    buffer.push(chunk(0));
    expect(emitted).toHaveLength(4);
    expect(emitted.some(isSilence)).toBe(false);
  });

  it('with the queue dry the new spurt still rebuilds the cushion', () => {
    const { emitted, buffer } = collecting();
    for (let i = 0; i < 3; i++) buffer.push(chunk(i * FRAME_US));
    buffer.noteDepth(0);
    buffer.reanchor(50);
    buffer.push(chunk(5_000_000));
    expect(emitted).toHaveLength(3);
    for (let i = 1; i < 3; i++) buffer.push(chunk(5_000_000 + i * FRAME_US));
    expect(emitted).toHaveLength(6);
    expect(emitted.some(isSilence)).toBe(false);
  });
});

describe('AudioJitterBuffer alignment', () => {
  function scheduled(dueAt: (timestampUs: number) => number | null) {
    const emitted: AudioChunk[] = [];
    const clock = { t: 1000 };
    const buffer = new AudioJitterBuffer((c) => void emitted.push(c), DEFAULT_AUDIO_PROFILE, {
      now: () => clock.t,
      schedule: () => dueAt,
    });
    return { emitted, buffer, clock };
  }

  it('holds audio until the video schedule says it is due, then releases in order', () => {
    // Audio for timestamp 0 arrives at t=1000 but its video frame is not
    // presented until t=1300: the 300 ms hold IS the lip sync.
    const { emitted, buffer, clock } = scheduled((ts) => 1300 + ts / 1000);

    for (let i = 0; i < 5; i++) buffer.push(chunk(i * FRAME_US));
    expect(emitted).toHaveLength(0);

    clock.t = 1299;
    buffer.tick();
    expect(emitted).toHaveLength(0);

    clock.t = 1300;
    buffer.tick();
    expect(emitted).toHaveLength(5);
    expect(emitted.map((c) => c.timestampUs)).toEqual([0, FRAME_US, 2 * FRAME_US, 3 * FRAME_US, 4 * FRAME_US]);
    // That hold is now the sink's depth.
    expect(buffer.getStats().bufferedMs).toBeCloseTo(100, 5);
    expect(buffer.getStats().alignmentHoldMs).toBeCloseTo(100, 5);
  });

  it('builds the jitter-floor cushion even when the schedule is due immediately (live-edge)', () => {
    // Live-edge: video presents on arrival, so the schedule says "due now" at
    // ~0 hold. Releasing there would leave the worklet no cushion and let
    // normal jitter starve it. The adaptive jitter target is a floor in every
    // mode: hold until it is met, THEN pass through.
    const { emitted, buffer, clock } = scheduled(() => 1000); // due immediately
    buffer.push(chunk(0));
    buffer.push(chunk(FRAME_US));
    expect(emitted).toHaveLength(0); // 40 ms < 60 ms seed floor: not yet
    buffer.push(chunk(2 * FRAME_US)); // 60 ms floor reached
    expect(emitted).toHaveLength(3);
    // The cushion the release established IS the worklet's depth.
    expect(buffer.getStats().alignmentHoldMs).toBeCloseTo(60, 5);

    // Aligned now: the offset is fixed, so later chunks pass straight through.
    clock.t = 1020;
    buffer.push(chunk(3 * FRAME_US));
    expect(emitted).toHaveLength(4);
  });

  it('falls back to a depth floor when no schedule is known', () => {
    // A pipeline with no video baseline yet: still must not play at ~0 ms
    // depth, so the jitter target becomes the gate.
    const emitted: AudioChunk[] = [];
    const buffer = new AudioJitterBuffer((c) => void emitted.push(c), DEFAULT_AUDIO_PROFILE, {
      now: () => 1000,
      schedule: () => null,
    });
    buffer.push(chunk(0));
    buffer.push(chunk(FRAME_US));
    expect(emitted).toHaveLength(0);
    buffer.push(chunk(2 * FRAME_US)); // 60 ms = seed target
    expect(emitted).toHaveLength(3);
  });

  it('never holds audio hostage to a schedule that never fires', () => {
    const { emitted, buffer } = scheduled(() => 9_999_999);
    for (let i = 0; i * 20 <= MAX_ALIGNMENT_HOLD_MS; i++) buffer.push(chunk(i * FRAME_US));
    expect(emitted.length).toBeGreaterThan(0);
  });

  // Leaving Deep buffer for Live edge: audio arrives at 50/s but the new
  // session's video baseline only reaches the sink on the ~2 Hz stats tick,
  // so the first schedule seen after the flush is the outgoing deep one. A
  // due time latched from it waits out MAX_ALIGNMENT_HOLD_MS and releases
  // seconds behind the picture — permanently, since alignment is a
  // start-time decision.
  it('re-evaluates the due time when the schedule changes during priming', () => {
    // The deep schedule: this chunk's frame is presented 3 s from now.
    let dueAt = 4000;
    const emitted: AudioChunk[] = [];
    const clock = { t: 1000 };
    const buffer = new AudioJitterBuffer((c) => void emitted.push(c), DEFAULT_AUDIO_PROFILE, {
      now: () => clock.t,
      schedule: () => () => dueAt,
    });

    buffer.push(chunk(0));
    expect(emitted).toHaveLength(0); // held, correctly, under the deep schedule

    // The new session's first stats land: video is back at the live edge, so
    // its frames are presented on arrival.
    dueAt = 1000;
    clock.t = 1040;
    buffer.push(chunk(FRAME_US));
    buffer.push(chunk(2 * FRAME_US)); // 60 ms depth = the seed floor

    // Must anchor against the schedule in force *now*, not the one that was
    // current when the first post-flush chunk happened to arrive.
    expect(emitted).toHaveLength(3);
    expect(buffer.getStats().alignmentHoldMs!).toBeLessThan(500);
  });

  it('re-primes on a dry underrun by depth, not by a schedule already past', () => {
    // Here every scheduled slot is already past. Releasing on the schedule
    // alone would release instantly and rebuild no cushion at all, so the
    // depth gate governs.
    const { emitted, buffer, clock } = scheduled((ts) => 1000 + ts / 1000);
    // Start playback by building the jitter-floor cushion (60 ms = 3 chunks).
    buffer.push(chunk(0));
    buffer.push(chunk(FRAME_US));
    buffer.push(chunk(2 * FRAME_US));
    expect(emitted).toHaveLength(3);

    buffer.noteDepth(0);
    buffer.noteUnderrun(4);
    const before = emitted.length;

    clock.t = 5000; // long past every chunk's scheduled slot
    buffer.push(chunk(3 * FRAME_US));
    buffer.push(chunk(4 * FRAME_US));
    expect(emitted).toHaveLength(before); // rebuilding depth
    buffer.push(chunk(5 * FRAME_US));
    expect(emitted).toHaveLength(before + 3);
  });

  // The "schedule already past" case above is typical of a live-edge schedule,
  // where the hold is ~0 by definition. In a paced mode the hold is the whole
  // playout offset, so a chunk arriving AFTER the dry-out is still due a few
  // hundred ms in the future — its schedule is not past at all, and abandoning
  // it strands audio that far ahead of its picture for the rest of the session.
  // The depth floor is an anti-starvation guard, not an alignment; only the
  // schedule is an alignment, and after a re-prime it is available again.
  it('re-anchors a dry underrun against a schedule whose slots are still ahead', () => {
    // Paced: audio for timestamp T arrives 300 ms before its frame is shown.
    const { emitted, buffer, clock } = scheduled((ts) => 1300 + ts / 1000);
    for (let i = 0; i < 5; i++) buffer.push(chunk(i * FRAME_US));
    clock.t = 1300;
    buffer.tick();
    expect(emitted).toHaveLength(5);
    const before = emitted.length;

    // The sink runs dry (a network hiccup drained the cushion).
    clock.t = 1400;
    buffer.noteDepth(0);
    buffer.noteUnderrun(4);

    // Fresh audio arrives in real time. Its slots are 300 ms out, so the
    // rebuild must hold for the schedule — not release the moment the 60 ms
    // depth floor is met, which would leave audio 240 ms early forever.
    for (let i = 0; i < 5; i++) {
      clock.t = 1400 + i * 20;
      buffer.push(chunk((400 + i * 20) * 1000));
    }
    expect(emitted).toHaveLength(before);

    clock.t = 1700; // the first rebuilt chunk's slot
    buffer.tick();
    expect(emitted.length).toBeGreaterThan(before);
    expect(buffer.getStats().alignmentHoldMs).toBeCloseTo(100, 5);
  });

  // The other half of consulting the schedule on every priming pass: when it
  // IS past, the depth gate is `min(target, SCHEDULED_START_CUSHION_MS)` and no
  // longer the whole target. That matters most in resilient mode, whose audio
  // target rides the *video* arrival-jitter estimate and can seed at 500 ms —
  // a cushion sized by the wrong medium, and one that is pure lip-sync error
  // when the schedule has already gone by (holding longer cannot make a late
  // release earlier). 150 ms is a real cushion for audio, which arrives as one
  // packet per datagram with far lower jitter than video's carriers.
  it('caps the rebuild cushion at the scheduled-start floor, not the video-derived target', () => {
    const emitted: AudioChunk[] = [];
    const clock = { t: 1000 };
    const buffer = new AudioJitterBuffer((c) => void emitted.push(c), RESILIENT_AUDIO_PROFILE, {
      now: () => clock.t,
      schedule: () => (ts) => 900 + ts / 1000, // every slot already past
    });
    // 150 ms of audio = 8 chunks (the 500 ms seed would need 25).
    for (let i = 0; i < 7; i++) buffer.push(chunk(i * FRAME_US));
    expect(emitted).toHaveLength(0);
    buffer.push(chunk(7 * FRAME_US));
    expect(emitted).toHaveLength(8);
  });

  it('flush re-arms the alignment decision for the new timeline', () => {
    const { emitted, buffer, clock } = scheduled((ts) => 2000 + ts / 1000);
    buffer.push(chunk(0));
    buffer.flush();
    const before = emitted.length;

    clock.t = 1500;
    // Build the floor on the new timeline (60 ms); the oldest chunk's schedule
    // slot is 2200, so it is still held against the schedule, not the depth.
    buffer.push(chunk(10 * FRAME_US));
    buffer.push(chunk(11 * FRAME_US));
    buffer.push(chunk(12 * FRAME_US));
    expect(emitted).toHaveLength(before); // held again, against the schedule
    clock.t = 2200;
    buffer.tick();
    expect(emitted.length).toBeGreaterThan(before); // schedule due AND floor met
  });

  it('a deliberate alignment hold does not read as overflow', () => {
    // The hold is legitimately far deeper than the jitter target; the old
    // ceiling would have dropped most of it as backlog.
    const { emitted, buffer, clock } = scheduled((ts) => 1400 + ts / 1000);
    for (let i = 0; i < 20; i++) buffer.push(chunk(i * FRAME_US));
    clock.t = 1400;
    buffer.tick();
    expect(buffer.getStats().overflowDrops).toBe(0);
    expect(emitted).toHaveLength(20);
  });
});

describe('AudioJitterBuffer adaptive target', () => {
  it('seeds, clamps and slews inside the default profile', () => {
    const { buffer } = collecting();
    expect(buffer.getStats().targetMs).toBe(DEFAULT_AUDIO_PROFILE.seedMs);

    // First sample applies directly; huge jitter clamps at the profile max.
    buffer.updateTarget(5000, 0);
    expect(buffer.getStats().targetMs).toBe(DEFAULT_AUDIO_PROFILE.maxMs);

    // Downward moves are slew-limited (5 ms/s): one second can't collapse it.
    buffer.updateTarget(0, 1000);
    const afterOneSec = buffer.getStats().targetMs;
    expect(afterOneSec).toBeCloseTo(DEFAULT_AUDIO_PROFILE.maxMs - 5, 5);

    // And it never goes below the profile floor.
    for (let t = 2000; t <= 60_000; t += 1000) buffer.updateTarget(0, t);
    expect(buffer.getStats().targetMs).toBe(DEFAULT_AUDIO_PROFILE.minMs);
  });

  it('follows a live profile getter into the resilient envelope', () => {
    const emitted: AudioChunk[] = [];
    let resilient = false;
    const buffer = new AudioJitterBuffer(
      (c) => void emitted.push(c),
      () => (resilient ? RESILIENT_AUDIO_PROFILE : DEFAULT_AUDIO_PROFILE),
    );
    buffer.updateTarget(200, 0);
    // Clamped to the default ceiling while in the default profile.
    expect(buffer.getStats().targetMs).toBe(DEFAULT_AUDIO_PROFILE.maxMs);

    resilient = true;
    // Entering resilient mode re-seeds into the wider envelope rather than
    // carrying a value from the other profile.
    buffer.updateTarget(null, 1000);
    expect(buffer.getStats().targetMs).toBe(RESILIENT_AUDIO_PROFILE.seedMs);

    // And it can now grow far past the default ceiling.
    buffer.updateTarget(1500, 2000);
    expect(buffer.getStats().targetMs).toBeGreaterThan(DEFAULT_AUDIO_PROFILE.maxMs);
    expect(buffer.getStats().targetMs).toBeLessThanOrEqual(RESILIENT_AUDIO_PROFILE.maxMs);
  });

  it('a flush re-seeds the target on the active profile', () => {
    const { buffer } = collecting();
    buffer.updateTarget(5000, 0);
    expect(buffer.getStats().targetMs).toBe(DEFAULT_AUDIO_PROFILE.maxMs);
    buffer.flush();
    expect(buffer.getStats().targetMs).toBe(DEFAULT_AUDIO_PROFILE.seedMs);
  });
});

// The depth estimate is a *shadow* of the worklet's real queue, and it must
// not count audio the worklet never received (the AudioWorklet node still
// booting, or its port throwing). Phantom depth inflates bufferedMs past the
// overflow ceiling forever, so every further chunk spuriously
// overflow-drops — the crackle — and, once the sink stops draining, freezes
// there with no recovery — the silence.
describe('AudioJitterBuffer honest accounting', () => {
  it('does not count chunks the sink never received as buffered depth', () => {
    // A sink that is "ready" (so release proceeds) but rejects every chunk on
    // delivery — the worklet node vanished, or its port throws. emit signals
    // the drop by returning false.
    const buffer = new AudioJitterBuffer(() => false, DEFAULT_AUDIO_PROFILE, {
      now: () => 1000,
      schedule: () => null,
      sinkReady: () => true,
    });
    // Far more than a ceiling's worth: counting these would inflate queuedMs
    // past target+slack and start overflow-dropping. Nothing here
    // ever reached the worklet, so the honest depth is zero and nothing may be
    // reported as backlog.
    for (let i = 0; i < 200; i++) buffer.push(chunk(i * FRAME_US));
    expect(buffer.getStats().bufferedMs).toBe(0);
    expect(buffer.getStats().overflowDrops).toBe(0);
  });

  it('holds audio in priming until the sink can actually receive it', () => {
    const emitted: AudioChunk[] = [];
    let ready = false;
    const buffer = new AudioJitterBuffer((c) => void emitted.push(c), DEFAULT_AUDIO_PROFILE, {
      now: () => 1000,
      schedule: () => null,
      sinkReady: () => ready,
    });
    // The depth floor is met (3 × 20 ms ≥ 60 ms seed), but the worklet has not
    // booted: releasing now would hand the whole cushion to a null node and
    // lose it, leaving the worklet to starve at ~0 ms depth.
    for (let i = 0; i < 5; i++) buffer.push(chunk(i * FRAME_US));
    expect(emitted).toHaveLength(0);

    // Once the node exists, the held cushion is delivered in order and counts.
    ready = true;
    buffer.tick();
    expect(emitted.map((c) => c.timestampUs)).toEqual([
      0,
      FRAME_US,
      2 * FRAME_US,
      3 * FRAME_US,
      4 * FRAME_US,
    ]);
    expect(buffer.getStats().bufferedMs).toBeCloseTo(100, 5);
  });

  it('a mid-boot delivery drop leaves the depth honest, not inflated', () => {
    // The realistic boot race: the first chunks land while the node is still
    // coming up (dropped), then delivery succeeds. Only the delivered tail may
    // count toward depth.
    const emitted: AudioChunk[] = [];
    let delivering = false;
    const buffer = new AudioJitterBuffer(
      (c) => {
        if (!delivering) return false;
        emitted.push(c);
        return true;
      },
      DEFAULT_AUDIO_PROFILE,
      { now: () => 1000, schedule: () => null, sinkReady: () => true },
    );
    // Release fires (ready), but the sink drops these three on the floor.
    for (let i = 0; i < 3; i++) buffer.push(chunk(i * FRAME_US));
    expect(buffer.getStats().bufferedMs).toBe(0);
    // Now the worklet is live; the next two are the only real depth.
    delivering = true;
    buffer.push(chunk(3 * FRAME_US));
    buffer.push(chunk(4 * FRAME_US));
    expect(emitted).toHaveLength(2);
    expect(buffer.getStats().bufferedMs).toBeCloseTo(40, 5);
    expect(buffer.getStats().overflowDrops).toBe(0);
  });
});


// A loop between two policies that each look right alone: if an overflow drop
// does not advance nextExpectedUs, the run of dropped packets comes back as a
// hole, and the gap branch conceals that hole with exactly as much silence as
// was dropped — through emitChunk, so it re-adds the very depth the drop was
// meant to shed. Overflow-dropping then cannot lower the depth; it only
// converts audio into silence, at whatever rate keeps the estimate at the
// ceiling (seen on Safari as mostly-silent audio with zero network loss).
describe('AudioJitterBuffer overflow does not manufacture silence', () => {
  it('an overflow drop is a skip toward live, not a hole to conceal', () => {
    const { emitted, buffer, clock } = collecting();
    // Establish playback with the seed cushion (3 × 20 ms = 60 ms floor).
    let ts = 0;
    for (let i = 0; i < 3; i++, ts += FRAME_US) buffer.push(chunk(ts));
    expect(emitted).toHaveLength(3);

    // Backlog the sink past the ceiling without ever draining.
    let overflowed = 0;
    for (let i = 0; i < 60; i++, ts += FRAME_US) {
      if (buffer.push(chunk(ts)) === 'overflow') overflowed++;
    }
    expect(overflowed).toBeGreaterThan(5);

    // The sink drains; the next packet is contiguous with the *skipped* run,
    // not 'gap-filled'. Filling it is the latch: a silence chunk exactly as
    // long as the drops, putting the depth straight back over the ceiling.
    clock.t += 1000;
    buffer.noteDepth(0);
    const before = emitted.length;
    expect(buffer.push(chunk(ts))).toBe('accepted');
    expect(emitted).toHaveLength(before + 1);
    expect(emitted.slice(before).some(isSilence)).toBe(false);
    expect(buffer.getStats().gapsConcealed).toBe(0);
  });

  // The headline regression: a realistic producer/consumer loop with the
  // production shape (50 packets/s in, a worklet draining at 1×, ~4 Hz
  // playhead reports) and one arrival burst to push it over the ceiling. The
  // latch leaves ~25 % real audio; anything near that is the bug.
  it('recovers from an arrival burst instead of latching into silence', () => {
    const clock = { t: 0 };
    let workletMs = 0; // what the worklet actually holds
    let realMs = 0; // audio the speaker gets
    let silenceMs = 0; // audio the speaker doesn't
    const buffer = new AudioJitterBuffer(
      (c) => {
        const ms = (c.frameCount / c.sampleRate) * 1000;
        workletMs += ms;
        if (isSilence(c)) silenceMs += ms;
        else realMs += ms;
        return true;
      },
      DEFAULT_AUDIO_PROFILE,
      { now: () => clock.t },
    );

    let ts = 0;
    const push = () => {
      buffer.push(chunk(ts));
      ts += FRAME_US;
    };
    // Prime.
    for (let i = 0; i < 3; i++) push();
    // The trigger: a 300 ms arrival burst (jitter on the shared datagram
    // path). Every packet is contiguous, so none of it is late.
    for (let i = 0; i < 15; i++) push();

    // 6 s of steady state: one 20 ms packet per 20 ms, the worklet draining in
    // real time and reporting every 250 ms.
    let playedMs = 0;
    let dryQuanta = 0;
    let sinceReport = 0;
    let dropsAt2s = 0;
    for (let step = 0; step < 6000; step += 10) {
      clock.t += 10;
      const drained = Math.min(workletMs, 10);
      workletMs -= drained;
      playedMs += drained;
      if (drained < 10) dryQuanta++;
      if (step % 20 === 0) push();
      sinceReport += 10;
      if (sinceReport >= 250) {
        sinceReport = 0;
        buffer.noteDepth(workletMs);
        if (dryQuanta > 0) buffer.noteUnderrun(dryQuanta);
        playedMs = 0;
        dryQuanta = 0;
      }
      if (step === 2000) dropsAt2s = buffer.getStats().overflowDrops;
    }
    const dropsAtEnd = buffer.getStats().overflowDrops;

    // The speaker hears audio, not silence. The latch leaves ~12 % real, the
    // rest synthesized — audible as constant breakup.
    expect(realMs / (realMs + silenceMs)).toBeGreaterThan(0.99);
    // The burst is shed all the way back to the alignment depth, not merely to
    // just under the ceiling: parked at the ceiling, input rate == drain rate
    // keeps it there, dropping at the margin forever.
    const stats = buffer.getStats();
    expect(stats.bufferedMs).toBeLessThanOrEqual(stats.targetMs);
    // ...and once shed, the steady state costs nothing at all.
    expect(dropsAtEnd - dropsAt2s).toBe(0);
  });

  it('takes the sink\'s reported depth as authoritative, not its own estimate', () => {
    const { buffer, clock } = collecting();
    let ts = 0;
    for (let i = 0; i < 3; i++, ts += FRAME_US) buffer.push(chunk(ts));
    // The estimate drifts above the truth — a *shadow* of the worklet's
    // queue diverging from it, which a shadow can never notice on its own.
    for (let i = 0; i < 12; i++, ts += FRAME_US) buffer.push(chunk(ts));
    expect(buffer.getStats().bufferedMs).toBeGreaterThan(200);

    // The worklet says what it actually holds. That ends the argument.
    clock.t += 250;
    buffer.noteDepth(45);
    expect(buffer.getStats().bufferedMs).toBeCloseTo(45, 5);

    // And a dry report re-primes, rebuilding the cushion rather than playing
    // on at zero depth.
    clock.t += 250;
    buffer.noteDepth(0);
    buffer.noteUnderrun(4);
    expect(buffer.getStats().bufferedMs).toBe(0);
  });

  it('ignores a non-finite depth report instead of poisoning the estimate', () => {
    // Every depth comparison is a `>` or `>=`, and every one of them is false
    // against NaN: the ceiling would never shed, and — worse — the priming
    // gate's `bufferedMs() >= targetMs` would never open, so audio would go
    // permanently silent. A malformed report (a worklet/sink version skew is
    // the realistic source) must be no information, not bad information.
    const { emitted, buffer } = collecting();
    for (let i = 0; i < 3; i++) buffer.push(chunk(i * FRAME_US));
    const healthy = buffer.getStats().bufferedMs;

    buffer.noteDepth(Number.NaN);
    expect(buffer.getStats().bufferedMs).toBeCloseTo(healthy, 5);

    // And the pipeline keeps running rather than wedging.
    const before = emitted.length;
    buffer.push(chunk(3 * FRAME_US));
    expect(emitted).toHaveLength(before + 1);
  });

  it('does not re-prime when the worklet refilled before its report landed', () => {
    // The underrun happened inside the window, but the queue recovered by the
    // time the report was generated: re-priming here would pay a second
    // silence for a gap that had already closed.
    const { emitted, buffer } = collecting();
    for (let i = 0; i < 3; i++) buffer.push(chunk(i * FRAME_US));
    const before = emitted.length;
    buffer.noteDepth(40);
    buffer.noteUnderrun(2);
    buffer.push(chunk(3 * FRAME_US));
    expect(emitted).toHaveLength(before + 1); // straight through, still aligned
  });
});

// The other half of the latch: an estimate only credited down on the
// worklet's ~4 Hz playhead report over-reads by up to a full report interval
// (250 ms) while OVERFLOW_SLACK_MS is 200 ms. Evaluating the ceiling against
// it, a perfectly healthy real-time producer clears the ceiling near the end
// of every report window and drops a slice of audio, 4×/s, forever.
describe('AudioJitterBuffer depth estimate between playhead reports', () => {
  it('does not overflow-drop a real-time producer feeding a real-time sink', () => {
    const { buffer, clock } = collecting();
    let ts = 0;
    for (let i = 0; i < 3; i++, ts += FRAME_US) buffer.push(chunk(ts));

    // 4 s of exact balance: 20 ms in per 20 ms, drained at 1×, reported at 4 Hz.
    let sinceReport = 0;
    let workletMs = 60; // the cushion the release handed it
    for (let step = 0; step < 4000; step += 20) {
      clock.t += 20;
      workletMs = Math.max(0, workletMs - 20); // drained in real time
      buffer.push(chunk(ts));
      workletMs += 20;
      ts += FRAME_US;
      sinceReport += 20;
      if (sinceReport >= 250) {
        buffer.noteDepth(workletMs);
        sinceReport = 0;
      }
    }
    expect(buffer.getStats().overflowDrops).toBe(0);
    expect(buffer.getStats().gapsConcealed).toBe(0);
  });
});

// The lead budget: concealment silence exists to keep audio from running
// *ahead* of the video it was aligned to at playback start. Below the budget
// that lead is inaudible and the av-sync rate trim absorbs it; paying for it in
// synthesized silence is the worse trade.
describe('AudioJitterBuffer gap lead budget', () => {
  it('skips a small hole instead of concealing it', () => {
    const { emitted, buffer } = collecting();
    for (let i = 0; i < 3; i++) buffer.push(chunk(i * FRAME_US));
    const before = emitted.length;

    // A 40 ms hole: two packets lost. Skipping puts audio 40 ms ahead — under
    // the budget, so no silence is synthesized.
    expect(buffer.push(chunk(5 * FRAME_US))).toBe('accepted');
    expect(emitted).toHaveLength(before + 1);
    expect(emitted.slice(before).some(isSilence)).toBe(false);
    expect(buffer.getStats().gapsConcealed).toBe(0);
    expect(buffer.getStats().gapsSkipped).toBe(1);
  });

  it('conceals once the skipped lead accumulates past the budget', () => {
    const { emitted, buffer } = collecting();
    let ts = 0;
    for (let i = 0; i < 3; i++, ts += FRAME_US) buffer.push(chunk(ts));

    // Three 40 ms holes: 40, 80, then 120 ms of accumulated lead. Only the
    // third crosses the budget, and it pays back the *whole* accrued lead so
    // the timeline is exactly restored rather than half-corrected.
    let concealed = 0;
    for (let i = 0; i < 3; i++) {
      ts += 2 * FRAME_US; // two packets lost
      buffer.push(chunk(ts));
      ts += FRAME_US;
      concealed = buffer.getStats().gapsConcealed;
      if (i < 2) expect(concealed).toBe(0);
    }
    expect(concealed).toBe(1);
    expect(buffer.getStats().gapsSkipped).toBe(2);
    const silence = emitted.filter(isSilence);
    expect(silence).toHaveLength(1);
    expect((silence[0].frameCount / SAMPLE_RATE) * 1000).toBeCloseTo(120, 5);
  });

  it('a flush forgets the accrued lead with the timeline it belonged to', () => {
    const { emitted, buffer } = collecting();
    for (let i = 0; i < 3; i++) buffer.push(chunk(i * FRAME_US));
    buffer.push(chunk(5 * FRAME_US)); // 40 ms skipped
    buffer.flush();

    // New timeline: the old lead must not push the first hole here over the
    // budget, or a reconnect would open with silence it doesn't owe.
    let ts = 1_000_000;
    for (let i = 0; i < 3; i++, ts += FRAME_US) buffer.push(chunk(ts));
    const before = emitted.length;
    ts += 2 * FRAME_US;
    buffer.push(chunk(ts));
    expect(emitted.slice(before).some(isSilence)).toBe(false);
  });
});

// Deep buffer. In deep mode the video playhead sits getDvrBufferMs() (`B`) behind
// live while audio still arrives ~live (audio is NOT in the relay ring), so
// the audio buffer must hold the full `B` depth or audio plays ~B ahead of its
// video (video is the master clock, and alignment is a start-time decision
// that buffering can never undo). The audio depth ceiling AND the
// alignment-hold cap must both exceed `B`; the resilient profile (seed 500,
// max 2000) and MAX_ALIGNMENT_HOLD_MS (3000) satisfy neither at B ≥ 3000.
describe('AudioJitterBuffer deep-buffer alignment', () => {
  it('audioProfileForDeliveryMode gives Deep buffer a floor at B, not the resilient 500 ms', () => {
    const B = getDvrBufferMs();
    const deep = audioProfileForDeliveryMode('deep');
    // The depth floor (seed/min) must equal the video offset, else audio locks
    // in ~B−500 ms ahead of video and the rate trim (±0.4 %) can never close it.
    expect(deep.seedMs).toBe(B);
    expect(deep.minMs).toBe(B);
    expect(deep.maxMs).toBeGreaterThanOrEqual(B);
    // And the other two points on the axis are unchanged — in particular
    // live-edge must NOT inherit the resilient floor (a three-valued mode read
    // as a boolean is always truthy).
    expect(audioProfileForDeliveryMode('resilient')).toBe(RESILIENT_AUDIO_PROFILE);
    expect(audioProfileForDeliveryMode('live')).toBe(DEFAULT_AUDIO_PROFILE);
  });

  it('holds audio to the deep floor when the video schedule has not arrived yet', () => {
    // The realistic startup race: the schedule reaches the sink only on the
    // ~2 Hz stats tick, the worklet often boots faster, and audio arrives ahead
    // of video — so the first release is gated by the depth floor alone. It must
    // be B, not 500 ms.
    const emitted: AudioChunk[] = [];
    const B = getDvrBufferMs();
    const buffer = new AudioJitterBuffer((c) => void emitted.push(c), getDvrAudioProfile(), {
      now: () => 1000,
      schedule: () => null,
    });
    // 500 ms — the resilient floor — must NOT be enough to start playback.
    for (let i = 0; i * 20 < 500; i++) buffer.push(chunk(i * FRAME_US));
    expect(emitted).toHaveLength(0);
    // Fill up to (but not across) B: still holding, no shedding.
    const chunksUnderB = Math.ceil(B / 20) - 1; // last count with < B ms of audio
    for (let i = 25; i < chunksUnderB; i++) buffer.push(chunk(i * FRAME_US));
    expect(emitted).toHaveLength(0);
    // The chunk that reaches B releases the whole cushion, establishing a ~B
    // sink depth — the cushion the resilient floor could never build.
    buffer.push(chunk(chunksUnderB * FRAME_US));
    expect(emitted.length).toBeGreaterThan(0);
    expect(buffer.getStats().bufferedMs).toBeGreaterThanOrEqual(B);
    expect(buffer.getStats().overflowDrops).toBe(0);
  });

  it('does not release before a deep schedule is due, even when B exceeds the old 3000 cap', () => {
    // B = 5000 > MAX_ALIGNMENT_HOLD_MS (3000) and its priming ceiling. With a
    // flat cap the buffer sheds/escapes at ~3000 ms and audio ends up ~2 s
    // ahead of a 5 s-delayed video. The cap must track the profile.
    const B = 5000;
    const deepProfile = { seedMs: B, minMs: B, maxMs: B };
    const emitted: AudioChunk[] = [];
    const clock = { t: 1000 };
    // Video for timestamp T presents at 1000 + B + T/1000 (B behind live).
    const buffer = new AudioJitterBuffer((c) => void emitted.push(c), deepProfile, {
      now: () => clock.t,
      schedule: () => (ts: number) => 1000 + B + ts / 1000,
    });
    // Feed audio in real time. It must stay held the whole way to the schedule.
    for (let i = 0; clock.t < 1000 + B; i++) {
      buffer.push(chunk(i * FRAME_US));
      clock.t = 1000 + i * 20;
      if (clock.t < 1000 + B - 40) {
        expect(emitted).toHaveLength(0);
        expect(buffer.getStats().overflowDrops).toBe(0);
      }
    }
    // Once due, it releases with a hold ≈ B — aligned with the video playhead.
    clock.t = 1000 + B;
    buffer.tick();
    expect(emitted.length).toBeGreaterThan(0);
    expect(buffer.getStats().alignmentHoldMs).toBeGreaterThanOrEqual(B - 100);
    expect(buffer.getStats().overflowDrops).toBe(0);
  });

  it('keeps the video-schedule alignment through worklet underruns during the hold', () => {
    // The connected AudioWorklet pulls a quantum every ~2.67 ms, so during the
    // multi-second deep hold it reports a continuous run of dry underruns while
    // we DELIBERATELY hold the cushion. Those are expected pre-roll silence, not
    // a dry-after-playback event: they must not re-prime or otherwise disturb
    // the hold, which is aligned to the video playhead rather than to the
    // depth floor (anchored to audio arrival) — releasing on depth instead is
    // audible as audio drifting off video by ~the output-latency lead.
    const emitted: AudioChunk[] = [];
    const clock = { t: 1000 };
    // Schedule due LATER than the depth floor would release, so a lost
    // schedule alignment is observable: depth is ready at 3000 ms of audio but
    // the video frame is not due until t = 6000.
    const buffer = new AudioJitterBuffer((c) => void emitted.push(c), getDvrAudioProfile(), {
      now: () => clock.t,
      schedule: () => (ts: number) => 6000 + ts / 1000,
    });
    // Prime past the depth floor but under the hold cap (max(3000,3000+1000)=
    // 4000 ms), so a depth-floor release would be observable while the escape
    // cap is not yet in play: 175 chunks = 3500 ms.
    for (let i = 0; i < 175; i++) buffer.push(chunk(i * FRAME_US));
    expect(emitted).toHaveLength(0); // holding on the schedule, not depth
    buffer.noteDepth(0);
    buffer.noteUnderrun(500);
    buffer.tick();
    // Still holding: the schedule is not due, and the underruns must not have
    // forced a depth-floor release.
    expect(emitted).toHaveLength(0);
    // Pre-release underruns are expected pre-roll, not a defect — not counted.
    expect(buffer.getStats().underruns).toBe(0);
    // The schedule, not the depth floor, still governs the release.
    clock.t = 6000;
    buffer.tick();
    expect(emitted.length).toBeGreaterThan(0);
  });

  it('honours the output-latency lead under a schedule instead of gating on the full deep depth', () => {
    // The schedule already subtracts the sink's output latency (dueAt =
    // present − lead) so audio is HEARD when the frame is shown. But the depth
    // gate needs targetMs (= B in deep mode) buffered, and audio arrives ~real
    // time, so it is only met at arrival + B — LEAD ms AFTER the schedule wanted
    // the release. Requiring the full depth on top of the schedule defeats the
    // lead: audio releases late and plays output-latency behind video. Under a
    // schedule the depth check must be only a small anti-starvation cushion.
    const emitted: AudioChunk[] = [];
    const clock = { t: 1000 };
    const B = 3000;
    const LEAD = 200; // exaggerated output latency, to make the lead observable
    // First chunk arrives at t=1000 (arrival baseline 1000), video offset B, so
    // the frame for ts is shown at ts/1000 + 1000 + B; the sink asks to be
    // released LEAD ms early.
    const buffer = new AudioJitterBuffer((c) => void emitted.push(c), { seedMs: B, minMs: B, maxMs: B }, {
      now: () => clock.t,
      schedule: () => (ts: number) => ts / 1000 + 1000 + B - LEAD,
    });
    // Feed audio in real time until it releases.
    for (let i = 0; emitted.length === 0 && i < 400; i++) {
      clock.t = 1000 + i * 20;
      buffer.push(chunk(i * FRAME_US));
    }
    expect(emitted.length).toBeGreaterThan(0);
    // Released at the lead-compensated schedule (dueAt(T0) = 1000 + B − LEAD),
    // NOT LEAD ms later when the full B depth would finally be buffered.
    expect(clock.t).toBeLessThanOrEqual(1000 + B - LEAD + 40);
    const hold = buffer.getStats().alignmentHoldMs!;
    expect(hold).toBeLessThan(B - LEAD / 2); // clearly short of the full B
    expect(hold).toBeGreaterThan(B - LEAD - 100); // ≈ B − LEAD
  });
});

// The audio floor must match the video one, which is read from the runtime
// config when used (see playout.test.ts). A floor frozen at import time would
// put audio and video at different depths whenever the config arrives later.
describe('Deep buffer audio floor follows the runtime config', () => {
  const scope = globalThis as { __GAWK_CONFIG__?: unknown };

  it('takes dvrBufferMs from the config read at use, not at import', () => {
    scope.__GAWK_CONFIG__ = { dvrBufferMs: 4000 };
    try {
      const deep = audioProfileForDeliveryMode('deep');
      expect(deep.seedMs).toBe(4000);
      expect(deep.minMs).toBe(4000);
      expect(deep.maxMs).toBeGreaterThanOrEqual(4000);
      expect(audioProfileForDeliveryMode('deep')).toBe(deep);
    } finally {
      delete scope.__GAWK_CONFIG__;
    }
  });
});
