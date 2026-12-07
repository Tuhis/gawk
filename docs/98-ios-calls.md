# R94 — The iOS app joins the call: room voice and cameras

**Status**: designed and implemented 2026-12-06 (IV1–IV8, §8). The web's
R91 (docs/95, "a room with cameras is a call") reached `main` the same
day; the owner asked for it in this milestone too (OD2), so IV10–IV14
bring R91's call to iOS (§3.6). Open: IV9, the owner's device pass. The owner asked for parity with the web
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
| OD2 | **Owner, 2026-12-06, after R91 merged**: bring the web's new call (docs/95) to iOS in this milestone, not a follow-up. | The request ("as part of this PR"). |
| OD3 | **Owner, 2026-12-06**: **Start a call** is always on the Watch tab; a server that offers none answers 404 and the app says so. | The app cannot read a deployment's `config.js` (`startCalls`, docs/95 D4). The owner preferred a link that explains a refusal to no link. |
| OD4 | **Owner, 2026-12-06**: **Share screen** is in the call bar, in this milestone. | docs/95 D10. |
| D18 | **A room with cameras is a call** (docs/95 D1) and its stage, bar, People and entry follow docs/95; **a room with voice and no cameras keeps D10–D14** (the join sheet, the bar that never fades, the voice section), as on the web. D10, D12, D13 and D14 are revised for calls by D19–D25. | One room model; rooms without cameras look and behave as before (docs/95's last acceptance row). |
| D19 | **Joining a call joins voice listening**, once per room join, after the first room state; **Unmute** (a green glass capsule) asks for the microphone with the listening session still playing, then restarts voice with it, unmuted. A refusal leaves the listening session and one line above the bar. The last state is remembered on the device (`gawk.call.mic`); on the next join, on plus a microphone iOS already allows joins with it. "You're listening…" stands above the bar until the first Unmute that worked on this device. | docs/95 D6, D7, §5.4. Listen-only is fixed at the voice hello, so Unmute is a new voice session, as on the web. |
| D20 | **The stage arranges itself** (docs/95 D8): no screen — the others edge to edge, 2 pt gaps, no corners; one screen — big, the faces a column of 64 pt circles at the leading edge (dragged to the other edge as one); two or more — **All screens** (Fit) or **One big** (Focus), All by default and remembered, in place of Grid · Fit · Focus; a tap on a screen in All screens makes it big. A phone held upright with two or more screens shows one at a time under the header (at most 40 % of the height), a tab per screen, and everyone else as tiles below, two to a row; a sideways swipe on the screen switches. Faces keep their order: nothing moves or grows when someone speaks (OD6). | docs/95 D8, OD3, OD6, OD8, OD17, board S3. D12's speaker-first stack moved faces over whatever was being watched. |
| D21 | **You are one circle in the bottom-right corner**, above the bar, never in the tiles or the column, with "You" and your microphone state; it never fades. While a screen you share is a tile of its own or the big one, the circle rides that screen instead. **A sharer's face rides the top right of their screen** (a fifth of its shorter side, 72–144 pt; 60 pt on the phone's page; small on One big's thumbnails), below the header band where the picture starts under it. | docs/95 OD5, OD18, OD19, D9. |
| D22 | **A call's bar** is one `GlassEffectContainer`: Unmute or the microphone (or Hold to talk) with a settings chevron, Camera (and Switch camera while on), Share screen, Deafen, and a red Leave. It **fades with the chrome** while a screen is on stage; with no screen the chrome stays. The top-left close is not drawn in a call: Leave is in the bar. The microphone's settings are a sheet: talk mode, sensitivity, and the notice — "Only people in this call can hear you." while the relay says the channel is private (VoicePrivacy), today's Mumble notice otherwise. | docs/95 D10, D14, OD7, OD11. The web's settings arrow, as an iOS sheet. |
| D23 | **Share screen** starts the Broadcast tab's own capture and publish session (`Capture`, `BroadcastSession`: ScreenCaptureKit on a device, the test source in the Simulator) with **no room of its own**, and the call's room session attaches the broadcast through the engine's identity path once the relay named it (`BroadcastSession.onIdentity` → `RoomWatcher.share_attach`), re-attaching on every resume; Stop sharing detaches and ends the broadcast, and the call goes on. It is offered for a room on the server picked in Settings, and not while the Broadcast tab is already live. | docs/93 D18's web model (`useRoomScreenShare.ts`): one participant, the call never left. The phone's broadcaster already owns capture, the Live Activity and resume. |
| D24 | **People in a call** (docs/95 D15): everyone once, with no kind line, "listening" under someone who joined listening (VoiceListening, OD15) and no muted icon for them, deafened and muted shown otherwise, a volume button for others in voice (the face's tap opens the same), and the creator's **End call for everyone**. No Voice section. | docs/95 D15, OD9, OD15. |
| D25 | **The lobby and the after-call screen** (docs/95 §5.10): a room link peeks first (`CONNECT /room/{code}/peek`, the core's `RoomPeeker`); a room with cameras shows the lobby — the code, "Ready to join?", up to three initials and "Aino, Kimmo and 3 others are here", the name, Join call — and anything else (no cameras, no answer within 5 s, an older relay) joins as before. Leave in a call shows "You left the call", who is still there from a new peek, Rejoin (straight in, as the creator again when this screen started the call) and Close. A call that ended says so. | docs/95 D17, OD16. |
| D26 | **Start a call** (OD3): a quiet row under the Watch tab's join card opens a room player that mints `CONNECT /room/new?call=1` on the server picked in Settings (with its publish secret, docs/95 D3 b); alone, the stage is the invite card — the link, Copy link, Share link, and on an iPad the link as a QR code (Core Image's generator). A refusal says "This server doesn't offer calls." (404) or the cap's line (429). | docs/95 D2, D3, §5.4, CL12. |
| D27 | **The engine reads R91's two events for a participant that asked for voice**: `VoicePrivacy` sets `RoomSummary.voice_private`, `VoiceListening` the listening set, both cleared by a RoomState (the relay resends them); `RoomView` carries `voice_private` and each gawk `VoiceMember` its `listening`. The desktop shells ask for no voice and still skip both. | docs/95 D13, D16. |
| D17 | **CI runs the call for real** except murmur: a relay with `-rooms -room-cameras` and the voice flags, `gawk-mumble-bridge` against a **fake murmur** (`cmd/gawk-fakemurmur`, the bridge's `mumbletest` server behind a flag-parsing main), `gawk-mumblesim -play` as a speaking native user, and `gawk-devpub --camera` publishing the recorded H.264 fixture as a camera into a camera room. | The macOS runners have no Docker, so real murmur is out; everything gawk owns is real. The fake is the one the bridge's own unit tests use. |

## 3. Design

### 3.1 Engine (`gawk-broadcast-desktop/crates/engine`)

- `RoomConfig` gains `want_caps: u8` (default 0), `mint_voice` and
  `mint_cameras` (`/room/new?…&voice=1&cameras=1`).
- `RoomSummary` gains `caps`, `voice_available: bool`,
  `voice: Vec<VoiceUser>`, `cameras: Vec<RoomCamera>` and
  `stream_owners`. A RoomState replaces the rest and keeps these until the
  relay's next roster. R91's `voice_private` and `voice_listening` (D27)
  are reset by every snapshot instead, because the relay sends them again
  right after it.
- `RoomRequest` gains `VoiceJoin`, `CameraStart`, `CameraAttach { broadcast_id,
  resume_token, nonce }`, `CameraStop`, `CameraWatch`.
- `EngineEvent::RoomCall(RoomCallEvent)`: `VoiceTicket { url, ticket }`,
  `CameraTicket { nonce, ticket }`, `CameraViewTicket { ttl_ms, ticket }`,
  `Rejected { command, reason, message }` (for the call commands only; others
  keep `RoomRejected`).
- `SessionConfig.camera_ticket_hex`: the publish URL is
  `/publish?camera=<hex>&app=…&os=…`; `resume` gives up at once.

### 3.2 Voice crate (`gawk-ios/rust/crates/voice`)

`gate` (level gate, PTT), `sender` (spurt encoder and seq clock),
`playout` (per speaker, and the mix: gains, deafen, the speaking tracker,
which turns on at the first frame, holds 250 ms and turns off at End),
`session` (one bridge session over a `VoiceConn` seam; the real one is
wtransport), and `call` (the controller: the state machine idle →
requesting ticket → connecting → connected, the rejoin ladder, and failure
reasons in the web's words). The sending side (gate, sender, the mic's
pending samples, the connection) and the playout are behind separate locks.
The audio thread's `render` therefore waits only on a packet's push, never
on an Opus encode or a datagram send.

### 3.3 Playout, simplified from docs/94

Per speaker: packets keyed by seq; the first packet of a transmission
anchors `play_at = arrival + target`; each 10 ms tick takes the packet
whose seq is due, decodes it, or — missing — conceals with Opus PLC up
to 120 ms, then silence. Target = 20 ms + the 0.98 quantile of lateness
over the last 2 s, clamped 30–400 ms, seeded 60 ms. It is fixed for a
transmission, so a change lands in the pause before the next one (no
pitch-period cutting). A
seq that restarts (native Mumble) re-anchors by arrival. A fresh decoder
per transmission (docs/80 §12.8). The mixer sums speakers × gain and
soft-limits at −1 dBFS. An audio callback rarely asks for exactly one
10 ms block: 512 and 1024 frames are common, and a Bluetooth route
changes the size. When a callback needs several blocks, they are built
10 ms apart, the last one at the callback's time.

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

### 3.5 One room session, one set of devices

`CallAudio` and `CameraCapture` each push to the `RoomWatcher` they were
built with. A room session started again (the PlayerCard's Retry, a relay
switch, Start a call's mint) is a new watcher, so `CallModel` drops both
when its watcher changes or stops. It also builds a fresh `CallAudio` for
every join, because an engine left over from an Unmute has voice
processing on its input and would record while listening.

### 3.6 The web's R91 call on iOS (IV10–IV14)

docs/95 is the design; D18–D27 say how it lands on iOS. The pieces:

- **Engine**: `RoomConfig.mint_call` and `publish_secret`
  (`room_new_call_url`), R91's two events (D27), a viewer's identity
  channel (`watch_room_with_identity`) so a room session attaches a
  broadcast published elsewhere and detaches it without leaving, and the
  peek (`room_peek_url`, `dial_peek_pinned`, one uni stream of
  `RoomPeek` records).
- **Core**: `RoomWatcher.start(…, mint_call, create_secret,
  publish_secret, creator_token_hex)`, `share_attach` / `share_detach`,
  `end_room`; `RoomView.voice_private` and `creator_token_hex`,
  `VoiceMember.listening`; `RoomPeeker` with `PeekListener` (`on_peek`,
  `on_closed(Unavailable | Lost | Ended)`).
- **Swift**: `CallModel` (D19), `CallStage.swift` (`CallPeopleTiles`,
  `SelfCircle`, `FaceColumn`, `SharerFace`, `PhoneScreensPage`,
  `InviteCard`, `ScreensSwitch`, the microphone and volume sheets),
  `CallLobby.swift` (`PeekModel`, `CallLobby`, `CallEnded`),
  `CallCopy.swift` (the web's words), `RoomPlayerScreen` (the entry
  states and the stage), `PeopleSheet` (D24), `AppRouter.Screen.call` and
  the Watch tab's row (D26).

## 4. Out of scope

- **Voice and cameras while broadcasting from the phone.** The
  broadcaster's room session (`Broadcaster`) is separate from the room
  player's; joining the call from the Live screen is a follow-up.
- RNNoise, the learned gate, Hear yourself, per-face "Hide camera for
  you", dragging individual faces anywhere (the column moves as one), the
  iPad's Focus columns from docs/93 §5.5 (the iPad uses the phone design
  at a larger size).
- From the web's R91 (docs/95): "Share from the desktop app" (the iOS
  share is the phone's own screen), the circles' free-band placement
  beside several screens (`screenFaces.ts`; the iOS column stands at one
  edge over the screens) and "Move faces to the side", the remembered
  spots of dragged faces, the room grant a reloaded tab keeps (the app
  has no reload; Rejoin keeps the creator grant), and the lobby's
  microphone and camera toggles (the web has none either).
- R93's call telemetry ([docs/97](97-call-telemetry.md)): the lobby's
  "Send anonymous diagnostics" box and the per-participant call session.
  The native apps report no call telemetry (docs/97 OD5); the iOS call
  watcher asks for cameras, so the relay sends it the TelemetryHello
  (0x70), and the engine skips it at the current seq without a resync.

## 5. Rejected

- **A Stream / People pager on the phone** (docs/93 P3 as built for the
  web): see D12.
- **Interactive glass on the call buttons**: docs/70 §10 row 4 still
  holds — `.interactive()` takes the touch and the `Button` never fires.

## 6. Risks

- Stream audio is outside the echo canceller (D3).
- Voice processing changes the output route's volume and ducks other
  audio; the ducking is set to its minimum and measured in IV9.
- Real-time rendering calls into Rust from the audio thread. `render`
  takes only the playout's lock, which a received packet's push holds
  briefly. The mic's encode and send run under the sending side's own
  lock (§3.2).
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
| **IV10** | Engine and core for R91 (D23, D25–D27): the call mint, the two events, attach and detach from a viewer's session, the peek, `end_room` | Engine tests: the call mint URL and its 404/429 lines; privacy and the listening set reach `RoomSummary`, a RoomState clears them, a session without voice skips them; identity → attach, None → detach with the room session kept. Core tests: `listening` only on gawk members; the peek reader (records, ended, no record in 5 s ⇒ Unavailable, a close after records ⇒ Lost). The env-gated relay test peeks a call room and mints one |
| **IV11** | Voice in a call (D19) and the bar (D22) | UI test: in the call listening at once, the listening line, Unmute → the microphone toggle, the settings sheet's notice |
| **IV12** | The stage (D20, D21) and People (D24) | Unit tests: the layout a call picks for 0/1/2+ screens, the phone page and the remembered choice; a tap in All screens makes the screen big; a room without cameras keeps its layout. UI tests: the others edge to edge with you in the corner, the column over one screen, People with no Voice section |
| **IV13** | Share screen (D23) | UI test: Share screen in a room with one stream makes two, the upright phone's page with tabs; Stop sharing makes one again |
| **IV14** | The lobby, the after-call screen and Start a call (D25, D26) | Unit test of the "who is here" lines (the web's cases); UI tests: a call link shows the lobby with who is there, Join call; Leave shows who is still there and Rejoin goes back in; Start a call opens the invite card on a relay with `-room-calls` |
| **IV9** | Owner's device pass | Talk and listen on a device with a headset and on the loudspeaker; camera on, switched, rotated; a web participant sees and hears the phone; a call link's lobby, Unmute's permission prompt, Share screen with ScreenCaptureKit while in the call, and Start a call on a relay with `-room-calls`; Hold to talk held while voice fails or Leave is tapped with another finger stops transmitting, and the bar fades again |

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

**2026-12-07, IV10–IV14 (R91's call on iOS).**

- **The Rust half ran against a real relay first**: `call_relay.rs` peeks
  the fixture call (count, names, caps), sees an unknown code come back
  Unavailable, starts a call with `call=1`, peeks it with its one person,
  ends it and sees the peek end.
- **The UI tests drive every scene in the Simulator** (`CallUITests`): the
  lobby with "Cam is here"; the call joined listening with the listening
  line and Mika's ring lit; Unmute through iOS's permission alert to the
  microphone toggle; the microphone settings' notice; People with no Voice
  section; Leave to "1 person is still there" and Rejoin; the camera on;
  one screen big with the faces in a column and the sharer's face on it;
  Share screen (the test source) to two screens on the upright phone's
  page; Start a call to the invite card. Screenshots: the
  `ios-screenshots-iPhone` artifact.
- **Found on the way**: a `guard` around an awaited call that could fall
  through; the Simulator's permission alert has two "Allow" buttons; the
  first stage layout let the listening line cover your circle and the
  bottom row's chips, and drew a sharer's face twice on the phone's page.
- **Not measured**: Share screen with ScreenCaptureKit on a device while
  voice runs, and Start a call against a production relay (the reference
  deployment has calls off). IV9.
