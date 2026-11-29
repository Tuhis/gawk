#!/usr/bin/env node
// R89 CM0 (docs/93 §9.1): the synthetic camera the measurement scripts feed
// Chromium through --use-file-for-fake-video-capture.
//
// A 1280×720, 30 fps Y4M clip of 256 frames (8.5 s, looped by Chromium).
// The picture is ffmpeg's moving testsrc2 pattern; across its middle every
// frame carries its own number, 0–255, as eight black or white squares
// (most significant bit on the left). hooks.js reads the number back from a
// VideoFrame on the publisher (at encode) and on the viewer (at draw), which
// is how one frame is followed through the relay.
//
// The band: centred, half the picture's width, eight cells each 1/16 of the
// width wide and as high as they are wide. Chroma is neutral inside it, so
// the red channel hooks.js samples is the luma.
//
//   node e2e/measure/make-camera.mjs [out.y4m]
//
// Default output: e2e/out-measure/camera-720p30.y4m (about 350 MB; ignored by
// git). Needs ffmpeg on PATH.

import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(process.argv[2] ?? join(HERE, '..', 'out-measure', 'camera-720p30.y4m'));
const W = 1280;
const H = 720;
const FRAMES = 256;
const FRAME_BYTES = (W * H * 3) / 2;
mkdirSync(dirname(OUT), { recursive: true });

const src = spawn('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${W}x${H}:rate=30`, '-frames:v', String(FRAMES), '-pix_fmt', 'yuv420p', '-f', 'rawvideo', '-'], {
  stdio: ['ignore', 'pipe', 'inherit'],
});
const sink = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${W}x${H}`, '-r', '30', '-i', '-', '-f', 'yuv4mpegpipe', OUT], {
  stdio: ['pipe', 'inherit', 'inherit'],
});

const cell = W / 16;
const x0 = W / 4;
const y0 = H / 2 - cell / 2;
function stamp(frame, n) {
  for (let bit = 0; bit < 8; bit++) {
    const on = (n >> (7 - bit)) & 1;
    const Y = on ? 235 : 16;
    for (let y = y0; y < y0 + cell; y++) frame.fill(Y, y * W + x0 + bit * cell, y * W + x0 + (bit + 1) * cell);
  }
  // Neutral chroma over the whole band.
  const uOff = W * H;
  const vOff = uOff + (W / 2) * (H / 2);
  for (let y = y0 / 2; y < (y0 + cell) / 2; y++) {
    frame.fill(128, uOff + y * (W / 2) + x0 / 2, uOff + y * (W / 2) + (x0 + 8 * cell) / 2);
    frame.fill(128, vOff + y * (W / 2) + x0 / 2, vOff + y * (W / 2) + (x0 + 8 * cell) / 2);
  }
}

let pending = Buffer.alloc(0);
let n = 0;
src.stdout.on('data', (chunk) => {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= FRAME_BYTES) {
    const frame = Buffer.from(pending.subarray(0, FRAME_BYTES));
    pending = pending.subarray(FRAME_BYTES);
    stamp(frame, n++);
    if (!sink.stdin.write(frame)) {
      src.stdout.pause();
      sink.stdin.once('drain', () => src.stdout.resume());
    }
  }
});
src.on('exit', (code) => {
  if (code !== 0) process.exit(code ?? 1);
  sink.stdin.end();
});
sink.on('exit', (code) => {
  if (code !== 0 || n !== FRAMES) {
    console.error(`make-camera: ffmpeg exited ${code}, ${n} frames`);
    process.exit(1);
  }
  console.log(`make-camera: ${FRAMES} frames → ${OUT}`);
});
