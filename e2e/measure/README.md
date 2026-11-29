# CM0 measurement passes (R89)

The measurement spike of [docs/93](../../docs/93-room-cameras.md) §9.1, as
far as headless Chromium on one host can run it. The results, what each
number is evidence for and what it is not, are in docs/93 §11.0.

**A manual tool.** Nothing here runs in CI, and nothing here asserts: each
pass writes down what it saw.

## Run

From the repository root:

```sh
mkdir -p e2e/bin
(cd gawk-server && go build -o ../e2e/bin/ ./cmd/gawk-server)
(cd gawk-app && npm ci && npm run build)
(cd e2e && npm ci)
node e2e/measure/make-camera.mjs          # the synthetic camera, once
node e2e/measure/cm0.mjs latency       --runs 5 --hold 30
node e2e/measure/cm0.mjs two-encoders  --runs 3 --hold 20
node e2e/measure/cm0.mjs faces         --runs 3 --hold 30
node e2e/measure/cm0.mjs wt-limit      --max 256
```

Run the passes one at a time and stop any other `vite preview` from the same
checkout first (`docs/gotchas.md`). Each pass starts its own relay
(`-rooms -room-cameras`, a static camera room), its own `vite preview` of
`gawk-app/dist` and its own browsers, and stops them all when it ends.

Environment: `GAWK_E2E_CHROME` (the Chromium binary; without it the newest
Playwright Chromium in `~/.cache/ms-playwright`), `GAWK_E2E_RELAY_PORT`
(default 4933), `GAWK_E2E_OPS_PORT` (2912), `GAWK_E2E_PREVIEW_PORT` (4193),
`GAWK_E2E_OUT_DIR` (default `e2e/out-measure`, ignored by git),
`CM0_CAMERA_FILE` (default `<out>/camera-720p30.y4m`), `CM0_FACES` (the
camera counts of the `faces` pass, default `0,1,4,8`).

## Files

| File | What |
|---|---|
| `make-camera.mjs` | Writes a 1280×720 30 fps Y4M clip of 256 frames (ffmpeg's `testsrc2` pattern). Every frame carries its number, 0–255, as eight black or white squares across its middle. Chromium plays it as the camera (`--use-file-for-fake-video-capture`). |
| `hooks.js` | Loaded into every page (an init script) and every worker (prepended to the built worker scripts by a route) before the app's code. Wraps `WebTransport`, `VideoEncoder`, `VideoDecoder`, `getUserMedia`/`getDisplayMedia` and 2D `drawImage` and records when they were called and what went through them, per wall-clock second. Changes nothing the app does. With `__cm0cfg.g2g` it reads the synthetic frame number from every frame handed to an encoder and from every decoded frame drawn; that readback costs main-thread time, so only the `latency` pass turns it on. |
| `cm0.mjs` | The passes. |

## The passes

Each writes `<out>/<pass>-<time>.json` (the per-run records) and prints one
line per run.

| Pass | Browsers | Produces |
|---|---|---|
| `latency` | A publisher (page reports itself hidden, so it watches nothing) and a viewer, each its own Chromium, in a static camera room | Per camera toggle: click → first face drawn on the viewer, with the steps between (capture, publish session ready, first encoded chunk, viewer dial, viewer session ready, first decoded frame). Per frame: the publisher's `encode()` of synthetic frame *n* → the viewer's `drawImage` of *n*, and decode → draw. The camera encoder's config and what it produced (fps, kbit/s, keyframes, encode() → output latency). |
| `two-encoders` | One tab, live on Chromium's fake screen, in a room it created with cameras | Alternating windows with its camera off and on: per encoder, frame rate, output rate, bitrate, encode queue depth (mean, max) and encode() → output latency (mean, max); the browser's CPU, long tasks and rAF rate. |
| `faces` | A streamer (fake screen, watching nothing), *N* camera publishers (one Chromium, contexts set to What to show → None), one viewer | For N = 0, 1, 4, 8 cameras, windows of `--hold` seconds: the viewer browser's CPU by process type, each face's draw rate, the stream's decode rate on the viewer against the streamer's encode rate, long tasks, rAF rate; the relay process's CPU. |
| `wt-limit` | One page | Opens WebTransport sessions to the relay's `/echo` one after another until one fails or `--max` is reached; how many were ready, and the time each took. |

## What these numbers are not

They come from software encode and decode (no GPU), a synthetic picture
that is mostly flat colour, loopback networking and a headless compositor,
on a host whose other processes are not controlled. `encode() → draw` starts
after capture and the preprocessor and ends before compositing and the
screen, so it is not glass to glass. None of it says anything about
Firefox, Safari, a phone, a real camera, a real network or voice. docs/93
§11.0 says, row by row, what was not measured and who measures it.

Two traps in the records themselves. CPU is read from `/proc` at the start
and end of a window, per Chromium process type; a process that exits inside
the window (the capture service when a camera stops) takes its CPU with it,
so a type can come out negative and the total low. And `encode()` →
output latency in the `latency` pass includes the frame-number readback
(about 7 ms): use the `two-encoders` pass for encode cost.
