# R93 — The iOS app joins the call: room voice and cameras

**Status**: designed and implemented 2026-12-06 (IV1–IV8, §8). Open:
IV9, the owner's device pass. The owner asked for parity with the web
app's user-facing call features — room voice (R79–R82, R90) and cameras
(R89) — in the iOS app, with the web UX adapted where it fits and
**Apple's Liquid Glass design guidelines winning where they differ**
(OD1). §2's provisional decisions are this document's, written down so
the owner pass (IV9) can revise them in place.

**Scope**: the iOS room player (`gawk-ios/app/Gawk/Rooms`), the room
picker's create options (`gawk-ios/app/Gawk/Broadcast`), the Rust core
(`gawk-ios/rust/crates/core`, a new `gawk-ios/rust/crates/voice`), the
shared engine's room session and publish session
(`gawk-broadcast-desktop/crates/engine`, behaviour unchanged for the
desktop broadcasters), `gawk-devpub`'s room fixtures, the
`gawk-mumble-bridge` fake murmur the iOS CI runs voice against, and
`ios.yml`. **No wire, relay or bridge protocol change**: every record
this milestone sends or reads already exists in all three wire copies
(docs/80 §11.1, docs/93 §5.1).

docs/80 OD11 and docs/93 §7 left the iOS app out of voice and cameras
("comes later", "a follow-up"). Until now the native engine asked the
relay for neither capability (`want_caps: 0`) and skipped every voice
and camera event; a camera or voice room looked to an iPhone like a
room of streams and nothing else.

## 1. Why, and what "done" means

A room with voice and cameras is a call. On the web, someone in that
room talks with the others and sees their faces; on the iPhone app they
watched the streams in silence, didn't appear in the call, and could not
create a room with voice or cameras. Safari on the iPhone runs the web
app's call, but the native app is where an iPhone owner watches.

### Milestone acceptance criteria

| Goal | Verified by |
|---|---|
| In a room with voice, the iOS room player shows who is in voice (gawk and native Mumble users, the speaking ring, mute/deafen icons) without joining | IV2 core tests (the roster reaches `RoomView`); IV7 UI test against the CI's voice room (`room-voice-roster` screenshot) |
| **Join voice** asks for the microphone, joins through the relay's ticket and the bridge, and the user talks and hears others; **Listen only** never opens the mic | IV3 Rust tests against a scripted bridge (hello flags, frames out, frames in, terminator); IV7 UI test: joined, the bridge's VoiceState says Connected, and the native Mumble fixture's tone lights its speaking ring |
| Mute, Deafen, Push to talk and Leave behave as on the web: the flags reach the bridge, nothing is sent while muted, deafened, listen-only or server-muted | IV3 tests (controller flag rules, docs/80 §5 / web `voiceController.ts` rules restated) |
| Voice survives what the web's survives: a 4002 drain rejoins with a fresh ticket, a lost session walks the 500 ms…8 s ladder (8 attempts), 4015 is terminal, 4016 offers Try again, a room-session reconnect re-asks for a ticket | IV3 controller tests, one per row of docs/80's close-code table |
| Received voice plays without cuts for a clumpy speaker: a per-speaker timeline with concealment and an adaptive target (docs/94 D1–D6, simplified, §3.3) | IV3 playout tests on synthetic arrival patterns (in order, clumped 40–160 ms late, one lost packet, a restarted seq) |
| In a room with cameras, the iOS player shows everyone's camera — as tiles when nothing is streamed, as faces over the stage when something is — subscribed only while on screen, at the live edge | IV4 core tests (view ticket fetched and renewed at 50 % TTL, dropped on a new connection); IV7 UI test with the CI's camera fixture (`room-camera-tiles`, `room-camera-faces` screenshots) |
| **Turn camera on** publishes the front camera (720p30, ~1.2 Mbit/s, upright in every orientation), attaches it through CameraStart/CameraAttach, and the relay lists it; **Switch camera** keeps the same broadcast; Turn off ends it with 4014 | IV5 engine and core tests (the camera publish URL carries the ticket and no secret, a drop never reclaims, the attach and retry rules of docs/93 §1.5); IV7 Simulator test drives the test camera source and reads the roster |
| A room created from the iOS app can have voice and cameras: two switches on the room sheet's **Create a new room**, off by default, never remembered | IV6 core test (`/room/new?…&voice=1&cameras=1`); UI test of the switches |
| The desktop broadcasters behave exactly as before: they ask for no capability and skip the events | Engine tests `a_voice_room_is_joined…` and `a_camera_room_is_joined…` unchanged and green |
| Liquid Glass throughout: the call controls are one `GlassEffectContainer` whose buttons morph between the Join and in-call states, they never fade with the player's chrome, and every control has a VoiceOver label and a 44 pt target | IV7 UI tests (labels, hit sizes, the controls still there after the chrome hides); before/after screenshots in the PR |

## 2. Decisions

| # | Decision | Why |
|---|---|---|
| OD1 | **Owner, 2026-12-06**: build voice and cameras into the iOS app; adapt the web UX where it fits, but follow Apple's Liquid Glass guidelines first; before/after screenshots. | The request. |
| D1 | **Voice audio I/O is `AVAudioEngine` with voice processing on** (`inputNode.setVoiceProcessingEnabled(true)`): Apple's echo canceller, noise suppressor and AGC. No RNNoise on iOS in this milestone; the web's three noise modes collapse to the platform's one. Other audio ducking is set to its minimum so the room's streams stay audible. | The platform's voice processing is what every iOS call app uses and costs nothing to ship. RNNoise exists on the web because browsers' suppressors differ (docs/81); on iOS there is one. Revisit if the owner's pass hears noise get through. |
| D2 | **The session is `.playAndRecord`, mode `.videoChat`** (speaker by default, Bluetooth HFP and A2DP allowed) **only while in voice**, and `.playback` otherwise. One coordinator owns the category: the stream players stop setting it themselves while a call holds it. | `.videoChat` picks the loudspeaker for a hands-off phone and turns on the voice-processing route. A listener who never joins keeps today's `.playback` behaviour and Picture in Picture. |
| D3 | **Voice playout runs in the shared engine graph**: one `AVAudioSourceNode` pulls 48 kHz mono from the Rust mixer, so the echo canceller sees it. Stream audio stays on each tile's `AVSampleBufferAudioRenderer`, outside the canceller (a known gap, §6). | Voice through the voice-processing unit is cancelled; the renderers can't join that graph without rebuilding the player. On a loudspeaker a stream's sound can reach the mic; the web's OD17 accepted echo without a headset, and the talk gate keeps it off the wire between words. |
| D4 | **The talk gate is a level gate with a 300 ms hangover**, on the processed signal, with a sensitivity slider (−60…−20 dBFS, default −45), plus **Push to talk** (hold the mic button). The web's learned gate (docs/82) and RNNoise probability are not ported. | Apple's noise suppressor already removes steady noise; a level gate on its output is the web's "Off/Browser" mode gate (docs/82 §3), which is enough without RNNoise's probability. |
| D5 | **The voice protocol, the sender and the playout are Rust**, in a new crate `gawk-ios/rust/crates/voice` that builds and tests on Linux: the bridge session (VoiceHello, VoiceState, VoiceControl, VoiceFrame datagrams, SessionClosing), the sender (10 ms Opus frames, 48 kHz mono, 40 kbit/s, complexity 8, DTX off, a fresh encoder per spurt, the seq clock and the terminator, docs/80 §12.8), the controller's state machine (tickets, rejoin ladder, close codes, flag rules) and the playout (§3.3). Swift only moves PCM in and out. | One implementation tested where CI and the build host both run it; Swift can't be built off a Mac. The wire types are the shared crate's (no new mirror). |
| D6 | **Cameras are watched with the existing viewer core** — one `Viewer` per face with `ViewerOptions.camera_ticket`, video only, live edge, the H.264/VP9/VP8 decoders it already has — so a Firefox participant's VP8 face plays too (docs/93 D31). | The viewer already decodes every codec the relay carries; a face is a broadcast with a different subscribe query (docs/93 D1, D22). |
| D7 | **A camera is published by a second engine session** whose `SessionConfig.camera_ticket_hex` makes it dial `/publish?camera=<ticket>` with no secret and never reclaim (docs/93 D6), fed by `AVCaptureSession` through the existing `FrameConverter` → `Pipeline` path at a new **Camera rung** (1280 long edge, 30 fps, 1.2 Mbit/s, GOP 1 s, no audio). Frames are rotated upright before encoding (docs/93 D32): the capture connection's `videoRotationAngle` follows the device, and the frame converter rotates whatever arrives. | Reuses the encoder cascade and sender the broadcaster ships; the engine change is a URL and a disabled reclaim, inert for the desktop shells. |
| D8 | **The camera's orchestration is Rust** (core `call.rs`): CameraStart → CameraTicket → dial → BroadcastAnnounce + ResumeToken → CameraAttach, the 10 s / 15 s / 30 s timers, the `[0, 1, 3] s` retry budget, Unavailable retries every 2 s, 4006 terminal, 4000 restart-if-new, roster-confirmed "on". Swift pushes frames and shows the state. | docs/93 §1.5's rules are timer-heavy; Rust tests pin them with tokio's paused clock. |
| D9 | **The engine's room session takes `want_caps`** from its config (the desktop shells pass 0, iOS passes voice | camera), keeps the voice roster, the camera roster and the stream owners in `RoomSummary` across snapshots (the relay re-sends both right after every RoomState), accepts five new `RoomRequest`s (VoiceJoin, CameraStart, CameraAttach, CameraStop, CameraWatch) and reports their answers as one new event, `EngineEvent::RoomCall`. A hello with the camera bit refused before any RoomState with a readable 400 is retried once without it and remembered for the watcher's life (docs/93 D3 b). | One place for the room protocol. The out-of-sequence rule for the voice and camera events is already there. |
| D10 | **The call bar** is one `GlassEffectContainer` centred at the bottom of the room player, above the home indicator, that **never fades** with the player's chrome (the web's dock and faces don't, docs/93 D30). Not in voice: one prominent glass capsule, **Join voice**, beside a glass **Camera** circle in a camera room. In voice: **Microphone** (or **Hold to talk**), **Camera**, **Switch camera** (camera on), **Deafen**, and a red **Leave voice**. The two states morph through `glassEffectID` in one namespace. | Liquid Glass's own pattern for a control group: one container, the shapes blending as they change, controls floating over content. The web's call bar order (docs/93 §5.6) kept. |
| D11 | **Faces are circles of live video with a glass rim**, an initial on a tinted disc when the camera is off, a green ring while speaking, a mute badge, and the name on a glass capsule below. Your own face is the local preview, mirrored (a **Mirror my view** switch, default on, local only). | The web's face (docs/93 §4.3), drawn with iOS materials. |
| D12 | **Layout.** No stream attached: the people in the call fill the stage as a grid of rounded tiles (two columns portrait, three landscape, `PHONE_VISIBLE_FACES = 4` pictures at most, speaker first, the rest initials). Streams attached: the layouts stay Grid · Fit · Focus, and the faces float as a **vertical stack of 64 pt bubbles at the trailing edge**, speaker first, four pictures at most and a "+N" bubble for the rest that opens People; the stack drags to the leading edge and stays there for the room. | The web phone's P3 has a Stream page and a People page (OD23); a swipe between pages on iOS fights the system's back gesture and the room's own tap-to-swap. The people-grid (no stream) and the floating faces (stream) give the same two views without a page indicator, and FaceTime's floating tile is the platform's precedent. |
| D13 | **The join sheet** is a system sheet at its medium detent: your preview (or initial) at the top, round **Microphone** and **Camera** toggles under it, the talk mode (**Voice activity** · **Push to talk**), the notices (docs/80's Mumble notice, docs/93's camera notice), and **Join voice** (prominent glass) with **Listen only**. The camera toggle starts off the first time and then as last used on this device. | The web's join card (docs/93 D19), as an iOS sheet. |
| D14 | **People** gains the voice: the People sheet lists everyone once, with a speaking ring, mute and deafen icons, a "Mumble" tag for native users, and for others in voice a **Volume** slider (0–200 %) and **Mute for you** in the row's context menu and swipe action. Volumes persist per Mumble name. | The web's room panel (R82), as an iOS list. |
| D15 | **Room creation**: the room sheet's **Create a new room** gains two switches, **With voice chat, if the server has it** and **With cameras, if the server has it**, off every time. | The web's broadcaster checkboxes (docs/80 C3, docs/93 D25). |
| D16 | **Origin.** The voice dial sends the app's origin, `gawk://ios`, as the room dial does; a self-hoster's bridge `-allowed-origins` must list it (docs/self-hosting.md says so after this milestone). | The bridge checks Origin like the relay (`server.go:192`). |
| D17 | **CI runs the call for real** except murmur: a relay with `-rooms -room-cameras` and the voice flags, `gawk-mumble-bridge` against a **fake murmur** (`cmd/gawk-fakemurmur`, the bridge's `mumbletest` server behind a flag-parsing main), `gawk-mumblesim -play` as a speaking native user, and `gawk-devpub --camera` publishing the recorded H.264 fixture as a camera into a camera room. | The macOS runners have no Docker, so real murmur is out; everything gawk owns is real. The fake is the one the bridge's own unit tests use. |

## 3. Design

### 3.1 Engine (`gawk-broadcast-desktop/crates/engine`)

- `RoomConfig` gains `want_caps: u8` (default 0), `mint_voice` and
  `mint_cameras` (`/room/new?…&voice=1&cameras=1`).
- `RoomSummary` gains `caps`, `voice: Option<VoiceRoster>` (available +
  entries), `cameras: Vec<RoomCamera>` and `stream_owners`. A RoomState
  replaces the rest and keeps these until the relay's next roster.
- `RoomRequest` gains `VoiceJoin`, `CameraStart`, `CameraAttach { broadcast_id,
  resume_token, nonce }`, `CameraStop`, `CameraWatch`.
- `EngineEvent::RoomCall(RoomCallEvent)`: `VoiceTicket { url, ticket }`,
  `CameraTicket { nonce, ticket }`, `CameraViewTicket { ttl_ms, ticket }`,
  `Rejected { command, reason }` (for the five call commands only; others
  keep `RoomRejected`).
- `SessionConfig.camera_ticket_hex`: the publish URL is
  `/publish?camera=<hex>&app=…&os=…`; `resume` gives up at once.

### 3.2 Voice crate (`gawk-ios/rust/crates/voice`)

`gate` (level gate, PTT), `sender` (spurt encoder and seq clock),
`playout` (per speaker), `mixer` (gains, deafen, speaking tracker:
on at the first frame, held 250 ms, off at End), `session` (one bridge
session over a `VoiceConn` seam; the real one is wtransport),
`controller` (the state machine: idle → requesting ticket → connecting →
connected; rejoin ladder; failure reasons with the web's copy).

### 3.3 Playout, simplified from docs/94

Per speaker: packets keyed by seq; the first packet of a transmission
anchors `play_at = arrival + target`; each 10 ms tick takes the packet
whose seq is due, decodes it, or — missing — conceals with Opus PLC up
to 120 ms, then silence. Target = 20 ms + the 0.98 quantile of lateness
over the last 2 s, clamped 30–400 ms, seeded 60 ms; it only moves at a
transmission start or after a concealment (no pitch-period cutting). A
seq that restarts (native Mumble) re-anchors by arrival. A fresh decoder
per transmission (docs/80 §12.8). The mixer sums speakers × gain and
soft-limits at −3 dBFS.

### 3.4 Swift

- `CallAudio` (`Rooms/Call/CallAudio.swift`): the engine, the input tap
  (resampled to 48 kHz mono, 10 ms blocks to Rust), the source node, the
  session category coordinator (D2), the mic permission.
- `CameraCapture` (`Rooms/Call/CameraCapture.swift`): `AVCaptureSession`,
  front/back, rotation, the preview layer, and the Simulator's test
  source (a moving pattern, as the broadcaster's `-gawkTestSource`).
- `CallModel` (`Rooms/Call/CallModel.swift`): `@Observable`, owned by
  `RoomPlayerModel`; voice state, speaking set, faces, camera state.
- Views: `CallBar`, `JoinSheet`, `FaceView`, `FaceStack`, `PeopleStage`;
  `PeopleSheet` extended.

## 4. Out of scope

- **Voice and cameras while broadcasting from the phone.** The
  broadcaster's room session (`Broadcaster`) is separate from the room
  player's; joining the call from the Live screen is a follow-up.
- **Share screen from the call** (docs/93 D18, #926): the phone shares its
  screen from the Broadcast tab; doing it from the room player is a
  follow-up.
- RNNoise, the learned gate, Hear yourself, per-face "Hide camera for
  you", dragging individual faces anywhere (the stack moves as one), the
  iPad's Focus columns from docs/93 §5.5 (the iPad uses the phone design
  at a larger size).

### 4.1 The web's R91 call, which landed alongside

R91 (docs/95, "a room with cameras is a call") reached `main` while this
milestone was in review; it was designed against the web call this
document adapted, and this document matches the web as it was before it.
Merged on top of R91, the iOS app behaves as follows, and adopting R91's
call on iOS is a follow-up milestone, not part of R93:

- **Events.** The iOS app now asks for `RoomCapVoice`, so the relay sends
  it R91's `VoicePrivacy` (0x52) and `VoiceListening` (0x53). The shared
  engine skips both, as R91 had it skip them for every native client:
  the app shows no "only the call can hear you" notice and no Listening
  mark on others. `RoomPeek` is never sent; the app opens a call link
  like any room link, with no lobby.
- **Joining.** R91 joins voice listening on entering a room with cameras
  and asks for the microphone at Unmute; the iOS app keeps D12's Join
  sheet (Join voice / Listen only).
- **Stage and bar.** R91 draws you as a corner circle, lets faces fill the
  stage edge to edge, adds Leave and a Share screen split to a call bar
  that fades with the chrome, and drops People's Voice section; the iOS
  app keeps D10/D11/D13 (a bar that never fades, your face in the stack,
  People's voice section).
- **Starting a call** (`CONNECT /room/new?call=1`, behind `-room-calls`)
  is web-only; the app's create switches (D14) still need a live
  broadcast.

## 5. Rejected

- **A Stream / People pager on the phone** (docs/93 P3 as built for the
  web): see D12.
- **Interactive glass on the call buttons**: docs/70 §10 row 4 still
  holds — `.interactive()` takes the touch and the `Button` never fires.

## 6. Risks

- Stream audio is outside the echo canceller (D3).
- Voice processing changes the output route's volume and ducks other
  audio; the ducking is set to its minimum and measured in IV9.
- Real-time rendering calls into Rust from the audio thread: the mixer
  takes no lock that the network side holds for longer than a copy.
- The Simulator has no camera or microphone; the UI tests run the camera
  test source and a silent mic, so the owner's device pass (IV9) is the
  first real capture.

## 7. Chunks

| Chunk | Scope | Acceptance |
|---|---|---|
| **IV1** | Engine: D9, §3.1, the camera publish URL and no-reclaim (D7) | Engine tests: want_caps from config (0 by default, both existing pinning tests unchanged); voice and camera rosters reach `RoomSummary` and survive a RoomState; each new request writes its record; each answer becomes `RoomCall`; the camera-bit refusal retry; `/room/new` with `voice=1&cameras=1`; the camera publish URL; a camera session's drop ends it with no reclaim dial |
| **IV2** | Core: `RoomWatcher` asks for voice and cameras, `RoomView` carries caps, voice roster, cameras and stream owners; new listener calls | Core tests with the scripted relay; UniFFI surface compiles in CI |
| **IV3** | Voice crate and its core glue (D5) | Linux and macOS tests: §1's voice rows |
| **IV4** | Watching cameras (D6): view tickets, face viewers | Core tests: ticket on demand, renewal at 50 %, dropped on reconnect; `subscribe_url` with `camera=` |
| **IV5** | Publishing a camera (D7, D8) | Core tests with a scripted publisher: §1's camera rows |
| **IV6** | Room creation switches (D15) | Core test of the URL; UI test |
| **IV7** | Swift: audio, camera, call model, the views (D10–D14) | Unit tests (gate copy, layout math); UI tests with screenshots against the CI's call fixtures |
| **IV8** | CI fixtures (D17) and docs (self-hosting origin note, gotchas, ROADMAP) | The iOS workflow green with the voice and camera rooms; the screenshots artifact holds the call scenes |
| **IV9** | Owner's device pass | Talk and listen on a device with a headset and on the loudspeaker; camera on, switched, rotated; a web participant sees and hears the phone |

## 8. Results

**2026-12-06, IV1–IV8.**

- **The Rust half was proven against the real thing before any Swift
  ran.** `gawk-core`'s `tests/call_relay.rs`, against
  `call-fixtures.sh`'s stack (a real relay with `-room-cameras` and the
  voice flags, a real `gawk-mumble-bridge`, the fake murmur, Mika speaking a
  tone through `gawk-mumblesim`, and a `gawk-devpub --camera`): the room
  view carries both rosters; a listen-only join reaches Connected; Mika's
  tone lights her session in `voice_speaking` and plays with energy through
  the playout; a view ticket arrives and a viewer subscribed to the camera
  with it goes live and decodes; a microphone join sent 100 frames that
  Mika's report counted under the iOS participant's Mumble name. It runs
  on any host with `GAWK_IT_CALL_RELAY` set; CI's macOS rust job does not
  run it (it has no stack), the xcode job's UI tests cover the same path.
- **The UI tests drive the call in the Simulator** (`CallUITests`): the
  people stage with Cam's face and Mika (Mumble), the join sheet, Listen
  only with Mika's speaking ring lit by the playout, People's voice
  section, the camera turned on (the test pattern, published and listed by
  the room) and off, and the faces floating over a stream in portrait and
  landscape. The screenshots are the `ios-screenshots-iPhone` artifact of
  every run; the "before" set is the same rooms on the app before this
  milestone (branch `t3/ios-cameras-voice-before`), where a call room with
  nothing streamed is an empty black stage and the faces and voice are
  nowhere.
- **Found on the way**: `gen` is reserved in Rust 2024 (rustfmt caught it
  in the Apple-only camera module the Linux build never compiles); UniFFI
  exports no `impl` on a path-qualified self type; the relay wants a voice
  ticket secret of 16 bytes or more.
- **Not measured**: echo with stream audio on a loudspeaker (D3), the
  ducking level, real microphone and camera capture, thermals in a long
  call. IV9.
