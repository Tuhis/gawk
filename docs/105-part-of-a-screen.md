# R102 — Share part of a screen

**Status**: designed 2026-12-23. The owner answered §3 on 2026-12-24 and
put the web version ahead of PA0's measurements: PA1 and PA2 are built
(§5.1, *As built*), the hardware checks are open, PA3–PA7 not started.
Chunk prefix `PA` (PArt of a screen).

**Scope**: a broadcaster draws a rectangle and shares only that, in the web
app and in the Windows, macOS and Linux broadcasters. No change to the
relay, the wire, any viewer, the mobile apps, OBS ingest or the audio
paths.

**Builds on**: [docs/08](08-resolution-framerate-picker.md) (the quality
ladder), [docs/38](38-windows-native-broadcaster.md) D11 (aspect-preserving
fit), [docs/64](64-desktop-ux-pass-2.md) D8 (restart on the same code) and
[docs/65](65-source-preview.md) (the source preview).

## 1. Why

- **Ultrawide screens.** Under the 1080p setting a 5120×1440 desktop is
  sent as 1920×540. A 2560×1440 area of it is sent as 1920×1080: every
  letter is twice as wide and twice as high for the viewer. On a phone the
  32:9 picture is a thin strip.
- **Hiding things.** A game's chat or minimap, the taskbar, notifications.
- **Two applications side by side**, which a window share can't show.

It adds little for one game on a 16:9 screen. A window share is better
there: it follows the window, and nothing can cover it.

### What others have (checked 2026-12-23)

| Product | Part of a screen |
|---|---|
| Zoom | [Yes](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0060596): "Portion of Screen", shown by a green border |
| Webex | [Yes](https://help.webex.com/en-us/article/ngexff8/Webex-App-%7C-Share-only-a-portion-of-your-screen): "Portion of screen", movable and resizable while sharing |
| Discord | No native option found. [Requested](https://support.discord.com/hc/en-us/community/posts/4411712615319-Crop-Video-Sharing-Feature-Request) [repeatedly](https://support.discord.com/hc/it/community/posts/360042747791-Sharing-only-a-portion-of-the-screen); [cropcast](https://github.com/lumi-fiona/cropcast) installs a virtual monitor driver to do it |
| Teams, Google Meet | No native option found; third-party helpers ([Region to Share](https://apps.microsoft.com/detail/9n4066w2r5q4), [RegionMirror](https://regionmirror.com/)) |

So product copy must not say that nobody else has it.

## 2. What "done" means

| Goal | Verified by |
|---|---|
| A broadcaster can pick a screen, draw an area and go live, and viewers see the area and nothing else | PA2 browser e2e; PA4–PA6 manual on each platform |
| No pixel from outside the area is ever encoded: not before the area is drawn, not while it is edited, not after a display change | PA1 and PA3 unit tests; PA2 e2e with a colour-coded source; PA4–PA6 for display changes |
| The area is sharper than the whole screen at the same quality setting: a 2560×1440 area of a 5120×1440 source under 1080p is sent as 1920×1080, taken from unscaled pixels | PA1 tests on constraints and sizes; PA0 measurement |
| The area can be moved and resized while live, on the same code, without a new picker | PA2, PA4–PA6 |
| Every picture of "what viewers see" (Ready, Live, own room tile) shows the area only | PA2 and PA4–PA6 tests |
| With no area set, nothing changes: same frames, same zero-copy paths, same encoder sizes | Existing suites unchanged; PA1 and PA3 passthrough tests |
| Diagnostics never carry an area's position, and its size only as the encoded size every broadcast already reports | PA2 test on the report |

## 3. Questions for the owner (answered 2026-12-24)

All as recommended except OD6.

| # | Question | Decision |
|---|---|---|
| OD1 | Which platform first? | **Web.** The smallest change, needs no install, and shows whether people use it. The cost: its first impression is drawing on a preview in the page, not on the desktop. Windows is next, and is the version to promote. If the launch moment matters more, swap PA1–PA2 with PA3–PA4; neither depends on the other. |
| OD2 | What is it called? | **"Part of a screen"** where you choose, **"area"** for the rectangle ("Change area", "Last area"). |
| OD3 | What do viewers see while the area is being changed? | **The last picture, for the whole edit**: from opening the editor until **Share this area** or Cancel (D5). The sound carries on. Sending the old area until the first drag would look livelier, but on the desktop viewers would see the editor itself. |
| OD4 | Can a window be cropped too? | **Not in the first version.** A resized window needs different rules (§8), and a browser can't tell us reliably that a window was picked. |
| OD5 | Is the last area remembered? | **Yes, on the device, offered and never applied by itself** (D8). |
| OD6 | A frame on the desktop while live? | **On by default on Windows and macOS, with a setting to hide it** (D6). The recommendation was to show it always. |

## 4. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **An area is a crop of a picked screen, applied on the broadcaster's machine before encoding.** The relay, the wire and viewers see an ordinary stream of that size. The capture API still grants the whole screen, so the browser's or system's own indicator says "sharing your screen". | Nothing downstream has to know. Rooms, layouts, screening and the DVR ring work on what was encoded. |
| D2 | **Stored as fractions of the source (0–1), turned into pixels per frame from the frame in hand.** Stored as left, top, width and height. Width and height are rounded to even pixels on their own; then left and top are rounded to even and moved inside the source. So an area has the same pixel size wherever it is moved. "The area" everywhere in this document is the rounded rectangle, at most a pixel off what was drawn, and the editor draws the rounded one. | The same area holds when the capture is delivered at another scale, and the project rule is to trust the frame, not metadata. Even pixels are required, not a preference: Chromium refuses an odd offset on a 4:2:0 frame (§5.1). |
| D3 | **Crop first, then scale.** The quality setting, the auto ladder, the encoder probe and the desktop's fit all take the area's size as the source size, **in pixels of the captured frame**, never in display points or compositor units. | Otherwise the setting shrinks the desktop and the area is cut from the shrunken picture, which loses the sharpness this exists for. |
| D4 | **Nothing is encoded until an area is confirmed, and an invalid area means nothing is sent.** When an area was asked for, the pipeline starts held. If the source's aspect ratio changes, the display goes away, or the area can't be resolved, it goes back to held and asks for a new area. **There is no path from "area" to "whole screen" except the broadcaster choosing it.** An aspect change under 1 % is rounding, not a change. A same-aspect resolution change (1440p to 1080p) keeps the area. One exception: on the web an unplugged display ends the track, and the broadcast stops as it does today. | A crop that falls back to the full screen is a leak. The relay keeps the last keyframe and a few seconds of DVR, so a leak can't be recalled. |
| D5 | **Opening the editor holds the stream, and only Share this area applies anything.** Held means no video frames go to the encoder. The session, the code and the sound carry on. Viewers keep the last picture, and a new viewer gets the cached keyframe, which is of the old area. Dragging inside the editor changes nothing but the editor. **Share this area** applies the new area; **Cancel** resumes the old source and area **if they still pass D4's check**. If they don't (D4 opened the editor), the stream stays held and the page offers a new area, the whole screen or End. **When the stream resumes, a keyframe is sent at once, without waiting for the screen to change**: on a still screen no new frame may come, and viewers and joiners would stay on the old area, which may have been moved to hide something. It must be a picture from after the editor closed. §5 says where it comes from. | To a viewer this is a still screen, which the pipeline already handles: capture is damage-driven, and the viewer's stall watchdog doesn't treat a still picture as a fault (`viewer.test.ts`). One hold for the whole edit keeps the editor out of the picture and makes Cancel mean something. |
| D6 | **On Windows and macOS a thin frame stays on the desktop around the area, drawn outside it** with a 2-pixel gap, click-through, never focused. A side with no room (the area touches the screen's edge) is left out, never moved inward. | Outside the area it can't be captured, so no exclusion API is needed. On macOS none is dependable: developers report `NSWindow.sharingType = .none` [ignored by ScreenCaptureKit since 15.4](https://developer.apple.com/forums/thread/792152). The gap keeps the scaler from blending the frame into the edge pixels. It shows by default; a setting hides it (OD6), and the Sharing row still says what is shared. |
| D7 | **A move keeps the encoder; a new size replaces it.** On the web a changed frame size already re-creates the encoder. On Windows and macOS a move restarts only the capture (§5.2); on Linux the encoder is part of that pipeline, so it is rebuilt at the same size; a new size is docs/64 D8's restart on the same code, which interrupts the sound briefly. Both happen once, on **Share this area**. | The desktop encoders' size is fixed for the session, and black bars around a chosen area would look like a bug. |
| D8 | **The last area is remembered per source shape, on the device** (`localStorage` on the web, the config file on the desktop), and offered as **Last area** in the editor. It is never applied without a click. R101's policy lists on-device storage and gains this item. | People reuse one spot. Applying it silently on a rearranged desktop would share the wrong thing. |
| D9 | **Limits.** The smallest area is 320×180 source pixels. Snapping: 16:9, the source's edges, halves and thirds; Alt turns it off. An area covering the whole source is still an area (D4 applies). | Small enough for a widget, large enough for every hardware encoder's minimum. |
| D10 | **Sound is not cropped, and the editor says so in one line.** Where the platform can choose whose sound is sent, that row is unchanged. A share of a screen has the screen's sound rules. | There is no sound "of an area". Silence about it would surprise someone who shares half a screen to hide the other half. |
| D11 | **Diagnostics carry one boolean: an area was used.** Never its position. Its size shows only through the encoded size every broadcast already reports, which equals the area's when nothing is scaled; viewers see that size anyway. | Enough for OD1's question. |

## 5. Design per platform

### 5.1 Web

**Crop.** `FramePreprocessor.process` (`gawk-app/src/media/preprocess.ts`)
gains an area. Order: fps gate, crop, orientation and scale. With no scaling
needed, the crop is `new VideoFrame(frame, { visibleRect, displayWidth,
displayHeight })`, which copies nothing. When scaling is needed the existing
canvas draw takes a source rectangle, so it costs what scaling costs today.
Browsers where the zero-copy crop isn't trusted use the canvas for both.
(As built, that is every browser unless its test switch is on; see *As built*.)

Measured 2026-12-23 in Chromium 161 headless on Linux, with **software**
encoders: a 1920×1080 crop out of 3440×1440 was encoded, decoded and
compared at its corners and edges. H.264 High, VP9 and VP8 all returned
exactly the area, from RGB and from I420 frames, and by canvas. An odd
offset on I420 throws ("x is not sample-aligned in plane 1"); on RGB it
works. Hardware encoders are PA0.

**Capture size.** Two caps apply today before any crop could, and both are
lifted while an area is set:

- `syncCaptureConstraints` (`transport/broadcaster.ts`) asks the browser to
  deliver no more than the quality setting's width.
- `DEFAULT_CAPTURE_CONFIG.width` caps the request at **3840**, so a
  5120-pixel desktop is already shrunk by a quarter at the native setting.

PA0 checks whether `applyConstraints` can go above the width first asked
for, or whether the picker request itself must ask for more. Frame rate
constraints stay.

**The first frame after an edit** (D5). The editor closes first, and the
first frame captured after it has gone from the page is the one sent, as a
keyframe. Arrival time doesn't show that: the capture loop stamps frames as
they arrive, and one captured before the close can arrive after it. So
frames are skipped until a margin after the page has painted without the
editor. PA0 measures the margin and sets it above the longest
capture-to-arrival delay seen. A frame from before could show the editor, with the whole screen
in its preview, when gawk's page is inside the area. On a still screen no
such frame may come, so while an area is set the pipeline keeps the newest
captured frame, uncropped. If nothing arrives within 250 ms after the margin, the kept frame
is sent: closing the editor would have changed the screen if the editor had
been on it. The kept frame skips the fps gate, which would reject a frame it
has already accepted, and is stamped with the current time: viewers use
timestamps for display timing and latency, and it may be minutes old. The
same holds for Cancel and for the first **Go live**. Keeping it costs one
frame of the capture's pool; PA0 checks that Chrome's delivery doesn't stall
on it, and how soon a frame follows a change of the page. It never leaves
the pipeline and is closed on stop.

**Ladder.** `updateAutoLadder` and `maybeRefineMatrix` get the area's size
(D3). `maybeRefineMatrix` only ever refines upward, which stays right: a
smaller area never lowers what the hardware was found to manage.

**Worker path.** The area crosses as one more message beside `setLadder`,
and as a field of `capture`, so the worker never sees a frame without
knowing whether an area is wanted (D4). Constraints go to the worker's
clone of the track; the page keeps the original for the preview.

**Flow.** **Start a stream** is unchanged. A **Part of a screen** choice
beside it opens the same browser picker inside the same click, then the
editor over the live picture of the pick, then **Go live**. The connection
is dialled on the click as now. The pipeline gets the picked stream at the
pick and starts held (D4), so it already has a kept frame on **Go live**.
Until then it sends no sound either: this first hold is before anything has
been shared, unlike D5's. **Cancel** stops the tracks and ends the unused
broadcast. In a room, the Share arrow's menu has the same choice. Picking a
window or a tab after asking for part of a screen is let through where the
browser doesn't say what was picked: the area still applies, under D4's
rules.

**While live**, **Change area** opens the editor over the preview, uncropped
while the editor is open. The
preview `<video>`, and the own tile in a room (`RoomTile.tsx`), show the raw
track, so otherwise both are cropped with CSS to the area. The own tile also
reports the raw video's size to the room's layout; it reports the area's.

**As built** (2026-12-24, before PA0):

- **Every crop goes through the canvas by default**, not `visibleRect`.
  Whether a hardware encoder honours `visibleRect` hasn't been measured, and
  one that ignores it sends the whole screen. The canvas is the path scaling
  already uses on hardware. Its cost is one copy per frame on top of today's
  scaling.
- **Without a copy is a test switch** (2026-12-25), off by default and kept per
  browser. `#/debug/area-crop` measures both ways through the shipping
  preprocessor and encoder, first on a drawn picture and then on the captured
  screen. It looks for the outside's colour in the decoded pictures, at their
  edges and in the encoder's padding, with the area at five places, and times
  both ways. The switch can be turned on only after the captured screen passes.
  Frames that can't be cut exactly (scaled or turned for display, an odd
  corner) and areas the quality setting scales down still take the canvas.
  Where PA0 finds it safe it becomes the default.

  | Machine | Crop without a copy | Until encoded, copy / no copy (middle, ms) |
  |---|---|---|
  | Windows, NVIDIA, Chrome 159, 2560x1440 (2026-12-31) | Clean, on drawn and captured pictures, with about 1240x630 areas in hardware. The large area's encoder was not known to be hardware | 18.9 / 3.5 at 2252x1142, same unknown encoder |
  | Same, page fixed to ask for hardware (2026-12-31) | Clean, captured screen, 2252x1142 in hardware at 30 fps and 1238x628 at 60 | 32.7 / 5.1 at 2252x1142, 30.6 / 4.0 at 1920x1080; whole screen 6.4 |

  An area over 1920 pixels wide is shrunk at the 1080p setting, which Auto
  picks on that machine, and still takes the canvas. The page's third check
  compares two ways out of that, neither in a broadcast yet: **A**, cut without
  a copy and let the encoder scale, and **B**, ask the browser for a smaller
  capture and cut from that. In headless Chromium, with a canvas standing in
  for the screen, B gains nothing: the pictures keep all their pixels and only
  their display size changes. A is clean there. Hardware is still to be checked.

  On that machine Chrome offers no hardware H.264 for 2252x1142 at 60 fps, and a
  broadcast of that size gets an encoder Chrome doesn't call hardware.

  The first version of the page took the encoder a broadcast gets, which at
  1440p60 was the first one that accepts the size, hardware or not. It now
  tests hardware wherever the browser offers it, at 60 or else 30 fps, says
  what a broadcast gets, and times a 1080p area too.
- **The crop is a copy at 1:1 on a canvas of its own, scaled from there.** A
  scaling `drawImage` with a source rectangle may blend the pixels just
  outside it into the edge, which the canvas specification allows.
- **The picker is asked for up to 15360 pixels of width**, so
  `applyConstraints` never has to go above the first request. Whether Chrome
  then delivers a 5120-pixel desktop unscaled is still PA0's to check.
- **The margin after the editor closes is 500 ms**, chosen, not measured. The
  kept frame follows 250 ms later.
- **The new picture is sent until it has left**: the kept frame is offered
  again every 100 ms until its keyframe comes out of the encoder, once more if
  that keyframe is lost on the uplink, and on a new relay session.
- **A window or a tab is refused** where the browser names what was picked,
  with a line saying to pick a screen (OD4).
- **Whether an area is wanted is part of the capture config**, so the worker
  has it with `start`, before any track.
- After **Share the whole screen**, **Change area** stays, so an area can be
  chosen again.

**Limits to state plainly.** A web page can't draw on the desktop, so there
is no frame (D6) and no drawing on the real screen. On one small monitor the
preview shows mostly gawk itself; the picture is live, so the user can
arrange the windows and come back. Phones don't offer the choice.

### 5.2 Desktop, shared

- `gawk-rust-core/crates/capture` gains `area.rs`: fractions to an even
  pixel rectangle, the aspect check, snapping, minimum size, and the hold
  state (D2, D4, D5, D9). Pure, host-tested, used by all three.
- With an area, the encode size is `encode_size(area_w, area_h, …)`, with
  the area in frame pixels. Without one, each platform's fit is unchanged,
  including Linux's `fit_within` on the portal's size (docs/58 F-7).
- **The capture stops when the editor opens and starts again after it is off
  the screen**, on Share this area and on Cancel. Only the capture: the
  publish session and the sound carry on (macOS: §5.4). This is D5's hold and its first
  frame in one step. A fresh capture delivers the current picture on a still
  screen, has never seen the editor, and has no frames in flight with the
  old rectangle. That first frame is **forced** to a keyframe: on Windows
  and macOS the encoder survives a move, and without it a later viewer would
  get the old area from the relay's cache. PA0 checks the first two on each platform, and how long the
  start takes.
- **While the editor is open, an uncropped preview of the source being
  edited runs** where the editor is in the window, live or not, in place of
  the stopped capture. That is an exception to docs/65 D4 and D7, which
  preview only the chosen source and only while idle; docs/65 D5 (one
  reader of a source) still holds. It is larger than docs/65's 320 pixels.
- **Part of a screen is chosen before the display.** A click on a display in
  the picker commits it at once (docs/64 D14 as amended 2026-10-06), and
  while live that restarts the broadcast on the whole display. So the
  choice sits above the display list on Windows, and beside **Choose what
  to share** on macOS and Linux, where the system owns the picker. With it
  on, only displays are offered, and a pick opens the editor and commits
  nothing. **Share this area** commits display and area together; Back and
  Cancel leave the current source alone. **Change area** on the Sharing row
  skips the picker.
- **Paused**, the editor stores the area for Resume and starts nothing.
- The shell's source value (docs/64 D14) gains an optional area, so a
  commit, **Pause** and **Resume** carry it. Crash
  recovery offers it as the last area and does not resume into it (D8).
- The Sharing row reads "Part of Display 1 · 2560×1440" with **Change ›**.
- The 1 Hz pictures on Ready and Live are cropped. Today's Windows
  thumbnail reads the uncropped capture texture.
- The editor has two forms: **on the desktop** (a dimmed full-screen window
  on the picked display) and **in the window** (over a still of the
  source). The second is the fallback everywhere and the only one on
  Wayland.

### 5.3 Windows

- `d3d::Converter` sets the video processor's
  [stream source rectangle](https://learn.microsoft.com/en-us/windows/win32/api/d3d11/nf-d3d11-id3d11videocontext-videoprocessorsetstreamsourcerect)
  beside the destination rectangle it already sets per call, in both the
  NV12 and the thumbnail pass. Cropping and scaling stay one GPU pass.
- The `letterbox` arithmetic takes the area's size. The converter's input
  size is checked on every frame already, which is where D4's aspect check
  goes.
- The frame is four thin top-most windows (`WS_EX_LAYERED |
  WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW`), in Win32 rather
  than Slint. The app's coordinates are per-monitor DPI, and the editor must
  be right on two monitors with different scales.
- Over an exclusive-fullscreen game neither the frame nor the editor shows.
  The in-window editor covers that case.

### 5.4 macOS

- `SCStreamConfiguration.sourceRect` crops in the compositor, together with
  the scaling it already does. It is in **points of the display**, not
  pixels. It is set when the stream starts and never through
  `Capture::update`, which is asynchronous: a frame with the old rectangle
  could still arrive after it (§5.2).
- **A pick from the system's menu-bar control** can arrive while live and
  is applied at once today (`Pipeline::repick`, docs/64 D12). While an area
  is set, a pick from that control stops the capture and opens the editor on
  the new display. Picking in gawk with **Part of a screen** off still
  shares a whole display or a window, which is the broadcaster's choice
  (D4). With **Part of a screen** on, the picker is limited to
  `SingleDisplay`.
- `ScreenCaptureKit` scales every frame to the size asked for, so a display
  change can't be seen in the frames. The rectangle is in points, so after a
  change the same numbers cover another part of the screen. The hold is
  therefore set in the system's display-reconfiguration callback, which also
  fires before the change (`kCGDisplayBeginConfigurationFlag`), and is
  checked in the frame callback, never on the shell's 250 ms tick. The
  callback only holds. That hold is separate from the editor's and from a
  pause: the capture starts again only when none of the three is on, so a
  display change never puts the editor on air or ends a pause.
- **D4's check and the `sourceRect` are computed before every start** from
  the display as it is then: Go live, Resume, after an edit and after a
  display change. The same aspect starts with the new rectangle, anything
  else stays held and asks for a new area. PA0 measures whether a frame can
  slip through between a change and the callback.
- **Sound shares the picture's `SCStream`**, so stopping that stream would
  silence the broadcast for the whole edit. When the editor opens over a
  live broadcast, the running stream keeps its sound and loses its picture
  output, and stays as the sound's stream. Pictures from then on come from a
  second stream, which is the one that stops and starts. **Share this area**
  points the sound's stream at the committed display's filter, so going from
  a window to an area also goes from that app's sound to the screen's
  (D10). If either stream's display goes away, the picture is held and the
  sound restarts on a remaining display. Today a stream's error ends the
  broadcast; with an area set, a lost display must not. PA0 checks two
  streams side by side and that removing the picture output leaves the sound
  intact.
- The system picker returns an opaque filter. To draw on the right display
  the shell needs its identity: `includedDisplays` from macOS 15.2, else a
  unique match by size, else the in-window editor.
- The Ready preview's 320×180 stream takes the same `sourceRect`.

### 5.5 Linux

- **Drawing.** The portal picks the source and a Wayland app can't place a
  window over the desktop everywhere, so the editor is always in the
  window, over §5.2's preview. There is no frame on the desktop.
- **Picking.** With **Part of a screen** on, the portal is asked for
  monitors only. The new grant is held beside the current one until
  **Share this area**, and released on Cancel. Today a pick replaces the
  held grant at once.
- **A display change must not widen the crop.** `videocrop` takes margins
  from each edge, not a rectangle, so margins computed for a smaller source
  let in pixels from outside the area. The source size the margins were
  computed for is pinned in the caps in front of the crop
  (`video/x-raw(ANY),width=…,height=…`), so any other size stops the
  pipeline instead of passing through.
- **The size is negotiated before every start with an area**: Go live,
  Resume, after an edit and each automatic rebuild (docs/58 D6). A short run
  on the grant with no encoder reads the size, D4's check runs on it, and
  only then is the pinned pipeline built with new margins. Old margins are
  never reused. A failed check or a lost source **holds and asks**. That is
  a new state for the capture supervisor, which today can only rebuild or
  end the broadcast.
- **The area's pixels** come from the negotiated frame size. The portal's
  size is in compositor units: a 3840×2160 screen at 150 % reports
  2560×1440, and an area computed from that would be sent at two thirds of
  its size.
- **KDE Plasma 6's own share dialog** has a rectangular region option
  ([KDE's merge request](https://invent.kde.org/plasma/xdg-desktop-portal-kde/-/merge_requests/161)).
  Such a pick should reach gawk as an ordinary source, so it may work
  today. PA0 tries it. It doesn't replace the editor: it can't be
  changed while live, and other desktops lack it.
- **Cropping on the GPU depends on the encoder path.** GStreamer's
  `videocrop` doesn't touch GPU frames. It attaches a crop note
  (`GstVideoCropMeta`) that the next converter must honour. Read from the
  GStreamer sources on 2026-12-23:

| Path | Converter | GStreamer 1.24 (Ubuntu 24.04) | GStreamer 1.28 (Ubuntu 26.04) |
|---|---|---|---|
| VA-API | `vapostproc` | Honours the crop | Honours the crop |
| NVIDIA | `cudaconvertscale` | Doesn't | Honours the crop |
| Vulkan | `vulkancolorconvert` | No mention of it | No mention of it |

  So with an area set, VA-API can stay zero-copy, and so can NVIDIA from
  1.28. Whether a converter supports it is asked of the running GStreamer,
  never assumed: an ignored crop note sends the **whole screen**, so D4
  needs a check that the crop was applied, not only that it was asked for.
  Where it isn't supported, the existing system-memory rung crops before
  upload, at the price of a readback per frame. PA0 measures that price at
  3440×1440 and 5120×1440 at 60 fps, and whether trying VA-API or NVIDIA
  before Vulkan while an area is set avoids it. An OpenGL crop between
  capture and upload is the next thing to try if the readback is too slow.

## 6. Gotchas to keep

- Cropping after the browser's own downscale looks right and is blurred.
  Check the encoded picture's sharpness, not only its size.
- Every surface that shows the broadcaster their own stream reads the
  capture, not the encode. A new one must apply the area.
- A scaling `drawImage` with a source rectangle blends in pixels from outside
  it. Cut at 1:1 first (§5.1).
- `videocrop` in front of a GPU converter that ignores its crop note sends
  the full picture and reports no error (§5.5).
- Notifications and windows that enter the area are shared. The product
  can't prevent it and must not suggest otherwise.

## 7. Chunks and acceptance criteria

| Chunk | What | Acceptance |
|---|---|---|
| **PA0** | Measurements, before code | (Web crop and cost: run `#/debug/area-crop` on each machine and paste its report here.) A table in this document: zero-copy crop through **hardware** H.264 in Chrome on Windows and macOS, and in Safari and Firefox (or canvas there); the cost of the canvas path at 1440p60; the delivered width for a >3840 source with the caps lifted, by `applyConstraints` and by the request; `sourceRect` from a stream's start; on macOS two streams side by side, the sound surviving the loss of the picture output, and whether a frame slips through a display change; the Linux readback cost and the Plasma region pick; on each desktop, whether a freshly started capture delivers a picture on a still screen, how soon, and free of the editor; holding one captured frame in Chrome. Every "no" has its fallback chosen here |
| **PA1** | Web pipeline: the area in the preprocessor, held state, caps lifted, ladder on the area's size, the worker message | Unit tests, written first: pixel rectangles are even and inside the source for every rounding case, and the same area has the same pixel size at every position; no frame reaches the encoder before an area, during a hold, or after an aspect change; a frame captured before the editor closed and delivered after it, within the margin, is not sent; the first Go live with no further source frame sends one keyframe, and no picture or sound is sent before it; Cancel after an aspect change stays held; Share this area and Cancel with no further source frame each encode one keyframe, at a 30 fps setting too, stamped with the current time; dragging in the editor encodes nothing; with an area the capture constraint is not the quality setting's; 2560×1440 of 5120×1440 under 1080p configures 1920×1080; a same-size move doesn't recreate the encoder and a resize does; with no area the frame object passes through unchanged |
| **PA2** | Web UI: the choice, the editor, Change area, the cropped preview and room tile, last area, the diagnostics boolean | Component tests: Go live is impossible without an area; before going live Cancel stops every track and ends the broadcast, while live it resumes; the preview and the own room tile show only the area outside an edit, and the tile reports its shape; the editor works by keyboard; the last area needs a click; the report has the boolean, no position, and no size field beyond the encoded one. Browser e2e: a source with one colour inside the area and another outside, and a viewer that never decodes the outside colour, across start, move and resize, and once with gawk's page inside the area and the outside colour in the editor's preview |
| **PA3** | Desktop core: `area.rs`, the shell's source value, the Sharing row, the in-window editor | Host tests for the geometry with PA1's cases, hold from the editor opening to Share this area or Cancel, an edit while paused starting nothing, Cancel staying held when the old area is no longer valid, a pick with Part of a screen on commits and restarts nothing until Share this area, Back and Cancel leaving the source alone, Pause and Resume keeping the area, crash recovery not applying it; with no area, the source value, the encode size and the start path are today's on all three platforms; Slint layout tests at the window's smallest size |
| **PA4** | Windows: the source rectangle, thumbnails, the on-desktop editor, the frame | WARP test: a colour-coded texture converts to only the inside colour, for the NV12 and the thumbnail pass, including the edge pixels. Manual: two monitors at different scales, an ultrawide, a borderless game, move and resize while live (same code, no picker), a move on a still screen (viewers see the new area at once, and so does one who joins after it), no picture with the editor in it, the frame hidden and shown by its setting, Cancel resuming the old area, the Ready and Live pictures show only the area, a display unplugged while live (holds), a resolution change of the same and of another aspect |
| **PA5** | macOS: `sourceRect`, display changes, the editor, the frame | Host tests for points against pixels at scale 1 and 2, for the display match, for a menu-bar pick with an area set (nothing is applied, the editor opens), and for the rectangle after a display change (recomputed on the same aspect, held on another, and no frame passed between the callback and the restart), a display change while the editor is open and while paused (nothing starts), a changed display before Go live and before Resume (checked first), and the sound stream's filter after window-to-area; manual: PA4's list, Retina and external displays, the sound uninterrupted by an edit and a move, and unplugging the shared display and one shared earlier (the picture holds or carries on, the broadcast doesn't end, the sound returns) |
| **PA6** | Linux: the crop per encoder path as PA0 decided | Pipeline-plan tests for each candidate with and without an area; the plan without one is exactly today's; a converter that doesn't report crop support is never given a crop to do. A pipeline test per cropping path runs a colour-coded source and finds only the inside colour in the output, including when the source changes size mid-stream: system memory in CI, VA-API and NVIDIA on a machine with the hardware, with the result recorded here. Tests with the scripted launcher: a changed size recomputes the margins before the pinned start, and a failed check or a lost source holds without ending the broadcast. Host test: a 1920×1080 area of a 3840×2160 screen at 150 % is sent as 1920×1080. Manual on GNOME and KDE, on NVIDIA and on AMD or Intel: move and resize while live (same code, no picker, the sound uninterrupted by a move), a move on a still screen, a display unplugged while live (holds), a resolution change of the same and of another aspect, Cancel after a new pick keeping the old source, and the Ready and Live pictures show only the area |
| **PA7** | Owner's pass and docs | On the reference deployment: an ultrawide shared to a phone and into a room; README, download page and desktop READMEs name the feature; new gotchas in `docs/gotchas.md` |

PA1–PA2 and PA3–PA4 are independent of each other. PA5 and PA6 need PA3.

## 8. Out of scope

- **Cropping a window** (OD4). A window is resized often, and D4's
  hold-on-aspect-change would stop the stream each time. The rule there is
  probably fixed distances from the window's edges (cut the browser's
  toolbar and keep the rest). It is a follow-up with its own decision.
- Several areas at once, or areas spanning two displays.
- Following the mouse or the active window, and zooming.
- Blurring or blacking out a part inside the shared picture.
- The iOS and Android apps.
