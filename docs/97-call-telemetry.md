# R93 — Calls in telemetry, asked first

**Status**: designed 2026-12-07 on a design canvas; CT1 to CT5 built the
same day, with CT6's docs and terms (§9, §12). Open: CT6's e2e step and
the owner's pass. D15 ("What is sent" in place) was designed after the
first build and built the same day. The owner's decisions are in §2. Each one was built as
recommended and is open for the owner to change.

**Design canvas**: <https://claude.ai/artifact/9fwPANxbSLGpRvk4q2fDfE>
(private to the owner until shared from its Share menu). Boards 1 to 3 are
the box in the lobby, a new card before a call starts, and the lobby on a
phone. Boards 4 and 5 are the dashboard's call view and its list of calls.
Where this document and a board disagree, this document is the decision.

**Scope**: the web app's call lobby, a new start card on `#/call`, the
room view's collectors (`gawk-app/src/features/room`, `lib/telemetry.ts`,
`transport/camera-publisher.ts`, `features/room/camera/facePipeline.ts`),
one room event and one telemetry role (`gawk-server/wire` and its two
mirrors), the relay's room route, and `gawk-telemetry` (ingest, rollup,
read API, rules, MCP and dashboard). Rooms without cameras do not change.

---

## 1. Why, and what "done" means

R89 and R91 made calls, and telemetry never heard of them. The store had
217 viewer and 31 broadcaster sessions over the week before this design,
and not one camera, face or voice session (2026-12-07,
`SELECT role, count(*) FROM rollups …`). It is not because the relay
withholds anything: every camera publish and face subscribe already gets a
`TelemetryHello` (`internal/transport/server.go`, the publish and
subscribe routes). The app throws them away:

- `CameraPublisher.readServerMessage` drops the hello in its `default`
  branch ("Telemetry … not a camera's business");
- `FacePipeline.start` connects without `onTelemetryHello`, so the
  transport parses the hello and discards it (`facePlayer.ts` says a face
  does not report, on purpose);
- voice talks to the Mumble bridge, which has no telemetry, and the voice
  playout's per-speaker stats (`PlayoutSpeakerStats`, docs/94 D12) are
  computed every 500 ms and read by nobody;
- the stream tiles of a call do report, as viewers in a room, with nothing
  that says the room was a call.

A call is also more personal than a stream: a face, a voice, a few people
who know each other. docs/33 chose always-on collection for streams (§7,
"opt-in reliably lacks data from the one viewer having the problem"). The
owner's request for calls is the opposite: **ask before the call**. This
milestone does both: it asks, and for the people who say yes it makes a
call something telemetry can see whole.

### Milestone acceptance criteria

| Goal | Verified by |
|---|---|
| Before starting or joining a call the person sees a quiet box under the button, ticked the first time, and their choice is remembered in this browser | CT3 unit tests (lobby, start card) |
| A call with the box unticked sends **zero** telemetry requests from the page: no call session, camera, face or stream-tile batch | CT3 unit tests on the gate; CT6 e2e assertion on the ingest |
| With the box ticked, the call session, the camera and each face report, stamped with the room key, the page's chain and a `media` tag | CT4 unit tests; CT6 e2e |
| Rooms without cameras report exactly as before, with no box | the existing room and telemetry suites pass unchanged |
| The relay gives a participant of a call a telemetry identity of its own, keyed by the room key, only when the fleet collects telemetry | CT1 golden vectors in three copies; CT2 relay tests |
| The service accepts the call session, stores `media`, lists calls, shows one call by participant and diagnoses voice concealment, camera codec swaps and slow faces | CT5 tests (ingest, rollup, read API, rules, MCP, UI) |
| The terms say calls report only while the box is ticked, and that it starts ticked | the terms test |
| "What is sent" says what is and is not collected in two sentences without leaving the lobby or the start card | CT3 unit tests (opens, closes, changes nothing, links to the full terms) |

---

## 2. Owner decisions (recommended, built as recommended)

| # | Question | Decision |
|---|---|---|
| OD1 | Is the box ticked the first time, and how loud is it? | **Ticked, and quiet** (owner, 2026-12-07, after the first build: "less prominent … it shouldn't jump to users' face and it should default to checked"). *Revised: the first build had it unticked, as a bordered panel between the name and the button.* The choice is remembered on the device (`gawk:call-diagnostics`, `on` or `off`) and prefilled next time, so someone who unticked it once finds it unticked. |
| OD2 | What does the box cover? | **Everything the page reports while it is in a call**: the call session, the camera, every face, and the stream tiles watched in the call. One box, one meaning. Streams outside calls keep docs/33's always-on collection. |
| OD3 | Where is the box for someone starting a call? | **On a new start card at `#/call`**, before the room is minted (board 2): name, the box, Start call. Until now `#/call` minted at once when a name was remembered, so there was no moment to ask. This adds one click to starting a call. |
| OD4 | Can the choice change mid-call? | **Not in this pass.** It applies from the next join. Turning it off mid-call is simple (stop the collectors); turning it on needs hellos the page already discarded. Left for the owner's pass. |
| OD5 | Native apps in a call (the iOS app, the desktop apps' room view) | **Out of scope.** They report no call telemetry, as today. The iOS app's wire crate learns the new event so it skips it knowingly. |

---

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **A call is a room with `RoomCapCamera`**, as docs/95 D1 says. The gate opens only there; a room without cameras never consults it. | One definition of a call, already on the wire. |
| D2 | **The box.** One line under Join call in the lobby and under Start call on the start card, centred, in the hints' size and muted colour, with no border or panel: a small real `<input type="checkbox">` inside its `<label>` "Send anonymous diagnostics", then "· What is sent", which opens a small panel in place (D15). Submitting the form saves the choice, ticked or not. *Revised 2026-12-07 (OD1): it was a bordered panel between the name and the button with a line of its own; boards 1 to 3 were redrawn.* | OD1. The lobby is where a call is joined; the start card is the only moment before a call is started. |
| D3 | **Paths that skip the lobby use the remembered choice, and a choice never made reports, as the box starts ticked.** A tab holding a grant (the creator reloading, a desktop app's "Open room view"), Rejoin from the after-call screen, a relay too old to peek, and the broadcaster page's own room. Only `off` closes the gate. *Revised 2026-12-07 (owner: "they report too"); the first version treated a choice never made as no.* | The box's default is yes (OD1), and a path without the box takes the default. Someone who unticked it once in this browser stays unticked on every path. |
| D4 | **The gate is one store value, read at `begin()`.** `useCallTelemetryGate()` returns whether the room view may report: the room is not a call, or the remembered choice is `on`. Every collector the room view owns checks it before `begin()`, so a closed gate means `begin()` is never called and the collector makes no request at all (docs/33's "off means off"). | One place to get right, and the existing collector property does the rest. The room's capabilities are known from the first RoomState, before any tile, face or camera dials. |
| D5 | **`media` on the batch envelope**: `"call"` for the call session, `"camera"` for a camera publisher or a face, absent for a stream. Optional, so a released app sends nothing new. The service validates it against those two values and keeps it on the session's meta line, the rollup, the history row and the live view. | The token's role says which side of a broadcast a session was on; it cannot say what the broadcast was. Old services decode with unknown fields ignored, so a new app does not break them. |
| D6 | **The camera reports as a broadcaster with `media: "camera"`.** Its stats (`CameraStats`) are what the D31 rule already measures plus counters: codec, median encode latency over the last 10 frames, frames held in the encoder, frames encoded and sent per second, width and height, keyframes, swaps so far. A swap is an event, `camera-codec-swap`, with `from→to` as its detail. | The relay already mints this session and records its `publisherSessionId`, so the relay's view joins it. |
| D7 | **A face reports as a viewer with `media: "camera"`**: received and decoded frames per second, frames dropped by the reorder, the time from dial to first picture, and reconnects. One session per face attempt, as the relay sees it. | Same reason; one face per session matches `/statusz`. |
| D8 | **The call session: one per room connection, role `participant`, keyed by the room key.** It carries what no media session can: voice heard (concealment, stalls, late packets, delay, from `PlayoutSpeakerStats` summed over speakers), the voice state (off, listening, microphone, deafened), and how many faces are shown and live. Events: `voice-join`, `voice-leave`, `mic-on`, `mic-off`, `camera-on`, `camera-off`, `room-ended`. | Voice is the part of a call people notice first, and it rides the bridge, which has no telemetry. The room session is the one session every participant of a call has. |
| D9 | **Its identity is a new room event, `RoomEventTelemetryHello` (0x70)**, in a new 0x70–0x7F telemetry range. Payload: the `TelemetryHello` body (flags, report interval, the 24-byte token, the 6-byte room key) and a uint16-length advertised ingest URL (0 for none). Out of sequence. Sent by the home pod's room registry right behind the RoomState and rosters of each join, to a participant whose hello asked for `RoomCapCamera`, in a room with cameras, when the fleet collects telemetry. Never again on a resync: the client keeps its session. | Every shipped parser skips an unknown event kind (docs/95 D13), so no released client breaks. The URL rides along because the room session gets no `TelemetryEndpoint` record. The token cannot be used for a broadcast: the role is in its tag. |
| D10 | **`participant` is a third `TelemetryRole`**, accepted by `ValidTelemetryRole` and minted only by the room route. The service learns its fields. A service older than this rejects its batches with a 400, which the collector drops without retrying: those sessions are lost until the service is upgraded, and nothing else is affected. | The role is bound into the token's tag, so a call session's token cannot submit viewer or broadcaster records, and the reverse. |
| D11 | **Only home mints, and a participant whose room stream a PoP proxies gets no hello.** Home's registry runs every room's control stream, linked or direct (`runRoomControl`), and a PoP never mints a `participant` token (`popsrv` refuses the role). But a linked session never gets `RoomCapCamera` (docs/93 D3: its viewers dial the PoP, which holds neither the ticket key nor the rooms), so its room is no call to its client, and a hello there would start a call session the consent gate was never asked about (D4). *(Corrected in the build: the draft said a linked participant gets the same hello.)* | One place that mints; and the hello goes exactly where the client treats the room as a call. |
| D12 | **The service sees a call as a room whose sessions include `media` `call` or `camera`.** `GET /v1/history/calls` lists them (key, start, length, participants reporting, cameras, worst voice concealment, findings); the room page (`#/room/<key>`) groups a call's sessions by participant (the chain ID) instead of by broadcast (boards 4 and 5). MCP gains `list_calls`, and `list_sessions` rows carry `media`. | A call's question is "who had a bad time", and a person is one chain. The room key is the HMAC of the code, so no code or name ever reaches the dashboard. |
| D13 | **Three rules.** `voice-concealment` (participant): over 2 % of heard voice concealed for at least 60 s of samples; `camera-codec-swap` (camera): the encoder was replaced, naming the families; `face-low-fps` (face): median decoded rate under 15 fps over a minute of live samples. Each says which side it points at. | The three call failures the docs already name: docs/94's late voice, docs/93 D31's Firefox encoder, and a face path that cannot keep up. |
| D14 | **No names, no picture, no audio.** Nicknames, participant IDs, the room code and any frame byte stay out of every batch; participants are numbered on the dashboard in the order they joined. The terms' telemetry paragraph says calls report only when the box is ticked. | docs/33 D8, and what the box promises. |
| D15 | **"What is sent" opens a small panel in place, not the terms.** A real `<button>` (`aria-expanded`) that opens a panel above the line, in the style of the call bar's popovers, and closes on a second press, Escape or a press outside it. It says, in two sentences: "How the call is running for you: picture and sound quality, lag, dropouts and errors, whether your mic and camera are on, and your browser and system." "Never what you say or show, your name or your IP address." Under them, a "Full terms of use" link to `#/terms`, which covers retention and the rest. *Revised 2026-12-07 (owner: more concise and human; no retention line, the terms cover it).* Opening it changes nothing: not the box, not the form. *Added 2026-12-07 (owner: "keep it high-level/generic so that it covers all we really collect but in few sentences tops"); the first build linked to `#/terms`.* | A link to the terms left the lobby, landed at the top of fourteen sections with the answer in the seventh, and on a deployment with its own `termsUrl` could show a document without that paragraph at all. Two sentences stay true whichever terms a deployment serves, because they describe what this app's collectors send (§5.3, §5.4, docs/33's stream stats), not a policy. Every field the collectors send falls under one of the first sentence's headings. Retention is left to the terms: it is the deployment's setting. |

---

## 4. Where it plugs into the existing code

- **Gate**: `features/room/telemetryConsent.ts` (the stored choice and
  the gate), read by `RoomView` and handed to `RoomTile`
  (`useViewerConnection`'s `telemetryAllowed`), `RoomCamera` and the face
  pipeline factory.
- **Lobby**: `lobby/CallLobby.tsx` (the box), `lobby/lobbyCopy.ts`
  (words). **Start card**: `lobby/CallStart.tsx`, mounted by
  `CallStarter.tsx` before it builds the call target.
- **Camera**: `transport/camera-publisher.ts` parses the hello and the
  endpoint and calls `onTelemetryHello`, `onTelemetryEndpoint` and
  `onStats` once a second; `camera/cameraTelemetry.ts` wraps the publisher
  factory so each publisher session gets a collector (`callReporter.ts`).
- **Face**: `camera/facePipeline.ts` passes `onTelemetryHello` and
  `onTelemetryEndpoint` to the transport, keeps counters and owns one
  collector (`callReporter.ts`) per pipeline attempt.
- **Call session**: `features/room/useCallTelemetry.ts`, fed by the room
  session's `onTelemetryHello` and sampling voice
  (`VoicePlayout.stats()`) and the stage every report interval.
- **Wire**: `gawk-server/wire/room.go` (`RoomEventTelemetryHello`),
  `telemetry_token.go` (`TelemetryRoleParticipant`); `wire.ts`; the Rust
  `crates/wire/src/room.rs`. Golden vectors byte-identical in all three.
- **Relay**: `internal/roomsrv/registry.go` `Join`, behind the rosters, through a minting hook the transport fills from the telemetry key (`internal/transport`).
- **Service**: `internal/ingest` (role, `media`), `internal/schema`
  (participant and camera fields), `internal/sessions` and
  `internal/rollup` (`media`), `internal/readapi` (`/v1/history/calls`),
  `internal/rules` (D13), `internal/mcp` (`list_calls`), `ui/` (the call
  list and the participant grouping).

---

## 5. Mechanism

### 5.1 The stored choice

`gawk:call-diagnostics` holds `on` or `off`; anything else, an unreadable
store or nothing at all reads as not chosen, which the gate treats as yes
(D3), as the box starts ticked. An answer the store refuses to save is kept in
memory for the page's life, so an untick still closes the gate there. The lobby and the start card prefill the box from it and write it
when their form is submitted.

### 5.2 `RoomEventTelemetryHello` (0x70)

```
  room event header (version, 0x15, seq u32, kind 0x70)
  flags        u8      bit 0: enabled; bits 1-7 reserved, must be 0
  intervalMs   u16     the report interval
  token        24 B    TelemetrySessionToken, role "participant"
  roomKey      6 B     the room's HMAC'd key (the RoomState key)
  urlLen       u16     0..512
  url          urlLen  the fleet's advertised ingest URL, https or http
```

Strict like every other room event: reserved bits, a short or trailing
record, a URL over 512 bytes or a non-UTF-8 URL are errors.

### 5.3 The call session's sample

```json
{ "voice": "listening", "deafened": false, "speakers": 2,
  "heardMs": 1980, "concealedMs": 12, "stallMs": 0, "latePackets": 1,
  "bufferedMsMax": 64, "targetMsMax": 60,
  "facesShown": 2, "facesLive": 2, "cameraOn": true, "streamsShown": 0 }
```

`heardMs` (decoded), `concealedMs` (lost plus expanded), `stallMs` and
`latePackets` are the change since the previous sample, summed over
speakers; `bufferedMsMax` and `targetMsMax` are the largest over speakers
now. `voice` is `off`, `listening` or `mic`. `visibility` is added as
every collector does.

### 5.4 The camera's and a face's samples

A camera (`role: broadcaster`, `media: camera`), once a second:

```json
{ "codec": "vp8", "encodeLatencyMs": 16, "held": 0,
  "encodedFps": 29.9, "sentFps": 29.9, "width": 640, "height": 360,
  "keyframes": 3, "swaps": 2 }
```

`encodeLatencyMs` is the median over the last 10 frames (the D31 window),
`held` is `Encoder.held` now, `keyframes` and `swaps` count from the
session's start. Each swap is also an event, `camera-codec-swap`, detail
`avc1->vp09`.

A face (`role: viewer`, `media: camera`), once a second:

```json
{ "receivedFps": 29.6, "decodedFps": 29.4, "framesDecoded": 1780,
  "droppedFrames": 2, "firstFrameMs": 412 }
```

`firstFrameMs` is the time from dial to the first picture, absent until
there is one; `framesDecoded` and `droppedFrames` count from the session's
start.

### 5.5 The service's view

- The rule `voice-concealment` sums `concealedMs` and `heardMs` over a
  participant session's samples; it fires at over 2 % once at least 60 s
  of voice was heard, warn, and over 8 %, bad.
- `camera-codec-swap` fires, warn, on any `camera-codec-swap` event and
  names each swap from its details.
- `face-low-fps` fires, warn, when the median `decodedFps` over a face
  session's live samples (`receivedFps` > 0) is under 15 with at least 30
  such samples.
- `GET /v1/history/calls?from=&to=&limit=` returns one row per room key
  with any session whose `media` is `call` or `camera`: `roomKey`,
  `startedAtMs`, `endedAtMs`, `live`, `participants` (distinct chain IDs of
  `call` sessions; sessions without a chain count one each), `cameras`
  (camera publisher sessions), `voiceConcealedPct` (worst participant),
  `severity` (worst) and `findings` (distinct rule IDs).

---

## 6. What is not in this pass

A mid-call switch (OD4); screen shares started from a call (they do not
report today, in or out of calls); voice capture statistics (none exist);
the native apps (OD5); the relay's `/statusz` naming call sessions.

---

## 7. Rejected

- **An unticked box in a panel between the name and the button**: the first build. The owner found it too prominent and wanted it ticked (OD1).
- **One box per kind of data** (voice, cameras, streams): more boxes,
  same answer, and nobody can tell them apart in a lobby.
- **Reusing the viewer role with the room key as the broadcast key**: it
  works without a wire change, but a call session's token would also be a
  valid viewer token for any broadcast whose key happened to equal the
  room key, and the store would file call sessions under a broadcast.
- **Folding voice into the camera session**: half the people in a call
  have no camera.

---

## 9. Chunks

| Chunk | What | Acceptance |
|---|---|---|
| CT1 | Wire: `RoomEventTelemetryHello`, `TelemetryRoleParticipant`, in Go, TS and Rust | golden vectors byte-identical; reserved bits, short, trailing and long URLs rejected; an older parser skips 0x70 |
| CT2 | Relay: the room route sends it (D9, D11) | relay tests: sent in a camera room with telemetry on; not without cameras, not without the key; the token verifies as `participant` against the room key |
| CT3 | App: the stored choice, the box in the lobby, the start card, the gate on every room collector | unit tests: ticked first time, under the button, remembered, prefilled; "What is sent" opens and closes in place and changes nothing; closed gate → no `begin()` and no request from tiles, camera, faces or the call session; rooms without cameras unchanged |
| CT4 | App: camera, face and call session collectors (D6–D8) | unit tests: each begins on its hello, samples its stats, stamps `roomKey`, `chainId` and `media`, finishes on end |
| CT5 | Service: role, `media`, fields, `/v1/history/calls`, the call view, three rules, `list_calls` | Go and UI tests for each |
| CT6 | Docs, terms, gotchas; the e2e step | terms test; e2e with the box unticked sees no ingest request |

---

## 12. Build notes

Where the app's build (CT3, CT4) differs from §4 and §5, and why.

- **The camera's collector is in a factory wrapper, not in
  `cameraController.ts`.** `camera/cameraTelemetry.ts`
  (`reportingCameraPublishers`) wraps the controller's `createPublisher`
  dep in `RoomCamera.tsx`, so each publisher session gets its own reporter
  and the controller's state machine is unchanged. A face's collector is in
  its `FacePipeline` (one per attempt), not in `facePlayer.ts`, whose policy
  is unchanged. Both use `features/room/callReporter.ts`, which builds the
  collector only when the gate is open at the hello.
- **One chain per page per room** (`callChainId` in `telemetryConsent.ts`):
  the call session, the camera and every face of one page in one call carry
  the same `chainId`, so D12's per-participant grouping holds them
  together. The collector gained `setChainId()`, which pins the chain so
  `begin()` keeps it. Stream tiles keep their own chain, as before.
- **A face sample has no `reconnects` field** (D7 names it, §5.4 does not):
  each attempt is its own session, so reconnects are counted as sessions.
- **Fields absent while unknown**: a camera's `codec` and `encodeLatencyMs`
  are left out between encoders and before the first frame, like a face's
  `firstFrameMs`. Every sample carries `documentHidden` and
  `documentHiddenMs`, as every collector's does.
- **Session ends**: camera and face sessions end with an `ended` event whose
  detail is how they ended (`off`, `ended 4000`, `encoder`, `closed`, a close code,
  `not playable`), and a final batch.

Where the relay's and the wire's build (CT1, CT2) differs, and why.

- **The hook is installed by `SetRooms`, not by `serve`.**
  `roomsrv.Options.CallTelemetry` (a `CallTelemetryFunc`) exists for
  tests, but production fills it the way it fills the resume-token
  credentials: `transport.(*Server).SetRooms` calls
  `reg.SetCallTelemetry(s.callTelemetry())`, which is nil without a
  telemetry key. So every registry the transport serves, in `serve` and in
  the test relays alike, gets the same hook, and no new knob exists: the
  hello rides `-telemetry-key`, `-telemetry-report-interval` and
  `-telemetry-advertise-url`.
- **Linked participants get no hello** (D11 as corrected above):
  `sendTelemetryHelloToLocked` gates on `wantCamera`, which a session over
  a PoP's link never has. `TestCallTelemetryHelloWithheld` pins it.
- **Cameras turned on mid-call give no hello to those already joined.**
  The hello goes with a join only (D9); a static room whose cameras are
  switched on resends everyone a RoomState with the camera bit, but a
  participant joined before that reports no call session until it rejoins.
- **The Rust vectors are in `crates/wire/tests/golden.rs`**, beside every
  other room vector, not in `src/room.rs`. `TelemetryHello` gained
  `Default` so `RoomEvent` keeps deriving it. The desktop engine's room
  match already skips unknown and uninteresting kinds through its catch-all
  arm, so it needed no change; the iOS room watcher's skip test now sends a
  0x70 too (OD5).

Where the service's build (CT5, `gawk-telemetry`) chose something this
document left open, or adds to it.

- **The concealed share** is `concealedMs / (heardMs + concealedMs)` summed
  over the session: the concealed part of the voice timeline the listener
  played, so it stays within 0–100 %. `heardMs` (decoded) does not include
  concealment, so "of heard voice" needed a denominator; this is the one the
  glossary already recommends for loss ratios. The 60 s minimum is on
  `heardMs`.
- **Rules are scoped by media as well as role.** `Rule.Media` (and `media`
  in `/v1/rules`) names the media a role-scoped rule runs on; every docs/13
  playbook row is a stream rule (empty media) and stays out of a camera,
  face or call session, whose premises (the stream funnel, the 500 ms GOP)
  do not hold. A call session therefore lists only its own rule as passed
  or unavailable. Broadcast-scope rules are unchanged.
- **The call facts come from one accumulator** (`rollup.CallFacts`), over
  the stored timeline for `diagnose()` and the stored verdict, and batch by
  batch on the live page, where a face's median is over its newest 120 live
  samples.
- **The rollup row** gains `media`, `voice` (the summed voice deltas and
  `concealedPct`, absent unless the session reported a voice field) and, for
  a camera that swapped, `config.codecSwaps` (`avc1->vp09, vp09->vp8`). A
  face's `decodedFps` and `firstFrameMs` are series, its `framesDecoded` and
  `droppedFrames` counters; a camera's `encodedFps`, `encodeLatencyMs` and
  `held` are series and `swaps` a counter; its `width`/`height` give the
  row's resolution.
- **History rows** gain `chainId`, `topFinding` (the worst finding's rule
  ID) and, on rows with a room key only, `metrics` and `labels`: the numbers
  the call view's participant cells are drawn from. `/v1/history/sessions`
  takes `media=call|camera|stream`.
- **A call session is never a broadcast.** Its `broadcastKey` is the room
  key, so participant rows are left out of `list_broadcasts`, the history
  broadcasts list and the fleet timeline; faces and cameras are left out of
  `fleet_summary` and of role-filtered trends and cohorts (`role=any` keeps
  them). The live page still shows a call's participant sessions as a card
  under the room key, because the projection is keyed by `broadcastKey`.
- **`list_calls`** returns the same page as `/v1/history/calls`, with a
  default limit of 50 (the MCP row limit) instead of the history lists' 200.

- **The broadcaster page's own stream is not gated.** A room made with
  cameras from `#/broadcast` is a call, and its room view's collectors
  follow the gate (D3), but the broadcaster's own publish session is a
  stream and keeps reporting as docs/33 says. Its embedded room view has no
  lobby, so a broadcaster who never answered the box reports from the
  call's faces, camera and call session too (D3), and one who unticked it
  in an earlier call reports none of them.

- **A room that turns its cameras on mid-life closes the gate for stream
  tiles already reporting** (round 1 review of #942). Such a room becomes a
  call; with `off` stored, a tile that began under the stream rule finishes
  its session at once (its samples so far go out once) and begins nothing
  more until a hello arrives with the gate open (in practice, the tile's
  next reconnect after the room stops being a call).
