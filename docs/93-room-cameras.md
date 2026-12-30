# R89 — Cameras in a room: a call with faces

**Status**: designed 2026-11-27 with the owner on a design canvas, and
the open decisions answered by the owner the same day (§2). Revised
2026-11-29: cameras are a per-room choice made when the room is created,
off by default, as voice is (OD21, OD22, D25). CM1 (the wire), CM2
(the relay) and CM7 (moderation and policy) are built; §4 and §5.2 were
revised from the code in CM2, and D12, D23, D25 and §9's CM7 row from
the code in CM7. CM7's calibration on faces was **not** run (§11).
CM3 to CM6 (the app) and CM8 (the e2e steps) are built; CM8 was the first
time the relay and the app ran against each other and in a real browser,
and what that found is in §11.2.
**CM0, the measurement spike**, was meant to gate everything else; the
owner chose to build first (OD24). It ran on 2026-11-29 on the build host,
in headless Chromium only, and covered what that host can show (§11.0):
nothing it measured contradicts D5, D8 or D10, and the rows that decide
them (lip sync against voice, phones, Firefox and Safari, picture
quality, a mobile network, echo) are not measured and fall to CM9.

**Design canvas**: <https://claude.ai/artifact/Uo9sCZYWinfVEgQWfxQKRY>.
The canvas is private to the owner until shared from its Share menu. The
boards this document builds on are C (Focus), C2 (Focus with four
streams), C3 (nobody streaming), C4 (Grid with four streams) and the
shared join card. Boards P1, P2 and P3 are the three phone layouts; the
owner chose P3 (OD23). Boards A, B and D are the
directions that were not chosen (§8). The boards were not rendered or checked while they were
drawn, so their spacing is a sketch, and the stream and camera content
in them are placeholders.

**Scope**: the web app's room view (`gawk-app/src/features/room`), a
camera publish path in `gawk-app`, the room control protocol
(`gawk-server/wire/room.go` and its two mirrors), the relay's room
registry (`gawk-server/internal/roomsrv`) and its options, the room's
camera setting (`/room/new`, the public `gawk-server/rooms` package and
the `Room` CRD, the rooms file, the `gawk-admin` room form), a ticket
check on `/publish` and `/subscribe` for camera broadcasts, and the
screening path (`gawk-server/screening`, `gawk-sampler`, `gawk-admin`).
No change to the media wire, the hub, the Mumble bridge, the desktop
broadcasters or the iOS app (§7).

---

## 1. Why, and what "done" means

A room with voice (R42, R79) is already most of a call: people join by
code, talk through the room's Mumble channel, and watch each other's
streams. Two things are missing. Nobody can see anybody, and a room in
which nobody streams is an empty stage with a voice dock.

The owner expects both kinds of call: friends talking with cameras on
and no stream at all, and friends watching one or several game streams
together. This milestone adds a camera to a participant and one layout
model that covers both, without a second "meeting mode".

A camera is a small broadcast. The relay path that carries a game stream
(publish, keyframe cache, fan-out, cascade) carries a camera unchanged.
What is new is the control-plane fact "this broadcast is Alice's
camera", the capture and encode profile, and the room view.

### Milestone acceptance criteria

| Goal | Verified by |
|---|---|
| A participant turns their camera on and off from the room; others in the room see it within the time CM0 measures as achievable (target: under 1 s from the click) | CM3/CM4 component tests; CM8 e2e with Chrome's fake camera device; CM9 owner pass |
| With no stream in the room, people fill the stage as tiles (canvas C3). When a stream arrives, they become bubbles and the stream takes the stage | CM5 component tests for both states and the change between them |
| In Focus, the focused stream fills the window, other streams are thumbnails on the right edge with their streamer's face on the thumbnail, and everyone else is a bubble on the left edge with the current speaker enlarged (canvas C2) | CM5 component tests; CM9 owner pass |
| In Grid and Fit, each streamer's face sits on their own tile and everyone else is in a left column that covers no stream (canvas C4) | CM5 component tests |
| A face never appears twice on screen | CM5 component test over every layout with one streamer who has a camera |
| Turning a camera on or off, or a participant leaving, never interrupts any stream's playback | CM4 component test (the fake viewer sessions: no re-dial); CM8 e2e reads `/statusz` |
| Camera video and voice stay inside the lip-sync window D10 sets | CM0 measurement; CM9 repeat on the reference deployment |
| A room at the camera cap on the weakest device CM0 tests keeps every stream at its frame rate | CM0 measurement |
| Nothing changes when cameras are off on the relay: no capability, no UI, no new relay behaviour, the room records byte-identical | CM2 off-path test (the docs/44 RM2 shape); CM5 component test |
| The creator of a dynamic room chooses whether it has cameras, with a checkbox that starts unchecked every time; a room created without them, on a relay with cameras on, is the room of the row above | CM2 tests (`/room/new` with and without `cameras=1`); CM5 component test; CM8 e2e with one room of each kind |
| A room's camera setting survives a home move, and a relay with cameras off ignores the request | CM2 home-move test (the setting is restored from the CR); CM2 off-path test |
| A client that does not ask for the camera capability (desktop broadcaster, iOS app, an older web app) sees the room exactly as today | CM1 vectors; CM2 test with a capability-less session beside a camera |
| After a room-session reconnect or a home move, a camera that was on comes back by itself as a new broadcast | CM3 component test; CM2 home-move test |
| A gawk ban or kill, a room removal, or the participant leaving ends their camera at once, and a killed camera does not come back in that room session | CM2 tests; CM8 e2e |
| Removing or banning a participant closes the camera sessions they are watching, on every pod, without relying on their client | CM2 unit test; CM8 `e2e-cluster` step with a viewer on an edge pod that ignores the removal and then dials again with its old ticket |
| A camera can be watched only by someone in its room: a `/subscribe` to a camera without a valid view ticket for that room is refused on every pod, and `#/view/<id>` of a camera shows nothing | CM2 unit tests (no ticket, expired, another room's ticket); CM8 `e2e-cluster` step against an edge pod |
| A phone browser can turn its camera on, pick front or back, and see the call in a layout made for its width | CM6 component tests at phone width; CM9 owner pass on a phone |
| Cameras are screened by `gawk-sampler` from the first release, and a flag says it is a camera | CM7 tests in `gawk-sampler` and `gawk-admin` |
| Faces are big enough to recognise and never absurd: a face on a tile grows with the tile within 72–144 px, Focus's bubbles within 84–112 px (the speaker's 136–184 px) | CM10 unit tests of the size rules; CM10 browser check on a 1600×900 window |
| A face can be moved off whatever it covers: in Focus anywhere on the stage, snapping to an edge near one, and never onto another face, the column or the thumbnails; in Grid and Fit anywhere on its streamer's own tile and never off it; remembered per room on the device | CM10 unit tests of the resolver and the snap; CM10 component tests; CM10 browser check (drop, collision, corner snap, Back to the column) |
| Faces never fade when the pointer rests | CM10 component tests in Focus and Grid; CM10 browser check reads each face's opacity after the idle timeout |
| Share screen in a call never leaves it: the room session, voice and the camera stay up from the click to Stop sharing, and the screen is attached and detached through the room session (D18) | `RoomScreen.call.test.tsx` "Share screen keeps you in the call" |
| Every new knob reaches production through `registryOptions` | The R2 carry-all test, extended |

---

## 2. Owner decisions (2026-11-27, OD21 and OD22 on 2026-11-29)

| # | Question | Decision |
|---|---|---|
| OD1 | Which kind of call? Camera-only, or cameras beside game streams | **Both.** One model has to cover a room with no stream and a room with several. |
| OD2 | Which of the four mocked directions? (A: one tile per person and per screen; B: the streamer's face on their stream, others in a row below; C: full-bleed stream with floating face bubbles; D: cameras in the pinned side panel) | **C's Focus.** The follow-up boards C2, C3 and C4 extend it to several streams, to no stream, and to Grid. |
| OD3 | Camera resolution. The first draft proposed 640×360 at about 350 kbit/s | **720p30 at about 1.2 Mbit/s** (D5). 360p is too soft. CM0 still confirms the bitrate. |
| OD4 | Grid and Fit: where do faces go? | **A streamer's face on their own stream by default, with an option to dock those faces to the gutter** (D15, §5.5). People on the stage (D14) who are not streaming are in the gutter either way. |
| OD5 | Does a camera require being in voice? | **No.** Independent switches (D9). |
| OD6 | Is a joinable camera ID acceptable? | **No. Watching a camera requires a view ticket from the room, in the first version** (D22). |
| OD7 | The per-room camera cap | **8, operator can raise** (D8), pending CM0. |
| OD8 | Are cameras screened by `gawk-sampler`? | **Yes, from day one** (D23). |
| OD9 | Which clients are in the first version? | **The web app including phones.** The phone layout is part of this milestone (CM6), not a follow-up. Native apps stay out (§7). |
| OD10 | What happens to my camera when I leave voice or the tab goes to the background? | **It stays on until I turn it off** (D6). |
| OD11 | Must removing someone from a room also close the camera sessions they are already watching? | **Yes, required** (D22). The relay guarantees it; it does not rely on the client. |
| OD12 | If CM0 finds a phone cannot carry eight 720p cameras, what gives? | **The phone shows fewer faces** (speaker first, the rest initials behind "+N"). No second picture per camera, no lower rate for everyone. |
| OD13 | What does OD4's dock option move? | **The streamers' faces only.** People on the stage (D14) who are not streaming are always in the gutter. |
| OD14 | Who gets a face on the stage? | **Everyone in voice and everyone with a camera on** (D14). People only watching stay in the People panel. |
| OD15 | The camera's starting state on the join card | **Off the first time, then whatever I last joined with on this device** (D19). |
| OD16 | Do rooms without cameras get the centred call bar? | **No.** Only camera-capable rooms; elsewhere today's voice dock is unchanged (D17). |
| OD17 | If faces lag voice outside the lip-sync window and the camera path cannot be made faster | **Ship it and state the measured number.** Voice latency is never spent on matching video; an unpleasant skew is the milestone's go/no-go (D10). |
| OD18 | Which screening mode do cameras run in before calibration? | **The same mode and thresholds as streams**, from the first day (D23). False flags on faces are expected until CM7 tunes them. |
| OD19 | Does the speaker's bubble grow? | **In Focus only** (D16). |
| OD20 | Do events and announcements fire for cameras? | **Events yes, marked as cameras.** "Started streaming" announcements ignore cameras by default (D12). |
| OD21 | Does every room on a camera-enabled relay have cameras? | **No. Cameras are chosen when the room is created, as voice is, and the default is off** (D25). The first draft made every room on such a relay camera-capable. |
| OD23 | Which phone layout? (the former OD-A) | **P3: two pages, the stream and the people, with a swipe between them** (2026-11-29). CM6 builds it. |
| OD24 | CM0 needs phones, Safari, the reference laptop, a mobile network and laptop speakers. Does the build wait for it? | **No. Build on the proposed numbers and measure afterwards** (2026-11-29). CM0 runs what a headless Chrome on the build host can show; every other row is recorded in §11 as not measured, with the reason, and falls to the CM9 owner pass. Cameras stay default off until then. |
| OD22 | Is the per-room setting for dynamic rooms only? | **No, static rooms too**, set where a static room's voice is set (D25). |

The rest of §3 is this design's proposal, written as decisions so the
owner pass can revise them in place. What is still open is in §10.

---

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **A camera is an ordinary broadcast**, published from the browser over `CONNECT /publish` and watched over `/subscribe`. The hub, the keyframe cache, the cascade and the media wire do not change. | The property that kept R42 bounded (docs/44 D1). A camera joins instantly for the same reason a stream does: the cached keyframe. |
| D2 | **A camera is not an attachment.** It lives in a separate **camera roster**, as the voice roster does (docs/80 D15): an entry is a participant ID, the camera's broadcast ID and flags. `RoomState` and `RoomAttachment` stay byte-identical. | `-max-room-broadcasts` defaults to 4, and "N streaming", the What to show list, the number keys and Focus all iterate attachments. Six cameras as attachments would fill the cap and all four of those. `RoomAttachment` also has no owner field, and its flags are masked, so a new bit would fail older parsers. |
| D3 | **A new room capability, `RoomCapCamera` (0x04).** The camera roster and the stream-owner list (D4) go only to participants that set it in `wantCaps`. A relay without `-room-cameras` never advertises it, and a relay with it advertises it only in a room that has cameras (D25). **The bit is new to every shipped parser, so two rules carry the compatibility.** (a) The relay sets 0x04 in a participant's `RoomState.caps` only if the room has cameras and that participant set it in `wantCaps`; `caps` is built per participant for this bit, not per room. (b) A relay older than this milestone closes the control session on a hello with the bit ("malformed RoomHello"). The web app then retries the hello once without the bit. A readable `400` makes it treat that relay as having no cameras for the life of the page; a close with no code (what Chrome reports) counts once, and the next connect offers the bit again, so only a second such refusal is remembered and one transient drop cannot hide cameras. | This is not the R79 pattern: voice's 0x02 was reserved in the mask before R79 shipped (docs/44 §4.11), and nothing reserves 0x04. All three parsers (Go, TS, Rust and so iOS) reject an unknown bit in both `wantCaps` and `caps`, so without (a) every shipped client fails on a camera-enabled relay, and without (b) the new app cannot join a room on an older or third-party relay (R37). The retry costs one refused connect per page on such a relay. |
| D4 | **The relay tells camera-capable clients who owns each stream.** The camera roster record carries a second list: attachment broadcast ID → participant ID. | The registry already tracks `ownerPID` per attachment (`roomsrv/registry.go`), but the wire never exposed it. The layout needs it to put a streamer's face on their own stream. |
| D5 | **Camera encode profile: 1280×720, 30 fps, about 1.2 Mbit/s** (OD3; CM0 confirms the bitrate), through the existing codec negotiation. Never the stream ladder (`ladder.ts`, tuned for 1080p60). A camera that delivers less than 720p is sent at what it delivers. | In a call with no stream, two people are two tiles of about 600 px each, and on a high-DPI screen 360p is visibly soft there. Per-viewer adaptation is a standing non-goal (ROADMAP R4), so every viewer receives every visible camera at this one rate: 8 cameras are about 10 Mbit/s of faces per viewer. That is the cost of this decision, and CM0 measures whether a phone can carry it (§9.1). |
| D6 | **A camera is room-scoped.** It ends when its owner turns it off (close code 4014, R78: at once), leaves the room, is removed, or the room ends, and in the relay-side cases this row and §5.2 list (a dropped control session, an expired publisher grace, a home move, an operator kill, a ticket never attached or superseded). Nothing the owner does outside the room ends it (OD10): leaving voice does not, and a tab in the background keeps sending. OD10's "it stays on until I turn it off" is kept by the app, which starts the camera again, as a new broadcast, after a control reconnect or a home move; a backgrounded phone tab that lost its room session is that case. **It ends with its owner's control session, whatever ended that** (a leave, a network drop, a reload): the relay gives a reconnected room session a new participant ID and cannot tell a leave from a drop, so there is no grace on the control session. After a reconnect the app starts a new camera if it was on. **A dropped publisher session, with the control session still up, keeps the camera in the roster, marked not live, for a short grace (10 s, `DefaultCameraPublisherGrace`).** Inside it the owner asks for a new ticket (`CameraStart`) and publishes a new broadcast, and its `CameraAttach` replaces their entry: viewers see the face pause and resume on a new ID. **A camera never reconnects on its resume token.** The resume-token reclaim (`/publish/<id>`) is not changed for cameras, so it still needs `-publish-secret` where one is set, which a camera owner does not hold (D7). CM2 added one refusal: a reclaim that passes the secret and the token is answered `403` while the ID is a camera, on the pod's hub or on its origin Lease, so a live camera is not resumable on any relay. The Lease check does not rest on the pod's informer cache alone: the origin claim refuses a camera's Lease from the copy it has just read (`cluster.ErrCamera`), forced or not, so a pod that has not yet seen the mark refuses too. A resume token never expires and is not bound to a room, so a secret-free camera reclaim would let anyone who once had a camera, a removed participant included, bring it back outside any roster. | The opposite of a stream, which outlives its room (docs/44 D1). A camera with no room is a face broadcasting to nobody who asked for it. |
| D7 | **The camera publish is authorised by a ticket from the room's home pod**, not by `-publish-secret`. `CameraStart` on the control session is answered with a short-lived, single-use, HMAC-signed ticket (the docs/80 D7 shape: room, participant, nonce, home epoch, 30 s expiry). The browser dials `CONNECT /publish?camera=<ticket>`. **Single use is enforced at publish**: after checking the signature and expiry, the pod has the home pod consume the nonce before it mints a broadcast ID, and refuses the publish if the nonce was already used or the home pod cannot be reached. A camera broadcast that is not attached to the roster within the ticket's lifetime is ended by the pod that holds it. **Tickets are signed with a key derived from an explicit `-resume-token-key`** (HMAC-SHA256 of it over a fixed label, `CameraKey`), not with a new secret: every pod given that key can verify what another minted, a camera ticket's MAC can never be a resume or creator token, and an operator who already sets the key configures nothing more. **Never from `-publish-secret`** (revised 2026-11-29, after review): where no explicit key is set the resume-token key is derived from the publish secret, which every broadcaster holds, and a camera key derived from that would let any of them forge view tickets. A pod that is not the room's home accepts a view ticket on its MAC, its epoch and the Room CR's deny-list alone, without asking who is in the room, so a forged ticket naming any participant ID would watch any room's cameras there. So **in cluster mode the relay refuses to start with `-room-cameras` and no `-resume-token-key`**, and the chart refuses to render (`publishSecret` alone is not accepted). **On a single pod** without an explicit key the camera key is random per process, even when `-publish-secret` is set: one pod mints and verifies every ticket itself, tickets live 30 s and 60 s, and a restart ends every room session anyway, so nothing is lost. The exposure the single-pod rule closes is smaller than the cluster one, since the single pod is the home and checks that a view ticket's participant is in the room and was sent a view ticket, but a secret holder could still have named such a participant; with a per-process key nobody outside the process can mint at all. The voice ticket secret was not reused, because it is shared with the bridge, a second process that has no business minting camera tickets, and a relay with cameras and no voice has none. | A participant who is only watching holds no publish secret, and must not be given one. The ticket also tells the relay at publish time that this broadcast is a camera, which is what lets it apply D8's caps and D12's label before the first frame. |
| D8 | **Caps, all through `registryOptions`**: `-room-cameras` (default **off**), `-max-room-cameras` (8 per room; 1 to 255, the roster's count is one byte), `-camera-max-bandwidth` (2 Mbit/s per camera, enforced at ingest as bytes per second with a one-second burst, so a keyframe larger than one second's worth is dropped; headroom over D5's rate). Helm: `rooms.cameras.enabled`, `.maxPerRoom`, `.maxBandwidth`. Flags, `GAWK_*` envs and Helm values. A camera counts toward `-max-broadcasts` and its viewers toward the subscriber caps, as any broadcast. | The R2 invariant. Default-off keeps every deployment byte-identical until the operator opts in. The flag does not give any room cameras: it allows a room to be created with them (D25). The per-room cap is the receive-side budget: each visible camera is one WebTransport session and one `VideoDecoder` in every viewer. |
| D9 | **Camera does not require voice.** In a room with cameras (D25), any participant who may send a camera (D24) may turn it on, in voice or not. A room can be created with voice, with cameras, with both or with neither. The speaking ring needs voice (D16). | A group on another voice tool still benefits. It also keeps the two features independently deployable: cameras need no bridge. |
| D10 | **Lip sync is measured, not designed in.** Voice travels browser → bridge → Mumble on its own clock; camera video travels through the relay. v1 aligns nothing. CM0 measures the skew with the shipping stacks. Target: audio leads video by no more than 90 ms and lags by no more than 185 ms (ITU-R BT.1359's acceptability thresholds, to be confirmed against the source in CM0). If the measurement fails the target, the camera path is made faster where it can be (§9.1). If that is not enough, the feature ships with the measured skew stated, or the owner calls a no-go on it (OD17). Delaying voice is not an option, not even as a switch. | Voice's target is 100 ms mouth-to-ear (docs/80 OD31). Delaying it to match video spends conversational latency on a cosmetic. The owner's standing rule is that latency claims are measured before they go into a doc as facts. |
| D11 | **Cameras play at the live edge always**, whatever the room's playback preset. No deep buffer, no DVR catch-up, no striping. | A face two seconds behind the voice is worse than a face that drops frames. Presets are for streams. |
| D12 | **The relay labels a camera broadcast as one** (`kind: camera`) in `/statusz`, metrics, the `/internal/admin/*` responses and the events' `data`. As built in CM2: the broadcast's `/statusz` row has `kind: "camera"` (a stream's row has no `kind`), `gawk_broadcast_kind{broadcast,kind="camera"}` exists for a camera only, and the admin broadcast row has `kind` and `cameraRoom`, the raw room code, which is never in `/statusz`. A room's own row gains `camerasOn`, `cameras` and `camerasStarting`, and `gawk_rooms_with_cameras` and `gawk_room_cameras{room,state}` are exported with `-room-cameras`. **As built in CM7**: every `broadcast.*` bus event of a camera (`started`, `publisher_away`, `publisher_back`, `ended`, `viewers`) carries `"kind": "camera"` in `data`, so a consumer can skip a camera's events without remembering its start; a stream's events have no `kind`, which is what a relay older than R89 publishes. `content_flag.raised` and `content_flag.observed` carry the same property. It is `common.json#/$defs/broadcastKind` in the event schemas, with one value. A camera's start and stop are events like any broadcast's (OD20); the room's home ends a camera with `reason: stopped`. No event carries a publisher IP, a camera's included. **The announcer is not in this repository.** "Ignores cameras by default" is therefore a rule for the consumer, stated in the event schema's description and in the self-hosting guide: skip an event whose `data.kind` is `camera`, and treat an unknown kind as not a stream. `gawk-admin` forwards no `broadcast.*` event to any webhook (they are not webhook-eligible), so the one consumer in this repository cannot announce a camera; its activity feed names one ("camera ABC234 started"). In the portal a camera's row and its flag say **Camera**, name the room, and carry no watch link: a camera plays only for its room (D22), so a moderator looks at one by joining the room. | Operators and event consumers must be able to tell a face from a game stream: a "started streaming" announcement for every camera toggle is noise, and a moderator looking at a flag needs to know what they are about to see. |
| D13 | **One layout model: a person is a tile when nothing is streamed and a bubble when something is.** There is no meeting mode and no switch. | OD1. The room's shape follows what is in it. |
| D14 | **Who gets a face**: everyone in voice (bridged gawk users and native Mumble users) and everyone with a camera on. With a camera: live video. Without: their initial. A native Mumble user never has a camera and carries the existing `Mumble` tag. People who are only watching stay in the People panel. | The stage shows the people who are present in the call. Twenty silent watchers as bubbles would bury them. |
| D15 | **A face appears once.** A streamer's face rides on their own stream (tile, thumbnail, or, for the focused stream, the left column with a screen icon). Everyone else on the stage (D14) is in the left column. In Grid and Fit a viewer can dock the streamers' faces into the left column instead (OD4), remembered per device. | Canvas C2 and C4. Two bubbles for one person reads as two people. The dock option is for a game whose HUD sits under the face. |
| D16 | **Speaking is shown from the existing local detection** (docs/80 D16): a green ring on the bubble, a green outline on a tile. In Focus the speaker's bubble is enlarged; in Grid and Fit nobody grows. Only people in voice see it. | No new signal on the wire. In Focus there is one place to look, so enlarging is useful; with no focus it would make the layout jump. |
| D17 | **The call bar**: Microphone (with its settings caret), Camera (with a settings caret), Share screen, Deafen, centred in the footer. It replaces the voice dock's position, in camera-capable rooms only (OD16): a room without the capability, which since D25 includes a room created without cameras on a camera-enabled relay, keeps today's dock exactly. Not in voice, the microphone and deafen buttons are one **Join voice** button. | One place for "what am I sending". The dock sits bottom-left today and has no room for two more controls beside the layout segment. |
| D18 | **Share screen shares from the room, and the call goes on** (*revised 2026-12-05*). The picker opens inside the click; the broadcast is minted exactly as the broadcaster page mints one (`createBroadcastSession`, the saved ladder, encoder settings and delivery, the terms and publish-secret gates) and attached through the room view's own room session, under the participant's nickname. While it runs the button reads **Stop sharing**; that, the browser's own "Stop sharing" and the panel's Detach take the screen out of the room and end the broadcast, and the room, voice and camera stay. In a camera-capable room the empty-room card's and the panel's **Start streaming here** do the same; the automatic desktop handoff is not offered on this path, **…or in the desktop app** still is. Rooms without cameras keep the hop to `#/broadcast` (*until 2026-12-30: they share from the room too, `docs/44` §4.8*). Every screen capture asks Chrome's `restrictOwnAudio` (ideal, where `getSupportedConstraints()` lists it; Windows and macOS), so the page's own sound, the call's voices and the room's streams, stays out of a share's system audio instead of reaching the room a second time. `useRoomScreenShare.ts`, `media/capture.ts`. | The first version reused Start streaming here, a hop to `#/broadcast`: it unmounted the room view, which closed voice and the camera and left the person on the broadcaster's start card, out of the call. Nobody expects pressing Share screen in a call to leave it. |
| D19 | **The first join card gains a camera preview** with microphone and camera toggles, above the existing talk-mode choice, and one new sentence: "Your camera is seen only by people in this gawk room." The camera toggle is off the first time and afterwards starts as it was at the last join on this device (OD15). | People check how they look before they are seen. The sentence is needed because the card already says the voice channel is shared with people outside gawk, and that is not true of the camera. |
| D20 | **A camera is subscribed only while its face is on screen**, and every camera session closes under What to show → None and when the tab is hidden. | The R86 rule (docs/90 D3) applied to faces: hiding is unsubscribing. |
| D21 | **Mumble sees nothing.** Cameras are a gawk room feature; the bridge and murmur are untouched. | docs/80 OD4: the integration is voice only. |
| D22 | **Watching a camera requires a view ticket** (OD6). A camera-capable participant asks the room for one (`CameraWatch`) and gets a short-lived, HMAC-signed ticket naming the room, the participant and the home epoch (proposal: 60 s, reusable inside that time, renewed by the client as it runs out). The browser dials `/subscribe/<id>?camera=<ticket>`. A pod serving a camera broadcast refuses a viewer whose ticket is missing, expired or for another room. The ticket is checked when the session opens. **When a participant is removed or banned, the relay closes every camera session opened with their tickets, on every pod** (OD11): a camera viewer session records the participant from its ticket for this. **The same instruction revokes their tickets**: every pod refuses a view ticket naming that participant until the longest-lived ticket they could hold has expired, so a session reopened after the close is refused too. A revocation is in force for at least 30 s from the moment it is made, even when the participant's last ticket has already expired: the other pods act only on an unexpired entry and an open session is not re-checked when its ticket lapses, so a viewer who stopped renewing and then left would otherwise keep watching there (found in review, 2026-11-29). The deny-list is keyed by room, home epoch and participant ID, because a new home starts its participant IDs from 1 again. A participant who rejoins gets a new participant ID, and so is not affected. As built (§5.2 steps 5 and 6): the view ticket lives 60 s; every refusal of a camera `/subscribe` is a `403` before the upgrade; a session closed by a revocation is closed with the terminal 4000, stated in-band first, and a session ended because the camera or the room's cameras went is closed with 4014 (§5.2's table); an IP ban revokes camera viewing from its address on every pod; and the deny-list is the Room CR's `status.cameraDenied`, which only pods other than the home read. | A face is more sensitive than a game, and a camera's ID reaches every participant. Without the ticket, anyone who was once in the room could keep opening `#/view/<id>`. A room-scoped ticket, not one per camera, keeps a face appearing on screen from costing a control round trip. |
| D23 | **Cameras are screened from day one** (OD8). `gawk-sampler` samples a camera's cached keyframe as it does any broadcast's. Cameras run in the same mode and with the same thresholds as streams from the first day (OD18). The screening route tells the sampler the broadcast's kind, so a flag in `gawk-admin` says it is a camera and CM7 can report camera flags apart from stream flags. **As built in CM7** (the public `gawk-server/screening` package, all additive): the relay's keyframe response has the header `X-Gawk-Kind: camera`, on a `200` and a `304`, and no such header for a stream; a target in `gawk-admin`'s list, a content-flag POST, a sample-batch session and a replay trip each have an optional `"kind": "camera"`. Absent means a stream, which is also what every component older than R89 sends, so relay, sampler and portal upgrade in any order: an older one loses the label and nothing else. One direction needed more than "absent" (found in review, 2026-11-29): a portal older than R89 decodes request bodies with `DisallowUnknownFields`, so it answers a new sampler's flag or batch carrying `kind` with `400`, and the flag or the whole batch would be lost. The sampler's admin client therefore resends a request that carried a kind once without it when it gets a `400`; when that succeeds it logs once and sends no kind to that portal for ten minutes (`kindReprobe`), then offers the kind again, so an old portal costs one doubled request per ten minutes and an upgraded one gets its labels back without a restart. A retry that does not help is not remembered. Making the portal tolerate unknown fields instead would not have fixed the portals already deployed, and a capability probe would have cost a new route on both sides for the same result. The kind is checked for its shape (`[a-z0-9-]`, at most 32 bytes), not its word, so a future kind is carried rather than refused. **The kind only labels.** The sampler has one mode and one rule and no per-kind option, and `gawk-admin` applies one set of flag rules; tests in both pin that a camera and a stream given the same scores get the same decisions. Reports: the flag list filters by `kind`, a Calibration replay returns the cameras' share (sessions, broadcast-hours, would-trips), and the sampler exports samples and window trips by kind. **A room's screening exemption (docs/71 D11) does not cover its cameras**: the exemption is over a room's attachments and a camera is not one. That fails toward screening and was not put to the owner. | One mode is one thing for an operator to reason about. The sampler's model was calibrated on game streams, so false flags on faces are expected at first; the kind on every flag is what lets CM7 measure that and decide whether cameras need thresholds of their own. The sampler's prohibitions hold unchanged: no frame bytes written, logged, posted or exposed. |
| D24 | **A camera needs the room's attach grant** (proposal; §10 OD-B). `CameraStart` is refused with `Forbidden` for a participant without `AttachOK`, and the app shows them no Camera button. That is: no cameras on a PoP's party wall, where nobody holds the grant, and in a room with an attach secret only those who joined with it. In a dynamic room and in a room without an attach secret every participant has the grant, so nothing changes there. | A camera is content sent into the room, published without `-publish-secret` (D7). The attach grant is the room's existing answer to "who may put content here"; letting a camera through without it would give a code-only joiner of a secret-gated room a way to broadcast into it that the operator closed on purpose. |
| D25 | **Cameras are a setting of the room, off by default, chosen when the room is created** (OD21, OD22). A room has cameras only if the relay runs with `-room-cameras` and the room was created with them. **A dynamic room** (*revised 2026-12-07 by docs/95 D18: the broadcaster page no longer offers the checkbox, and a dynamic room gets cameras by being started as a call; the relay's `cameras=1` below is unchanged*): the creator ticks a checkbox beside the voice one, and the app sends `CONNECT /room/new?cameras=1`, the shape of `?voice=1` (docs/80 §11.1 C3). The checkbox starts unchecked every time and is not remembered. A relay without `-room-cameras` ignores the request and mints the room without cameras. The setting is fixed for the room's life. The creator learns the outcome from `caps` in the first `RoomState`. In cluster mode the setting is written to the room's CR at the reservation (`spec.cameras: true`), and the next home restores it from there, as it restores voice. **A static room** (OD22): the same field in the CR and in a `-rooms-file` entry, a switch on the `gawk-admin` room form, and a `cameras` field in the `rooms-manager` create body, which is who can enable voice today (docs/80 D14). As built in CM7: `POST /api/v1/rooms` takes `"cameras": true` from an operator or a `rooms-manager`; the form's create panel has a **Cameras** checkbox, unchecked by default; an existing static room is switched in the row's **Voice and cameras…** dialog, which calls `PUT /api/v1/rooms/{name}/cameras` with `{"cameras": true|false}` (operator only, as the voice route is). Off is written as a merge patch that removes `spec.cameras`. The route refuses a dynamic room (`409 room_not_static`) and refuses switching cameras on for a PoP's wall room (`400`), where D24 means nobody could send one. The dialog warns before a save that switches cameras off. No event is recorded for the switch, as for a voice change. An operator can change it on a static room, and the change applies at once, as a voice change does (`applyMumbleLocked`): every participant gets a fresh `RoomState`, with or without 0x04 by D3's rule. **Turning cameras off ends them**: every camera in the room, every camera viewer session, and every outstanding publish and view ticket (§5.2 step 0). Turning them on starts nobody's camera. **No cap on the number of camera rooms**: unlike a voice room, a camera room holds nothing while no camera is on, and `-max-room-cameras` and `-max-broadcasts` bound the cameras themselves. | The owner's decision: a group that wants to watch a stream together should not get camera controls and a join-card preview because the operator allowed cameras somewhere on the relay. Voice already works this way, so the creator meets one pattern twice. A query parameter, not a hello bit, for the reason docs/80 C3 gives: the room is minted before the upgrade, and `wantCaps` means "send me camera events", so one bit cannot also mean "create the room with cameras". The CR field is needed because a home move would otherwise turn a camera room into a plain one. `spec.cameras` and not `integrations`: that block is for Mumble only (docs/80 OD4). |
| D26 | **A camera needs the current terms, as any broadcast does.** The first camera start on a device waits for `hasAcceptedCurrentTerms()`, through the same terms prompt a stream's start shows (with a camera's own first line). Declined, the camera stays off: no camera is opened and no ticket is asked for. Accepted once, it is not asked again until the terms version changes. | A camera is a broadcast, published into the room and screened (D23), and the terms were revised for cameras in CM7. Only stream publishing checked them, so a camera could be sent by someone who had never accepted them. |
| D27 | **Faces grow with the screen, within bounds** (CM10, owner 2026-11-30). A streamer's face on their tile is a fifth of the tile's shorter side, never under 72 px nor over 144 px (a size container query on the tile's face area). Focus's bubbles are 9 % of the stage's height within 84–112 px, the speaker's 15 % within 136–184 px. The Grid and Fit gutter keeps 84 and 136 px: it is a fixed 170 px. A thumbnail's face stays 52 px. | The owner's first look at a camera room on a 1600×900 window: the 72 px face on a full-window Fit tile was "rather small". The bounds are the owner's rule: "no absurdly large or small camera views ever". |
| D28 | **In Focus each face drags on its own, anywhere on the stage** (CM10, owner 2026-11-30, replacing the column drag of §5.5's first draft). A face dragged out of the column sits where it was let go; within 24 px of an edge of the stage's free area (less the sides, the header band and the bottom band, the lifted call bar included) it snaps flush to that edge, at two edges into the corner. **Faces never pile up**: each dragged face takes the speaker's box whoever it is, so one that starts speaking never pushes another; dragged faces are resolved in the order they were placed, each at its spot if free and else at the nearest free place on an 8 px grid, keeping 8 px from every other face, the column and the thumbnails. A face with no room left stands in the column for now. Its spot is remembered per room on the device, by nickname, as a fraction of the area, so it survives a resize; "Back to the column" in its menu forgets it. Nicknames are unique among gawk participants but a native Mumble user can share one (a web user is `Aino [web]` in Mumble): the first face with the name takes the spot, any other stays in the column. The thumbnails still drag to the other edge, which moves the column with them. | The owner chose per-face over moving the column as one, "but faces can never pile up". The speaker's box for everyone is what keeps the layout still while people talk. Every face keeps its element when it leaves or rejoins the column, so its camera session is never restarted by a drag. |
| D29 | **In Grid and Fit a streamer's face drags anywhere on their own tile, and never off it** (CM10, owner 2026-11-30). The tile's face area is the tile less 10 px, less the header and footer bands where the tile meets them; the face starts in its bottom left, snaps to an edge within 24 px, and a drop past an edge lands on it. Remembered per room on the device, by nickname; "Back to the corner" forgets it. Docked faces (OD4) and a thumbnail's face do not move. | The owner's rule: "User A's face can't ever be on top of user B's stream in non-focus modes." D15's one-face-per-person holds, and the tile is the only place that face goes. |
| D30 | **Faces never fade** (CM10, owner 2026-11-30, replacing §5.5's first idle rule). The column, a dragged face and a face on a tile stay when the room's chrome fades after the idle timeout; tile labels, tile controls and the Focus thumbnails (with the faces on them) still fade. | "Cameras should be always visible, not only on hover." With faces movable (D28, D29), a face over a game's HUD is moved, not faded. |
| D31 | **A camera encoder that holds frames back is replaced by the next codec family, in the same session** (CM11, owner report 2026-11-30: "bad delay in camera when streaming from Firefox"). After each frame the publisher checks its encoder: more than 6 frames inside the codec and not given back (`Encoder.held`, the frames taken off the queue, so a merely slow encoder whose frames wait in the queue does not count), or a median encode latency above 150 ms over the last 10 frames. Either one drops that codec family (`avc1`, `vp09`, …) for the rest of the page's life, and the next frame configures an encoder from what is left of the preference list, as a size change does (CM6): one session, one broadcast ID, a keyframe with the new config. The last family is kept whatever it does, so a camera never fails for being slow. Nothing is stored: a browser update may fix its encoder. Detected, never sniffed from the user agent. | Firefox's H.264 `VideoEncoder` holds 15–20 frames whatever `latencyMode` says: telemetry put every Firefox web broadcast at about 600 ms of encode latency on Windows (Firefox 156–162, 30 fps; 1.2 s at 14 fps) and 1.4 s on Linux, with an encode queue of 0, and Firefox 158 on the build host took 1.8–3 s for every H.264 profile at 720p30, `realtime` included. Its VP9 took 229–254 ms, its VP8 16–21 ms. Faces are decoded only by the web app's `VideoDecoder`, which takes VP8 on every browser it runs on, so no viewer loses the camera; the iPhone's H.264-only fMP4 path is for streams. Chrome's encoders give each frame back in 7–14 ms (§9.1), so they never meet the rule and keep H.264 (and its hardware where there is one). |
| D32 | **A camera frame with a rotation or a flip is drawn upright before it is encoded** (CM12, owner report 2026-12-01: "iPhone in portrait mode shows the picture 90 degrees rotated"). `FramePreprocessor` takes any frame whose WebCodecs `rotation` is not 0, or whose `flip` is set, through its canvas path even at its own size; `drawImage` applies the orientation, and the canvas has the upright size. A quarter turn's upright size is worked out against the frame's pixels (`visibleRect`), because the display size has been read both before and after the rotation. A frame without orientation stays zero-copy. | iPhone Safari delivers a portrait camera as landscape pixels with `rotation: 90`. A `VideoEncoder` encodes the pixels, and the only place the orientation could travel, the decoder config's `rotation`, is not carried by the wire, so every viewer drew the face on its side. Drawing upright on the publisher needs no wire change and keeps every viewer as it is; the copy costs one 720p draw a frame, only on frames that carry an orientation. *Revised 2026-12-07 after an owner probe (`#/debug/camera`, iPhone, iOS 18.7, Safari): that premise was wrong there. Safari has no main-thread `MediaStreamTrackProcessor`, so the camera takes `capture.ts`' `<video>` path, and `new VideoFrame(video)` is the landscape sensor picture with **no `rotation` member** (`VideoFrame` has none in that Safari), while the `<video>` itself is portrait. The `<video>` drawn into a 2D canvas is upright, and a `VideoFrame` made from that canvas is upright and not black. So the `<video>` path now draws the `<video>` into a 2D canvas at its own size whenever the frame's shape disagrees with the `<video>`'s and the frame reports no rotation (`needsUprightFromVideo`); held sideways, the shapes agree and frames pass as before.* |

---

## 4. Where it plugs into the existing code (grounded)

- **Room protocol**: `gawk-server/wire/room.go`. Capabilities are a bit
  mask (`RoomCapChat` 0x01, `RoomCapVoice` 0x02). Event and command
  kinds reserve 0x40–0x4F for chat and use 0x50–0x5F for voice; a reader
  skips an unknown kind (`ErrUnknownRoomKind`) and a relay answers
  `RoomRejectUnsupported`. The voice roster is a snapshot event sent
  after every `RoomState` and on every change, to participants that
  asked for the capability. Cameras follow that shape in a new
  0x60–0x6F sub-range.
- **Ownership**: `internal/roomsrv/registry.go` records `ownerPID` on
  each attachment (set at attach, adopted on re-attach). D4 exposes it.
- **Attach proof**: a `RoomCommand` Attach carries the broadcast's
  16-byte resume token (docs/44 D9). `CameraAttach` uses the same proof.
- **Create options**: a dynamic room's voice is asked for with
  `?voice=1` on `/room/new` (`internal/transport/room.go`), carried in
  `roomsrv.MintRequest.Voice`, and in cluster mode written to the CR's
  `spec.integrations.mumble` at the reservation so `AdoptDynamic`
  restores it on the next home. The web app's checkbox is in
  `features/broadcaster/BroadcasterScreen.tsx` ("With voice chat, if
  the server has it"), unchecked by default and not persisted. The
  desktop engine also mints rooms (`crates/engine/src/room.rs`) and
  sends no `voice=1`. D25 follows this path for cameras.
- **Room spec**: `gawk-server/rooms/rooms.go` (`RoomSpec`), a public
  package that `gawk-admin` imports; a semantic change needs a
  `gawk-admin` commit in the same PR. `gawk-admin/internal/api/rooms.go`
  already sets a room's Mumble mapping.
- **Caps**: `-max-room-broadcasts` defaults to 4 and
  `-max-room-participants` to 50 (`internal/config/config.go`);
  `-voice-max-users-per-room` to 25.
- **Stop ends the broadcast**: close code 4014 (R78, docs/79) already
  ends a broadcast at once instead of a five-minute grace. A camera
  toggle uses it.
- **Capture**: `gawk-app/src/media/capture.ts` owns `getDisplayMedia`;
  `features/room/voice/voiceCapture.ts` owns `getUserMedia` for the
  microphone. Camera capture is a third entry point, and the CLAUDE.md rule "trust
  the frame in hand" applies: configure the encoder from the first
  `VideoFrame`, never from `getSettings()`.
- **Room view**: `RoomScreen.tsx` (header, footer, the layout segment),
  `RoomTile.tsx` (one stream), `fitLayout.ts`, `roomVisibility.ts`,
  `voice/VoicePanel.tsx` (the dock, `MicToggle`, `DeafenToggle`, the
  first-join card), `voice/speaking.ts` (local speaking detection).
  Copy lives in `roomCopy.ts` and `voice/voiceCopy.ts`.
- **Narrow screens**: Grid and Fit already show as Focus on a narrow
  screen. The phone layout (CM6) starts from Focus. *(2026-12-05: a room
  without cameras now lays out Grid and Fit on a phone, docs/87 D8; the
  camera room's phone call keeps Focus.)*
- **Screening**: `gawk-sampler` reads keyframes from the relay's
  `/internal/screening/…` route, not through `/subscribe`, so D22's
  view ticket does not touch it. Its shared types are the public
  `gawk-server/screening` package; adding the kind there needs commits
  touching `gawk-admin/` and `gawk-sampler/` in the same PR.
- **What CM2 found in `internal/transport`**, which §5.2 is now written
  from:
  - `/publish` gates before the upgrade, in this order: draining, the
    rate limit, `-publish-secret`, the IP ban. A mint then upgrades and
    only afterwards draws an ID (`hub.StartPublish`), and in cluster
    mode creates the ID's origin Lease (`claimMint`). `/subscribe`
    checks that a hub exists (`CheckSubscribe`), pulls one from the
    origin pod when it does not (`EdgeManager.EnsureEdge`), and
    upgrades. Neither route knew anything about rooms.
  - An edge pod learns everything about a broadcast it pulls from the
    origin Lease, read with a live GET when the pull starts
    (`Coordinator.Resolve`): holder, address, generation. The pull
    itself (`/internal/subscribe`) carries media only.
  - A room command reaches the home because the whole control session
    is piped there (`proxyRoom`, `/internal/room/{code}`). There is one
    request-shaped call from any pod to a room's home, the party wall's
    `POST /internal/roomvouch/{code}`, gated by the cluster PSK and the
    home's lease generation. The home has no channel to another pod.
  - An operator kill reaches other pods only because every pod runs
    its own ban informer (`HandleBanAdded`). The bus carries no room
    control.
  - A pod learns that a room's home moved from its Room informer: the
    CR's `status.lease.generation` rises with every claim. The same
    informer delivers every other change of a Room CR to every pod.

---

## 5. Design

### 5.1 Wire

All in `gawk-server/wire/room.go`, mirrored in `wire.ts` and
`gawk-broadcast-desktop/crates/wire` with golden vectors byte-identical
across the three copies. Exact layouts and numbers are fixed in CM1.

| Addition | Direction | Carries |
|---|---|---|
| `RoomCapCamera = 0x04` | both | The capability bit in `wantCaps`, and in `caps` only in a room with cameras (D25) and toward a participant that asked for it (D3). The masks in all three parsers widen to accept it. |
| `RoomCommandCameraStart = 0x60` | client → relay | Nothing. Asks for a publish ticket. Supersedes the caller's own outstanding ticket, if any. Rejected with `Unsupported` (cameras off on the relay, or a room created without them, D25), `Forbidden` (no attach grant, D24, or the caller's camera was ended by an operator in this session), `Limit` (`-max-room-cameras`), `Unavailable`. |
| `RoomEventCameraTicket = 0x60` | relay → one participant | The ticket (D7). Out of sequence, as `VoiceTicket` is. |
| `RoomCommandCameraAttach = 0x61` | client → relay | The minted broadcast ID, its resume token as proof, and the publish ticket's nonce, which ties the broadcast to the `CameraStart` that allowed it. |
| `RoomCommandCameraStop = 0x62` | client → relay | Nothing. Removes the caller's camera from the roster. |
| `RoomCommandCameraWatch = 0x63` | client → relay | Nothing. Asks for a view ticket (D22). Allowed for any camera-capable participant, with or without a camera of their own. |
| `RoomEventCameraViewTicket = 0x62` | relay → one participant | The view ticket and its expiry. Out of sequence. |
| `RoomEventCameraRosterUpdated = 0x61` | relay → capable participants | A snapshot, replace never merge: the cameras (participant ID, broadcast ID, flags with `Live`) and the stream owners (attachment broadcast ID, participant ID). Sent after every `RoomState` and on every change to either list. |

A full roster (8 cameras, 4 stream owners, six-character IDs) is well
under 200 bytes, far inside `MaxRoomRecordSize`.

The room's camera setting adds nothing to the wire: it is a query
parameter on `/room/new` (D25) and reaches clients as the `caps` bit.

**The layouts as fixed in CM1** (after the common `Version ‖ Type`
prefix and, for an event, `uint32 seq ‖ uint8 kind`; for a command,
`uint8 kind`). The layout comment in `room.go` is the specification.

| Record | Payload |
|---|---|
| `CameraStart`, `CameraStop`, `CameraWatch` | none |
| `CameraAttach` | `uint8 idLen` + broadcast ID, `uint8 tokenLen` (16) + resume token, `uint8 nonceLen` (16, `CameraNonceSize`) + nonce |
| `CameraTicket` | `uint8 nonceLen` (16) + nonce, `uint16 ticketLen` + ticket (1 to 512 bytes, `MaxCameraTicketLen`) |
| `CameraRosterUpdated` | `uint8 cameraCount`, then per camera `uint16 participantID`, `uint8 idLen` + broadcast ID, `uint8 flags` (`RoomCameraFlagLive` 0x01); `uint8 ownerCount`, then per owner `uint8 idLen` + broadcast ID, `uint16 participantID` |
| `CameraViewTicket` | `uint32 ttlMillis` (never 0), `uint16 ticketLen` + ticket (1 to 512 bytes) |

Three points the table above left open, and how CM1 settled them:

- **`CameraTicket` carries the nonce beside the ticket.** `CameraAttach`
  has to return the nonce, and the ticket is opaque to the client, as a
  voice ticket is. Without the separate field the browser would have to
  parse the ticket, and its format would become part of the wire.
- **The view ticket's expiry is a lifetime, not a time of day**:
  milliseconds from when the relay sent the event. The client renews
  from its own clock (D22), which it cannot compare with the relay's.
- **The two roster counts are one byte each**, as `RoomState`'s
  attachment count is. So one roster holds at most 255 cameras
  (`MaxRoomCameras`) and 255 stream owners, and CM2 has to refuse a
  `-max-room-cameras` above 255.

The roster has no flags byte of its own (the voice roster's says
"available"; a camera roster has no such state). The parsers do not
check that a participant ID is non-zero or that an entry is unique;
that is the relay's job.

The Rust mirror carries the vectors and needs no runtime use. Because
`gawk-ios` uses the desktop workspace's `wire` crate by path, the PR
that changes it needs a commit touching `gawk-ios/` (`CONTRIBUTING.md`).

### 5.2 Relay

0. `CONNECT /room/new?cameras=1` (D25): with `-room-cameras` on, the
   room is minted with cameras, and in cluster mode the CR written at
   the reservation says so. With it off the parameter is ignored. A
   room without cameras, on any relay, takes none of the steps below:
   its participants get no 0x04 in `caps` and no camera roster, and
   `CameraStart` and `CameraWatch` are answered `Unsupported`. A static
   room takes the setting from its CR or rooms-file entry.

   When a static room's setting changes while the room is live, the
   home pod sends every participant a fresh `RoomState`. On a change
   to off it also empties the camera roster, forgets every outstanding
   publish nonce (a late `CameraAttach` is refused, and the unattached
   broadcast is ended), ends every camera broadcast of the room with
   4014 (step 8), and has every pod close the room's camera viewer
   sessions and refuse a view ticket for the room while the setting is
   off. Every pod reads the setting from the Room CR its informer
   holds (step 6), and the home from its own registry. A pod that
   cannot learn the room's setting refuses camera viewers: it fails
   closed, as in step 5. A rooms-file room exists on one pod only, so
   it has no other pod to tell; in cluster mode such a room has no
   lease and so no home epoch, and its camera commands answer
   `Unavailable` (the file source is for single-pod deployments). The app treats a `RoomState` without
   0x04 as the end of its camera and does not start it again; on a
   change to on, the call bar appears and every camera starts off.
1. `CameraStart`: the home pod checks the capability, the
   participant's attach grant (D24), that the participant's camera was not ended by an operator (step
   7) and the per-room cap, then mints the ticket. A participant
   holds at most one camera slot, and may start over their own entry
   whether the relay thinks it live or in the publisher grace: the
   client often sees a drop long before the relay does (the QUIC idle
   timeout is about 30 s). Such a start reuses the entry's slot, so
   it works in a room at the cap. A new `CameraStart` also supersedes
   the caller's outstanding ticket: the home pod forgets that nonce,
   releases its slot before the cap check, refuses a late
   `CameraAttach` that carries it, and ends any unattached broadcast
   published with it (step 8). So a re-publish that failed after its
   nonce was consumed can be retried at once. An outstanding ticket holds one of the
   room's camera slots until it is attached or expires, so the cap
   counts cameras that are starting.
2. `CONNECT /publish?camera=<lowercase hex of the ticket>`: only with
   `-room-cameras`, only on the mint route, and after the rate limit
   and the IP ban gate, which apply as on any publish. The pod first
   checks `-max-broadcasts`, so a full relay does not spend the nonce.
   It verifies the ticket offline (MAC, kind, expiry). Then the room's
   home consumes the nonce: the pod itself when it holds the room,
   otherwise `POST /internal/roomcamera/{code}?gen=<the ticket's
   epoch>` on the home's address from the Room CR, with the cluster
   PSK, the route the party wall's vouch already takes. The home
   accepts a nonce it issued for that participant, has not consumed
   and has not superseded, and records the calling pod's address with
   it. Everything else refuses the publish before the upgrade:

   | Case | Status |
   |---|---|
   | No ticket, not hex, forged, a view ticket, expired | 403 |
   | Nonce already consumed, superseded, or never issued | 403 |
   | Ticket from an earlier home of the room | 403 |
   | The room has no cameras now, or is gone | 403 |
   | The home cannot be reached, or no pod homes the room | 503 |
   | Relay at `-max-broadcasts` | 429 |
   | Banned address | 451 |

   Only then does the pod skip the publish-secret gate, upgrade and
   mint. The hub is created already marked as the room's camera and
   capped at `-camera-max-bandwidth` (`hub.StartCameraPublish`), and
   in cluster mode the origin Lease is created with the annotation
   `gawk/camera-room: <code>` (`Coordinator.ClaimCamera`), so no pod
   ever resolves the broadcast as a stream. The publisher gets a
   broadcast ID and a resume token as any mint does; carriers are
   neither advertised to it nor read from it (§5.3). The pod keeps the
   nonce with the broadcast and ends the broadcast by itself at the
   ticket's expiry unless step 3 has confirmed it. A camera whose
   publisher leaves before it was attached is ended at once.
3. `CameraAttach`: the home checks that the nonce is the caller's own
   consumed and unsuperseded ticket (`Forbidden` otherwise) and the
   resume token (`BadProof`). Then it asks the pod that consumed the
   nonce to confirm that it published exactly this broadcast with it:
   itself, or `POST /internal/camera` with `op: confirm` on the
   address recorded at the consume. That pod marks the camera
   attached, which stops its own deadline. A broadcast the pod did not
   publish with that nonce is `NotFound`, so a participant cannot
   attach some other broadcast as their camera and leave the real one
   unlisted; a pod that cannot be asked is `Unavailable`, and the
   attach can be sent again while the ticket lives. Then the entry is
   added, or replaces the participant's own (step 7).
4. `CameraWatch`: the home checks the capability and mints a view
   ticket for the room (D22), 60 s, and remembers that this
   participant holds one.
5. `CONNECT /subscribe/<id>?camera=<lowercase hex of the ticket>`: a
   hub says whether its broadcast is a camera and of which room. On
   the origin that was set when the hub was created (step 2). **An
   edge learns it from the origin Lease**, in the same read that finds
   the origin to pull from, and creates its hub already marked
   (`hub.EdgePublishCamera`): there is no moment at which the edge
   holds an unmarked hub of a camera, and an edge that cannot read the
   Lease has no hub and answers 404. For a camera the pod then demands
   a view ticket and verifies it offline: the MAC and kind, the
   expiry, and that it names the camera's room. What can change after
   the ticket was minted is checked last:

   - on the room's home (and on a single pod) the registry answers:
     the room has cameras, the ticket is from this home's epoch, and
     its participant is still in the room and was sent a view ticket.
     The home needs no deny-list;
   - any other pod reads the Room CR in its informer: `spec.cameras`,
     `status.lease.generation` equal to the ticket's epoch, and no
     `status.cameraDenied` entry for that generation and participant.
     No CR, which includes an informer that has not synced, refuses.

   An address under an IP ban is refused too (D22's "banned").
   Every refusal is a `403` before the upgrade, whatever the reason: a
   browser cannot read the status, and a removed participant
   redialling costs no session. A camera the pod does not know at all
   is the usual `404`, **unless the dial carries a view ticket this pod
   would admit for the ticket's own room**: the camera has just ended,
   and the session is upgraded and closed with 4014, stated in-band,
   so the app reads "camera ended" rather than a failed dial. The
   check that can change is repeated right after the upgrade, once the
   session is findable by a revocation, and a session that fails it is
   closed with 4000 when the refusal is the participant's (gone,
   denied, banned) and 4014 when it is the room's (another epoch,
   cameras off). A hub that vanishes between the gate and the
   subscribe is 4014 too. A stream's
   `/subscribe` never reaches any of this. A PoP relay's
   `/pop/subscribe` of a camera is refused with `404`: a PoP holds
   neither the fleet's ticket key nor its rooms, so a participant who
   joined through a PoP's link gets no camera capability either (§7).
6. When a participant's control session ends for any reason (a leave,
   a removal, a ban, a drop), the home closes the camera viewer
   sessions opened with their tickets and has their tickets refused
   until the last one would have expired. There is no separate
   "removal" in the relay: every way a participant goes is the end of
   their control session, so one path covers all of them.

   - The home pod closes its own matching sessions at once, and from
     then on refuses the tickets because the participant is no longer
     in its registry.
   - **For every other pod the instruction is a write to the Room CR**:
     the home appends `{generation, participant, until}` to
     `status.cameraDenied`. Every pod's Room informer delivers it, on
     the path a ban takes (a CR every pod watches). A pod then closes
     the sessions it holds for that generation and participant, and
     refuses the tickets as step 5 says. The home drops entries whose
     time has passed, or that belong to an earlier generation, with
     its next write.
   - **A pod that starts inside the window fetches nothing**: its
     informer's first list carries the deny-list, and until that list
     has landed the pod has no CR and refuses every camera viewer.
   - Viewer sessions closed by a revocation are closed with the
     terminal 4000, stated in-band first.
   - **An IP ban** names no participant: every pod closes the camera
     viewer sessions it holds from inside the prefix with 4000, from
     its own ban event and before the ban's kills, and refuses a camera
     dial from the address (step 5). The participant's control session
     is not closed by the ban, so this is what keeps a banned address
     from watching.

   The room as a whole needs no write. A pod closes every camera
   viewer session of a room, with 4014 since nobody's own access was
   revoked, and ends every camera of it that it holds, when the
   informer shows the CR deleted, `spec.cameras` cleared, or the lease
   generation past the session's epoch. The home does the same for
   its own sessions when the room ends or its cameras are turned off. Only a
   generation strictly past the epoch counts, so a stale replay of an
   older view of the CR ends nothing.

   What this costs: one status write per departure of a participant
   who held a view ticket. What it leaves open: a write the API server
   refuses for longer than the store retries (10 s) is lost, and the
   sessions on other pods then stay open until the room's generation
   moves; the home logs it.
7. The home ends a camera broadcast (step 8) when its owner's control
   session ends for any reason, when the room ends, moves or has its
   cameras turned off, when the publisher grace expires, and when the
   owner replaces it. What the home knows about the publisher comes
   from two places. The hub's own hooks, on the pod holding the camera
   when that pod is the home: a publisher that closed with 4014
   removed the hub, and the entry goes at once; a publisher that
   dropped leaves the hub in its grace, and the entry is marked not
   live. And the 1 Hz attachment refresh, which follows a camera on
   another pod through its origin Lease the way it follows an
   attachment: not live starts the publisher grace, live again cancels
   it (the Lease's "not live" also covers a publisher that is
   connected and silent), and a camera the fleet no longer knows is
   removed, once it is five seconds old, so the Lease cache trailing a
   fresh attach is not taken for an end. The client's `CameraStop`
   makes the 4014 case immediate across pods.

   **An operator's kill** (`terminate`, 4006) removes the entry
   without a grace, and the home refuses that participant's
   `CameraStart` with `Forbidden` for the rest of their control
   session. The holding pod does not tell the home: a broadcast-ID ban
   reaches every pod's informer, so the home acts on its own ban event
   (`Registry.CameraTerminated`, beside the voice hook). An IP ban
   names no broadcast: the holding pod kills the camera, the home
   drops the entry at its next refresh, and the banned address is
   refused at `/publish`, which is what keeps that face from coming
   back. The app does not re-ticket after the publisher's in-band
   moderation notice. Someone who rejoins the room is a new
   participant and can start a camera again; the IP ban is
   moderation's answer to that, as it is for streams.

   One whose publisher session drops any other way stays in the
   roster, marked not live, for the publisher grace (10 s). The
   owner's new `CameraStart` is allowed over their entry (step 1), and
   the `CameraAttach` that follows replaces the entry and ends the old
   broadcast. The roster snapshot naming the new ID is queued before
   the old broadcast is ended, so a viewer has the new ID when the old
   session closes with 4014. With no new attach, the entry is removed
   and the old broadcast ended when the grace expires. There is no
   camera reclaim (D6).
8. Ending a camera that another pod holds is not an operator kill:
   that reaches other pods only as a ban record and closes with 4006,
   and an ordinary leave must not appear as a ban. The home sends the
   pod that consumed the camera's nonce `POST /internal/camera` with
   `op: end`, naming the camera by its nonce and, once attached, its
   broadcast ID; on the home's own pod it is a direct call. A call the
   holder does not answer is tried again with a backoff, for about a
   minute (seven tries): when the camera's publisher keeps publishing,
   nothing else ends it on that pod. A holder out of reach for longer
   keeps the camera, off every roster and still screened, until its
   publisher goes or the room's home moves; a sweep that would close
   that is not built. The same holds for the deny-list write of D22:
   one the API server refuses is retried until it lands, the room
   leaves this home, or the denial's time passes. The
   holding pod removes the hub, which closes the camera's viewers and
   its edges with 4014 and deletes its Lease. No ban record is
   written, and nothing passes through moderation. The publisher, if
   still connected, is detached first and closed with the terminal
   4000: a camera never reconnects (D6), and the relay never sends
   4014 to a publisher (`wire.go`). The call is sent off the caller's
   path and retried once. A pod that never hears it still ends the
   camera when the room's generation moves, and the hub's own
   broadcast grace is the last line.

**What a camera session reads** (sharpened 2026-11-29, after review):
on a camera **viewer** session 4000 means only "your access to this
camera was revoked", and every way the camera itself goes is 4014. The
hub enforces the second half: a camera hub closes its subscribers with
4014 on every expiry that says 4000 for a stream (its broadcast grace,
its Lease gone, the silent publisher's stall kick).

| Session | Code | When |
|---|---|---|
| Viewer | 4014 | The camera ended: its owner turned it off or left, the publisher grace expired, it was superseded or never attached, its hub expired or its publisher was stall-kicked; the room ended, moved home, or had cameras turned off; a dial with a good view ticket found it already gone |
| Viewer | 4000 | This viewer's access was revoked: its participant's control session ended (a leave, a removal, a drop, the old home draining in a home move, which can reach the viewer before the move's 4014), the participant is on the deny-list, or its address was banned. Terminal for that ticket: the app gets a new view ticket only on a new control session |
| Viewer | 4006 | An operator killed the camera. Terminal |
| Viewer | 4001 | This viewer stalled (the ordinary eviction). Not terminal |
| Viewer | 4002 | The pod drains. Not terminal |
| Viewer | 4018 / 4019 | The camera or the relay is at its subscriber cap |
| Viewer | `403` before the upgrade | Any refused view ticket, or a banned address |
| Viewer | `404` before the upgrade | An unknown camera, dialled without a view ticket this pod would admit |
| Publisher | 4000 | The relay ended the camera (§5.2 steps 6 to 8), or it was never attached. Terminal: a camera never reconnects |
| Publisher | 4006 | An operator killed it, or the address was banned |
| Publisher | 4002 | The pod drains. A camera is not resumed: the owner starts a new one (D6) |
| Publisher | 429 / 500 / 503 session close | Refused after the upgrade: a cap, a failed Lease create, the mint gate |
| Publisher | `403` / `503` before the upgrade | A refused publish ticket / the home unreachable |

A non-home pod proxies the commands to the home, as it does every room
command (docs/44 §4.5). A home move re-issues participant IDs, and the
new home has neither the camera roster nor the consumed nonces. So
cameras do not survive a home move: after the resync each client whose
camera was on closes its publisher with 4014 and starts a new camera,
and every face pauses once. A camera broadcast records the home epoch
from its ticket. The old home ends its cameras as it gives the room up
(step 8), and the pod holding a camera ends it by itself when its Room
informer shows the lease generation past that epoch, so a camera
outlives neither a home that died without a word nor a client that
does not restart.

A camera never appears in the `Room` CR. Cameras are as dynamic as
participants (docs/44 D5). The CR carries the room's setting (D25),
which is what a new home reads to know the room has cameras, and
`status.cameraDenied`, which names who may no longer watch, never a
camera.

**The pod-to-pod calls**, both HTTP/3 POSTs on the relay's own
listener, gated by the cluster PSK, registered only with
`-room-cameras`, and never routed publicly:

| Route | From → to | Body | Answers |
|---|---|---|---|
| `POST /internal/roomcamera/{code}?gen=` | any pod → the room's home | `{op: "consume", ticket, addr}` | 204; 403 a ticket the home refuses; 404 not the home; 409 stale generation; 401 bad PSK |
| `POST /internal/camera` | the home → the pod holding a camera | `{op: "confirm" \| "end", code, nonce, id}` | confirm: 204, or 404 when the pod did not publish that broadcast with that nonce; end: 204 always; 401 bad PSK |

### 5.3 Publishing from the browser

- `getUserMedia({ video })` with the profile's constraints, then the
  existing encoder path with the camera profile (D5). On a phone the
  constraint includes `facingMode`, and the Camera settings popover
  switches front and back.
- A second publish pipeline beside the screen's. Whether the current
  broadcaster session and its store can run two instances in one tab is
  not known; CM0 answers it and CM3 builds whatever it needs.
- On Chrome the encode runs on the main thread (no worker-side
  `MediaStreamTrackProcessor`, CLAUDE.md "Rejected"). A tab that shares
  a screen and a camera runs two encoders there. CM0 measures it.
- Lowest-latency uplink only: datagrams, keyframes on reliable streams.
  The Reliable uplink's per-GOP carrier is for streams.
- Camera off closes the publisher with 4014 and sends `CameraStop`.
  Camera on is a new broadcast with a new ID every time.
- The self view is the local track, mirrored, never a round trip.

### 5.4 Watching

A face is a small player: one `/subscribe` session opened with the
room's view ticket (D22), one `VideoDecoder`, no audio lane, live edge
(D11). The client keeps one unexpired view ticket while any face is on
screen and asks for the next before it runs out. It mounts when the face is on screen
and unmounts when it is not (D20). The decoder's output is drawn
cropped to the bubble or tile.

### 5.5 Layout

The stage has three zones. Which are present depends on what is in the
room and the layout segment.

| Room state | Stage | Left column | Right column |
|---|---|---|---|
| No stream (C3) | People as tiles, in a grid | none | none |
| Streams, Focus (C, C2) | The focused stream, full-bleed | Floats over the stream: the focused stream's owner (with a screen icon) and people on the stage (D14) who are not streaming; the speaker enlarged (136 px, others 84 px, both growing with the window, D27); any face can be dragged anywhere on the stage (D28) | The other streams as thumbnails (216×122), each a button that focuses it, with its streamer's face on the thumbnail's corner |
| Streams, Grid or Fit (C4) | The streams, laid out as today | A reserved gutter (about 170 px) so no face covers a stream: people on the stage (D14) who are not streaming. Not reserved when there are none: someone who is only watching never reserves it | none; each streamer's face (72–144 px with the tile, D27) sits in the bottom-left of their own tile and can be dragged anywhere on it (D29). With faces docked (OD4), the streamers' faces are in the gutter too, each with a screen icon, and the tiles carry none |

Rules that hold in every state:

- **No stream → the layout segment is dimmed.** It lays out streams and
  there are none.
- **Switching Grid ↔ Focus moves only streams.** The left column stays
  where it is, and a streamer's face travels with their stream.
- **Tiles become bubbles when the first stream arrives**, and bubbles
  become tiles when the last one leaves. This is the one animated
  moment; under `prefers-reduced-motion` it is instant.
- **Overflow**: each column shows at most what fits the stage height.
  The rest collapse into a "+N" bubble that opens the People panel.
  Speakers are promoted into the visible set.
- **Idle**: thumbnails fade with the rest of the chrome after the
  existing idle timeout. **Faces never fade** (D30), wherever they are.
  (The first draft faded the bubbles too, keeping the speaker's.)
- **Dragging** (D28, D29): in Focus any face can be dragged anywhere on
  the stage, snapping to an edge near one and never onto another face,
  the column or the thumbnails; the thumbnails can be dragged to the
  other edge, which takes the column with them. In Grid and Fit a
  streamer's face can be dragged anywhere on their own tile, never off
  it. Every place is remembered per room on the device, and a face's
  menu has "Back to the column" or "Back to the corner". This is for a
  game whose HUD sits under a face. (The first draft dragged the
  column as one, between two edges only.)
- **What to show** is unchanged and still lists streams only. Under
  None, faces fall back to initials and no camera downloads (D20).
- **A streamer with no camera** has no bubble on their stream; their
  name chip is enough.

The 170 px gutter costs stream area in Grid: at 1280 wide a 2×2 grid's
tiles are about 540×304 instead of 624×351. When everyone in the call
is streaming and faces are on their streams, there is no gutter and the
grid has its full width.

**Docking** (OD4): a face's context menu in Grid and Fit offers
`Move faces to the side`, and, once docked, `Put faces on streams`. It
is one setting for all streamers' faces, remembered per device. Focus
is not affected: its thumbnails keep their faces.

**Phones** (OD9) are in this milestone. A phone shows Focus only, as
today. Its layout for faces, thumbnails and the call bar is drawn on
the canvas; the owner chose board P3 (OD23): two pages, the stream
and the people, with a swipe between them.

### 5.6 Controls

- **Creating a room** (D25): a second checkbox under "With voice chat,
  if the server has it" on the broadcaster's room hand-off: "With
  cameras, if the server has them". Unchecked every time. The app
  cannot know before the mint whether the relay has cameras, as with
  voice, so the label says so.
- **Call bar** (D17). Camera on is a filled button, the same treatment
  as the checked layout segment. The Camera caret opens a popover with
  the camera to use and a "Mirror my view" switch. Voice has no
  microphone picker today; the camera needs one on day one because
  laptops with two cameras and phones with front and back are the
  common case.
- **Join card** (D19): the existing "How do you want to talk?" card,
  with the preview above it. Joining voice with the camera toggle on
  starts the camera after the voice session connects.
- **Tile and bubble menus**: a face's context menu offers what the
  voice roster row offers today (per-person volume), plus "Hide
  camera for you", remembered per room like What to show. It is keyed
  by the person's nickname, so it follows a rename to someone else; a
  known limitation, not a decision. A dragged face's menu also has
  "Back to the column" (Focus) or "Back to the corner" (its tile)
  (CM10). It opens on the right button, a long press, or Enter and
  Space on the focused face, and on a touch tap except on an
  edge-to-edge tile; **never on a mouse's left click** (owner,
  2026-12-06: in a call the other person's tile fills the stage, so
  every click on the stage opened their volume).
- **Permission denied or no camera**: the Camera button stays, and
  pressing it shows one line saying why, as the microphone does
  (`failureText` in `voiceCopy.ts`).

### 5.7 New words

Every new string goes into `roomCopy.ts` or `voiceCopy.ts` with a test,
as the existing ones do. New labels in this design: `Camera`,
`Turn camera on` / `Turn camera off`, `Camera settings`, `Share screen`,
`Stop sharing` and `Starting…` (D18),
`Mirror my view`, `Hide camera for you`, `Move faces to the side`,
`Put faces on streams`, `Switch camera` (phones: front and back),
`With cameras, if the server has them` (D25; removed 2026-12-07, docs/95 D18), `Back to the column` and
`Back to the corner` (CM10), and the
join card's camera sentence. Everything else on the canvas is an existing label.

### 5.8 Rollout: the whole fleet first, then `-room-cameras`

Added 2026-11-29, after review. **Turn `-room-cameras` on only once every
relay pod runs an R89 build.** A pod older than R89 knows nothing of
cameras: an edge pull from it to a camera's origin makes a hub with no
camera mark, and it serves that camera's viewers on a plain `/subscribe`,
with no view ticket, no deny-list and no revocation. In a mixed fleet the
ticket gate of D22 is therefore only as strong as its oldest pod. Nothing
in the wire or the Lease can make an old pod refuse, so the order is the
operator's: roll the release out to the whole fleet with cameras off (off
is byte-identical to a pre-R89 relay, §1's criteria and the CM2 off-path
test), then turn them on in a second
rollout. Turning them off again is safe at any time.

Two settings go with it, both checked at startup and by the chart:
`-room-cameras` needs `-rooms`, and in cluster mode an explicit
`-resume-token-key`, from which every pod derives the camera ticket key
(D7; `-publish-secret` alone is refused). The sampler and the portal have
no such order (D23). `docs/self-hosting.md` §10.1 says the same for
operators.

| Goal | Verified by |
|---|---|
| A cluster relay with cameras and no explicit key does not start | `TestCameraKnobs` (config), the chart's `fail` and CI's render checks |
| A single pod without the key still runs cameras, on a per-process key | `TestCameraKnobs`, `TestCameraKeyNeverDerivesFromThePublishSecret` |
| The rollout order is written where an operator reads it | `docs/self-hosting.md` §10.1, the chart's `values.yaml` comment |

---

## 6. Risks and prohibitions

- **A view ticket is checked when a session opens and stays valid
  for its lifetime**, so a removal has to do two things on every pod:
  close the sessions already open and refuse that participant's
  tickets until they have expired (D22, OD11). Until CM2 has built and
  tested both across pods, a removed person with a modified client
  could keep watching faces; the milestone does not ship without it.
  A leave is handled the same way.
- **A camera's broadcast ID is still never displayed** and never in a
  share link. The view ticket is the gate; the ID staying out of sight
  is the second line.
- **Never expose a camera's broadcast ID raw** in `/statusz`, metrics
  or telemetry; key it by the per-process HMAC like any broadcast.
- **`gawk-sampler` scores faces from the first release** (D23). Its
  prohibition holds unchanged: no frame bytes are written, logged,
  posted or exposed. Its model was calibrated on game streams and
  cameras run in the streams' mode (OD18), so an operator who enforces
  on streams should expect false flags on faces until CM7 has tuned
  them. The terms must say that cameras are screened.
- **No camera video is ever written to disk, logged or recorded by
  gawk.** The docs/80 D24 rule for voice, extended; CM2 adds the
  source-walk test.
- **Echo**: docs/80 OD17 accepted echo without a headset and its
  echo-cancellation rows are still open. Camera calls move people from
  headsets to laptop speakers. CM0 includes those rows.
- **A camera is content from someone without a publish secret.** D24
  limits it to participants with the attach grant, D8 caps its rate
  and count, and D23 screens it. If the owner decides cameras should
  not need the grant (§10 OD-B), this is the risk taken: up to
  `-max-room-cameras` × `-camera-max-bandwidth` of arbitrary video
  into a room from people the attach secret was meant to keep to
  watching.
- **Terms**: the terms of use (docs/29) described game streams. CM7
  revised the bundled text (`gawk-app/src/features/terms/BundledTerms.tsx`,
  version `2026-11-29`, which asks broadcasters to accept again): what a
  camera in a room is and who sees it, that the person who turns one on
  answers for everyone in its view, that cameras are screened as screens
  are and may be flagged when nothing is wrong, and that a camera picture
  is not kept. An operator who serves their own terms (`termsUrl`) must
  revise them: nothing checks that.
- **Churn**: every camera toggle is a broadcast minted and ended, and
  in cluster mode a Lease claimed and released. `-conn-rate-limit`
  (3/s, burst 10 per address) bounds it per client. CM0 measures a
  toggle's cost on the reference deployment.

---

## 7. Out of scope

- **The iOS app and the desktop broadcasters.** docs/67 OD1 calls
  camera broadcasting a different product, and the desktop apps have
  no camera path. They do not set `RoomCapCamera` and see today's
  room. Watching cameras in the iOS room player is a follow-up.
- **Per-viewer adaptation** (simulcast, SVC). A standing non-goal. The
  consequence is a camera cap sized for a friend group, not a meeting
  of thirty, and one 720p rate for every viewer, phones included.
- **Background blur, virtual backgrounds, filters, reactions.**
- **Recording.**
- **Room chat.** Still reserved (docs/44 §4.11).
- **Cameras in a plain broadcast** outside a room.
- **Turning cameras on or off in a dynamic room after it was created**
  (D25). The setting is fixed at creation, as voice is; a group that
  wants cameras makes a new room.
- **Creating a camera room from the desktop broadcasters or the iOS
  app.** They mint rooms without the parameter, as they do without
  `voice=1` today, so a room made there has no cameras.
- **Cameras for people who joined through a PoP relay's link** (R74).
  A PoP relay holds neither the fleet's ticket key nor its rooms, so
  it could not gate a camera's viewers. A control session that arrives
  over a PoP's link never gets the camera capability, and the home
  refuses a PoP's pull of a camera broadcast (§5.2 step 5).
- **Aligning voice and video clocks** (D10), unless CM0 forces it.

---

## 8. Rejected

- **A · Call grid** as the only model: one tile per person and per
  screen. It is what C3 looks like with no stream, and it is kept for
  exactly that state. With streams, faces compete with games for area,
  and the room looks like every meeting tool.
- **B · Facecam** as the only model: the streamer's face on their
  stream and everyone else in a row below. Its face-on-the-stream idea
  is kept (D15). The row takes height from every stream.
- **D · People rail**: cameras in the pinned Voice panel. The smallest
  change, and 320 px of width for faces nobody chose to look at.
- **Compositing the camera into the stream on the broadcaster** (a
  burnt-in facecam). No extra session, but a viewer cannot hide or move
  it, it spends stream pixels and bitrate, the native broadcasters have
  no camera, and it does nothing for people who are not streaming.
- **Cameras as attachments** (D2).
- **A WebRTC SFU for the call.** Set aside project-wide (CLAUDE.md).
  The camera path here is the same self-owned pipeline as the stream.
- **Delaying voice to match video** (D10).

---

## 9. Chunks

| Chunk | What | Acceptance criteria |
|---|---|---|
| **CM0** | Measurement spike, before any design is final (§9.1) | Every row of §9.1 has a number or a "could not measure, because"; D5, D8 and D10 are revised in place from them; a go/no-go for the milestone is written into §11. **As run** (2026-11-29, after the build, OD24): on the build host in headless Chromium, with `e2e/measure/`. Every row of §9.1 has a number or a "not measured, because" in §11.0, with a go/no-go for what was measured. D5, D8 and D10 were not revised: nothing measured contradicts them, and the rows that would revise them are not measured. Those rows are CM9's |
| **CM1** | Wire: `RoomCapCamera`, the 0x60–0x63 commands, the 0x60–0x62 events, in Go, TS and Rust | Golden vectors byte-identical across the three copies; a parser without the kinds skips them; fuzz and round-trip tests as for the voice records; the `gawk-ios` commit; a test that the parsers shipped before this chunk reject 0x04 in `wantCaps` and in `caps` (pinning what D3's two rules exist for), and that the widened ones accept it |
| **CM2** | Relay: publish and view tickets, `/publish?camera=`, `/subscribe/<id>?camera=`, the camera roster and stream owners, room-scoped lifecycle, `kind: camera` labelling, the three options through `registryOptions` + envs + Helm; the room's camera setting (D25): `?cameras=1` on `/room/new`, the `RoomSpec` field with the CRD schema and the `gawk-admin` commit the `rooms` package requires, the rooms-file entry, the restore on adoption. Starts by reading `internal/transport` and the edge pull path (§4) | Unit tests per command and reject reason; a replayed or expired publish ticket is refused at `/publish` (the nonce is consumed on the home pod; a second publish with it on another pod is refused, and so is any publish while the home pod is unreachable); a camera publish never attached is ended at the ticket's expiry; on a relay with `-publish-secret` set, a `/publish/<id>` reclaim of a camera's ID without the secret is refused, while it is live, after 4014, after a removal and after the grace; a camera whose publisher drops stays in the roster not live for the grace, a new `CameraStart` and `CameraAttach` inside it replace the entry and end the old broadcast, and without one the entry is removed after it; a camera held by another pod is ended with 4014, not 4006, and no ban record is written; `CameraStart` without the attach grant is `Forbidden`, on a party wall and in a secret-gated room; an outstanding ticket counts toward `-max-room-cameras`; a participant that did not ask for the capability gets `caps` without 0x04 in a room where another participant has a camera; a camera `/subscribe` with no view ticket, an expired one or another room's is refused on the origin and on an edge, and a stream's `/subscribe` is unchanged; a removal, a ban and a leave each close that participant's open camera viewer sessions on the origin and on an edge, and a session reopened afterwards with their still-unexpired ticket is refused on both; a camera dies at once when its owner's control session ends for any reason (a leave, a drop, a reload), on 4014, a removal, a ban or a room end, and when the publisher grace expires; in a room at the cap, a camera whose publisher dropped re-tickets and re-attaches; a second `CameraStart` inside the grace supersedes an outstanding ticket whose publish failed, and the unattached broadcast is ended; after a home move the old camera broadcast is ended and a new start succeeds; an operator kill of a camera on a non-home pod removes its roster entry at once, and a `CameraStart` from the same participant afterwards is `Forbidden`; a `CameraStart` while the relay still holds the caller's old publisher as live succeeds and its attach replaces the entry; a superseding `CameraStart` in a room at the cap succeeds, and a late `CameraAttach` with the superseded nonce is refused; a deny-list entry from an old home epoch does not refuse a participant who got the same ID from the new home; a non-home pod proxies; the off-path test (cameras off: byte-identical records, `Unsupported`); with cameras on, a room minted without `cameras=1` passes the same off-path test, and one minted with it advertises 0x04; with cameras off, `cameras=1` is ignored and the room is minted; a camera room keeps its setting after a home move, and a plain room stays plain; a static room takes the setting from its CR and from the rooms file; turning the setting off on a live static room sends every participant a `RoomState` without 0x04, ends every camera with 4014, closes every camera viewer session on the origin and on an edge, refuses a `CameraAttach` for a ticket minted before the change, and refuses a session reopened with a still-unexpired view ticket on both; turning it on sends a `RoomState` with 0x04 to the participants that asked for it and to no others; the carry-all options test; the no-recording source walk |
| **CM3** | App publish: the hello with the camera bit and the one retry without it against a relay that refuses it (D3), camera capture, the camera profile, the second pipeline, toggle, reconnect, device choice | Unit tests for the profile and the encoder configured from the first frame; a hello refused as malformed is retried once without the camera bit, the room then has no camera UI, and a second refusal is not retried; toggle off sends 4014 and `CameraStop`; a dropped publish asks for a new ticket and attaches a new broadcast inside the grace, and never dials `/publish/<id>`; after a control reconnect or a home move a camera that was on is started again as a new camera; after the publisher's moderation notice the app does not re-ticket and shows the camera as ended; a `RoomState` that drops 0x04 while the camera is on closes the publisher and does not re-ticket, and one that adds it leaves the camera off; permission denied and no device each render their line |
| **CM4** | App watch: the face player, the view ticket and its renewal, subscribe-while-visible, live edge only | Component tests with the fake viewer sessions: a face that leaves the screen closes its session, None closes all, a camera change re-dials no stream, a face mounting after the ticket expired gets a fresh one first; a face whose session closes with 4014 while the roster already names a new ID for the same participant re-dials the new ID and never renders as camera off; after a control reconnect the app drops its view ticket and gets a new one before re-dialling any face |
| **CM5** | Room view: the layout model (§5.5), docking, the call bar, the join card preview, speaking rings, overflow, idle, dragging, the new copy | Component tests for each row of §5.5's table and each rule under it; the "appears once" test; every new string in a copy module with a test; no camera UI when the room lacks the capability, including a room created without cameras on a relay that has them; the camera UI appears and disappears when a `RoomState` adds or drops the capability mid-session; the create checkbox is unchecked by default and sends `cameras=1` only when ticked; no Camera button for a participant without the attach grant (D24) |
| **CM6** | Phone layout and phone camera (OD9): canvas board P3 (OD23), two pages with a swipe; front and back camera; the visible-face limit if CM0 calls for one (OD12) | Component tests at phone width; the footer and the call bar fit on screen with the thumb bar's 44 px targets; switching front and back swaps the track inside the one publisher session (the encoder is reconfigured from the first frame of the new track), so the broadcast ID and the roster entry do not change |
| **CM7** | Moderation and policy (D23): the kind on the screening route (`gawk-server/screening`, with the `gawk-admin` and `gawk-sampler` commits it requires), calibration on faces, the admin portal's label and its room form's Cameras switch (D25), the `rooms-manager` create body's `cameras` field, the events' `data` field (with the `gawk-admin` commit the `events` package requires), the terms text | A camera is sampled and its flag is distinguishable from a stream's in the portal, in an event and in `/statusz`; cameras run in the stream mode, with a test; the false-flag rate on faces at the stream thresholds, and whether cameras need their own, are recorded in §11; the announcer ignores a camera's events by default, with a test; a static room created or edited in the portal, and one created by the bot, carries the setting in its CR, with tests; switching Cameras off in the portal on a room with a live camera ends that camera and its viewers' sessions, with a test against a relay; the terms revision, saying cameras are screened, is merged. **As built** (2026-11-29), three of these were met differently or not at all. (1) *Calibration* was not run: §11 says why and what to run. (2) *The announcer* is not in this repository, so there is no announcer test; the events carry the kind (hub test `TestCameraEventsCarryTheKind`, the contract vectors) and the rule is documented for consumers (D12). (3) *The test against a relay* is two tests that share one write, because no harness short of the kind e2e runs the portal and a relay together: `gawk-admin`'s `TestRoomClientCameras` (and its envtest twin, against a real API server and the Room CRD) pins the portal's write as the merge patch `{"spec":{"cameras":null}}`, and the relay's `TestStaticRoomCRCamerasOffAcrossPods` applies that same patch to the CR of a room with a live camera and viewers on three pods and asserts the camera and both viewer sessions end. The two modules share no test code, so the patch is restated in each. |
| **CM8** | e2e: a rooms step with Chrome's fake camera device, single-pod and `e2e-cluster` | A room created with the checkbox unticked shows no Camera button and no call bar. Two browsers in a room created with it ticked: camera on is seen by the other, camera off removes it, the owner leaving ends the broadcast (`/statusz`), a stream beside it never re-dials; a ban, an operator kill and a room removal each end the camera. In `e2e-cluster`, with the viewer on an edge pod: a `/subscribe` to the camera with no view ticket is refused; a removed viewer whose client ignores the removal has its camera session closed, and its next dial with the old ticket is refused. **As built** (2026-11-29): `e2e/cameras.mjs` (single-pod, in CI's `e2e` job) and `e2e/cameras-assert.sh` with `gawk-camsim` (the `e2e-cluster` job); `e2e/README.md` has each step's assertion. Met differently in two places. (1) *The removed viewer* is one whose control session ended while it kept its camera sessions: that is every removal as far as the relay is concerned (§5.2 step 6), and an IP ban cannot be told apart from it in the kind tier, where every client shares one address. (2) *The room removal* is a static camera room taken out of the rooms file, on one pod; a dynamic room has no removal but its empty grace. §11.2 has what was run and what the first run found |
| **CM10** | Faces after the owner's first look (2026-11-30): sizes that grow with the screen (D27), each Focus face dragged on its own with edge snapping and no pile-up (D28), a streamer's face dragged within their own tile (D29), faces that never fade (D30), "Back to the column" / "Back to the corner" | Unit tests: the size rules at their bounds; the snap at and inside 24 px, past an edge and in a corner; the resolver never overlaps a face, the column or the thumbnails and returns null when the area is full; the stored spots per room, malformed input and the room cap. Component tests: a Focus face dragged out of the column lands at its spot and is stored; one let go near the thumbnails' corner takes the nearest free place; two let go on one spot do not overlap; a native Mumble user named like a dragged face stays in the column and leaves the dragged face where it was; Back to the column; the dragged face keeps its element and its camera session; a tile face moves within its tile in Grid and in Fit, lands on the edge when dropped past it and returns with Back to the corner; a thumbnail's face and the gutter's faces do not move; nothing fades. A browser check on a real relay with three fake cameras at 1600×900: the tile face is 144 px on a full-window Fit tile, a Grid face dragged past its tile stays on it, two Focus faces dropped on one spot sit apart, a drop past the bottom-right corner snaps into it, every face's opacity is 1 after the idle timeout |
| **CM11** | Camera latency on Firefox (D31): the encoder that holds frames back, or is slow, is replaced by the next codec family in the same session | Unit tests: `Encoder.held` counts frames inside the codec and not those still queued; an encoder holding 7 frames is replaced by the next family in the same session (one dial, nothing reported); 6 frames are kept; a median of 200 ms over 10 frames replaces it and 9 frames are not enough evidence; an encoder at 40 ms with an occasional 400 ms frame is kept; the next camera on the page starts without the dropped family; when every family is dropped the last one stays. A browser check with Firefox 158 (stock, with FFmpeg) publishing its fake camera into a room on a local relay and a Chromium viewer: the camera ends on VP8 within about a second of being turned on, its encode latency then under 30 ms at p95, and the viewer sees the face throughout. `e2e/cameras.mjs` passes, its Chromium cameras on H.264 |
| **CM12** | Portrait phone cameras (D32): a frame with a rotation or a flip is encoded upright | Unit tests (`preprocess.test.ts`): a rotation-90 1280×720 frame comes out 720×1280 whichever way its display size is read, drawn once from the frame; a rotated frame over the rung is scaled along its upright axes; rotation 180 and a flip keep their size and are still drawn; a frame without orientation passes through untouched. Owner pass: an iPhone in portrait shows upright on a desktop viewer, and turning it re-negotiates the encoder (CM6) |
| **CM9** | Owner pass on the reference deployment | Every milestone criterion marked "owner pass" checked on a laptop and a phone; the lip-sync and load measurements repeated; results in §11 |

Order: CM0, then CM1 → CM2, with CM3 and CM4 against CM2's relay, then
CM5. CM6 and CM7 can run beside CM5, and both are part of the first
release (OD8, OD9): no relay runs with cameras on before the sampler
knows a camera from a stream. Cameras stay default-off after it, as
every optional feature does, on the relay and in each room (D25).

### 9.1 CM0: what is measured

With the shipping stacks (Chrome, Firefox and Safari on desktop; Chrome
on Android and Safari on iOS; the reference deployment's relay and
bridge), not a lab model. The owner chose to build first (OD24); the
third column says what the 2026-11-29 run on the build host covered
(§11.0) and what it left to CM9.

| Question | Decides | Build host, 2026-11-29 (§11.0) |
|---|---|---|
| Glass-to-glass latency of a 720p30 camera through the relay, and mouth-to-ear latency of voice on the same pair of machines: the skew, and its spread over ten minutes | D10. If outside the window: lower the camera's latency (no pacing, drop-to-latest), or accept and say so. Not: delay voice. | The camera's `encode()` → draw through a loopback relay only. Voice and the skew: **not measured** (CM9) |
| Decode and render cost of 1, 4 and 8 camera sessions beside one and four 1080p60 streams, on the reference laptop and on a mid-range phone: stream frame rate, dropped frames, CPU | D8's `-max-room-cameras` default, and whether a phone needs a lower visible-face limit | 0, 1 and 4 faces beside one fake 1080p20 stream, software decode, a contended host. 8 faces, four streams, the laptop and the phone: **not measured** (CM9) |
| Whether a browser limits concurrent WebTransport sessions per page or per origin, and at what number | D8; whether faces need to share a session later | Chromium: no limit up to 256 in one page. Firefox, Safari: **not measured** (CM9) |
| A screen encoder and a camera encoder in one tab on Chrome's main thread: encode queue depth and stream frame rate with the camera on and off | Whether CM3 needs the camera encode elsewhere, or a lower profile while sharing | Measured with a 1080p20 screen and software encoders. A 1080p60 screen and hardware encoders: **not measured** (CM9) |
| Whether the current broadcaster session and stores run twice in one tab | CM3's size | Answered by the build (CM3) and seen working here |
| Picture quality of faces at 720p30 at 800, 1200 and 1800 kbit/s, in a bubble and in a two-person C3 tile on a high-DPI screen; hardware or software encoder chosen per browser; what each phone's camera and encoder deliver when asked for 720p30 | D5's bitrate | The bitrate obtained against the one requested, Chromium's software encoder. Quality, the other rates, other browsers, phones: **not measured** (CM9) |
| A phone on a mobile network receiving 4 and 8 cameras at D5's rate beside one stream: stalls, dropped frames, data used per minute | Whether a phone needs a lower visible-face limit (the only lever without per-viewer adaptation) | **Not measured** (CM9) |
| Time from the Camera click to the first frame on another machine; relay and API-server cost of one toggle in cluster mode | The "under 1 s" criterion; the churn risk in §6 | Click → first face drawn, two browsers on one host, one relay. Another machine, cluster mode, the API server: **not measured** (CM9) |
| Echo with laptop speakers and no headset, each browser's echo cancellation on | Whether docs/80 OD17 still holds once cameras ship | **Not measured** (CM9) |

---

## 10. Open decisions for the owner

Two rounds of questions were answered on 2026-11-27 and are OD3–OD20
in §2, and OD21 and OD22 followed on 2026-11-29. OD23 and OD24 the same day. One remains.

| # | Question | State |
|---|---|---|
| OD-B | Does a camera need the room's attach grant? | This design says yes (D24): no cameras on a party wall, and in a room with an attach secret only for those who joined with it. Raised in review, not yet put to the owner. The alternative is camera permission independent of attach, with the risk §6 states. |

---

## 11. Results

### 11.0 CM0: what the build host measured

Run on 2026-11-29, after the build (OD24), with `e2e/measure/`
(`e2e/measure/README.md` says how to repeat it). **What this is**: the
production app (this branch, `npm run build`) and the relay (this branch,
`-rooms -room-cameras`, one process on loopback) in headless Chromium
159.0.8154.6, on the build host: 8 cores of an Ivy Bridge Xeon
(E3-12xx v2) VM, no GPU, so every encode, decode and composite is
software. Other processes on the host were not stopped; each row gives
the load average. **What the camera is**: Chromium's fake capture fed a
1280×720 30 fps clip (`make-camera.mjs`), a moving test pattern that is
mostly flat colour, with each frame's number drawn across it as eight
black or white squares, so one frame can be followed from the
publisher's encoder to the viewer's canvas. Times are wall-clock, from
`performance.timeOrigin + performance.now()`; every browser ran on the
same host, so they share one clock. "n" is the number of independent
runs; per-frame numbers say how many frames as well.

**What it is not**: no real camera, no hardware encoder or decoder, no
real network (loopback, no loss, no queueing), no display (headless; the
compositor is software), no voice, and nothing but Chromium on Linux. A
face here is cheaper to encode than a face on a camera, and a viewer
here pays for a software compositor that a laptop with a GPU does not.

#### Measured

| Row (§9.1) | Proposed number or threshold | Measured (median, spread, n) | Verdict |
|---|---|---|---|
| Click → first face on another viewer | Under 1 s from the click (§1) | **120 ms** (96–140 ms, n = 5 toggles). Steps, medians: capture opened 17 ms, publish session ready 26 ms, viewer dials the camera 50 ms, viewer session ready 72 ms, first chunk encoded 94 ms, first frame decoded 107 ms, first draw 120 ms | **Holds** on one host and one relay. Evidence that the ticket, attach, roster and view-ticket round trips cost tens of milliseconds, not seconds. Not evidence for a real network, cluster mode (the consume and confirm hops, a Lease), a home move or a phone |
| The camera's encode settings | D5: 1280×720, 30 fps, about 1.2 Mbit/s; GOP 1 s (`CAMERA_PROFILE`) | Opened 1280×720 at 30 fps. Configured `avc1.4D4034` (H.264 Main), 1280×720, 30 fps, 1 200 000 bit/s, `realtime`, `variable`, hardware `no-preference` (software here). Produced **30.0 fps, 1195 kbit/s** (1194–1203, n = 5 runs of 25 s), one keyframe a second, every frame 1280×720 | **Holds**: the encoder delivers the profile it is asked for. Not evidence about picture quality (not judged), about a real face (the test pattern is easier), or about any other browser's or phone's encoder |
| Camera through the relay: publisher `encode()` → viewer draw | No number of its own; it is the video half of D10's window (audio no more than 90 ms ahead, 185 ms behind) | **32 ms** per frame (per-run medians 31.6–33.5; per-run p95 47.4–52.0; worst frame 96 ms; n = 5 runs, 4 514 frames matched). Of it, decode → draw: 13 ms (per-run medians 13.1–13.6, p95 18.5–19.5). It includes about 7 ms of the measurement's own readback on the publisher (the camera's mean encode latency is 14.0 ms with the readback, 7.2–7.5 ms without it, in the two-encoder pass) | **Not a lip-sync number.** It starts after capture and the preprocessor and ends before the compositor and the screen, on loopback; a real camera's capture and a screen's display add to it. It says the relay and the face player add little; it does not say where video lands against voice |
| Firefox's camera encoder (CM11, after the fact) | D31: the camera's frames must come out of the encoder at about the rate they go in | Firefox 158 on Linux (stock, with FFmpeg), headless, a 1280×720 canvas at 30 fps, 1.2 Mbit/s, n = 60 frames per row: every H.264 profile tried (`avc1.4D4034`, `42E01F`, `42E02A`, `640028`, `4D401F`) **1.8–3.0 s** median per frame, `realtime` or not, 7–15 of 60 frames out before the flush; VP9 847–995 ms; **VP8 21 ms** (p95 44–45), all 60 out. In the app, publishing its fake camera into a room: H.264 held 7 frames and was replaced 0.2 s after the camera came on, VP9 took 254 ms median over 10 frames and was replaced 0.8 s later, then **VP8 16 ms median, 27 ms p95, over 591 frames**. Telemetry, Firefox web broadcasts (screens, the same encoder): about 600 ms of encode latency on Windows at 30 fps for Firefox 156–162, 1.4 s on Linux, encode queue 0 | **Fixed by D31** for cameras. Windows was not run here: its encoder is another one (the telemetry shows the same lag), and the rule decides from what the encoder does, not from the platform. Streams from Firefox keep the lag (`BUGS.md`) |
| A screen and a camera encoder in one tab on Chrome's main thread | No number; the question is whether the camera encode must move elsewhere, or take a lower profile while sharing | Screen encoder (1920×1080, configured for 30 fps at 4.4 Mbit/s; the fake screen delivers 20 fps), camera **off → on**, n = 3 windows of 20 s each: **20.0 → 20.0 fps**, encode queue mean 0 / max 0 → 0 / 0, encode latency mean 12.2–13.0 → 11.3–11.5 ms (max 38–43 → 36–41 ms). Camera encoder beside it: 29.9–30.0 fps, queue 0 / 0, latency mean 7.2–7.5 ms (max 23–27 ms), 1201–1204 kbit/s. No long tasks. The browser's CPU: 135–155 % of one core → 210–214 % (load average 1–4) | **Holds** for this case: the camera costs the screen nothing measurable, and nothing queues. Not evidence for a 1080p60 screen (not available headless), for hardware encoders, which have session limits a software encoder does not, or for a laptop under a game's load |
| Whether the broadcaster session and stores run twice in one tab | CM3's size | Answered by the build: CM3 runs the camera as a second publisher beside the screen's. In the pass above both published at once, from one tab | **Holds** |
| Concurrent WebTransport sessions in one page | D8: each visible face is one session | **No limit met**: 256 of 256 sessions to the relay opened from one page and stayed open (opened one after another; median 14 ms each, 3–26 ms); 128 of 128 in an earlier run. n = 2 | **Holds for Chromium**: eight faces and four streams are far below anything it refuses. Firefox and Safari: not measured |
| Receive cost of 0, 1 and 4 faces beside one stream | D8's `-max-room-cameras` default (8); §1: a room at the cap keeps every stream at its frame rate | A viewer at 1280×760 in a room with one stream (the fake screen, 1080p at 20 fps) and N cameras, n = 3 windows of 30 s per N. The viewer browser's CPU, as % of one core, total (renderer / GPU process): **N = 0** 201–204 % (86–87 / 110–112), stream decoded at 17.7–19.8 of 20 fps, rAF 60/s, load 3.7–6.3. **N = 1** 235–238 % (118–120 / 106–109), the face at 30.0 fps, stream 15.7–18.1 fps, rAF 60/s, load 3.6–5.0. **N = 4** 232–234 % (152–153 / 59–61), faces at 25.4–27.7 fps, stream 18.4–19.0 fps, rAF 37–38/s, load 6.5–8.2. No long tasks at any N. The relay process: 5.7 % (stream, one viewer), 10.2–10.4 % (one camera), 18.2–18.5 % (four) | **Not measured as asked.** One face costs the viewer's renderer about a third of a core in software (decode and draw of 720p30). At four, faces fell to about 26–27 fps and the compositor to 38 frames a second while the eight cores were near saturation (the four publishers' software encoders alone took 164–168 % of a core), so this does not say whether the viewer or the host ran out. The stream kept its rate within the noise of N = 0. Nothing here is the reference laptop or a phone |
| Eight faces | D8: 8 per room | Run, and **not valid**: feeding eight cameras took eight software encoders on the same host (307–313 % of a core) and drove the load average from 9 to 22 on 8 cores. Also, at 1280×760 beside a stream only **four** faces were on screen, the others in the "+N" overflow (§5.5), so the viewer watched four (D20) | **Not measured.** A host that can encode eight cameras and still leave the viewer alone is needed, or the reference laptop watching eight real people (CM9) |

#### Not measured, and who measures it

All of these fall to CM9, the owner pass, on the reference deployment, on
real machines, as §9.1 asks.

| Row (§9.1) | Why not here |
|---|---|
| Lip sync: camera glass-to-glass against voice mouth-to-ear, the skew and its spread over ten minutes (D10) | It needs a real camera, a microphone and a speaker on the same pair of machines, judged against each other. This host has no audio hardware, and room voice runs through murmur and the bridge, which this pass did not start. No comparison of the two pipelines' timestamps was made, so **no skew number exists**; the 32 ms above is the video path's middle only |
| Decode and render cost on the reference laptop and on a mid-range phone; four streams; eight faces | Neither device is here; software decode and compositing on a contended VM are not either of them; eight faces were not valid (above) |
| Firefox and Safari: WebTransport session limits, Safari's encoder, the Firefox `<video>` capture path (Firefox's encoder on Linux: CM11's row above) | Only Chromium runs here headless with the fake devices the passes need |
| Picture quality at 800, 1200 and 1800 kbit/s, in a bubble and in a two-person tile on a high-DPI screen | A judgement by eye, of a real face, on a real screen. The test pattern says nothing about faces |
| What each phone's camera and encoder deliver when asked for 720p30 | No phone |
| A phone on a mobile network receiving 4 and 8 cameras: stalls, dropped frames, data per minute | No phone, no mobile network; loopback has no loss or queueing |
| Click → first frame on another machine; relay and API-server cost of one toggle in cluster mode | One host, one relay, no cluster; the CM8 kind cluster runs on the same host and would measure the host, not the API server |
| Echo with laptop speakers and no headset | No speakers, no microphone |

#### Go / no-go

**Go, for what this host can say.** Nothing measured contradicts a number
the build relies on: the camera encodes at D5's profile and rate, a
second encoder in the tab costs the screen's encoder nothing measurable,
Chromium opens far more WebTransport sessions in one page than D8's cap
needs, and a camera reaches another viewer in about a tenth of a second,
well inside the one-second criterion. **None of this is the milestone's
go/no-go.** That is D10's lip sync and OD12's phone question, and both
are unmeasured. The receive cost is the open risk: one software-decoded
720p30 face cost a third of a core here, and whether a phone carries the
four faces a stream leaves room for, or a laptop with no headset room to
spare carries eight, is CM9's to find. If it does not, the knobs are the
ones the design already names: `-max-room-cameras` (D8) and the phone's
visible-face limit (OD12, CM6). D5, D8 and D10 stand as written until
CM9.

Seen on the way, not a defect: a relay at the defaults holds one stream
and four cameras (`-max-broadcasts` 5, D8), so the fifth camera in the
first `faces` run was refused. The app gave up after three tickets and
said so, as built. `docs/self-hosting.md` already tells an operator to
raise the cap; the measurement relay raises it.


### 11.1 CM7: the false-flag rate on faces — not measured

**Not measured, and no number here should be read as one.** The CM7 row
asks for the false-flag rate on faces at the stream thresholds and for a
verdict on whether cameras need thresholds of their own. Measuring it
needs the real detector weights and real camera footage. Neither exists
in the build environment: the weights are AGPL-3.0, are never in the
repository or an image (docs/71 §8.1), and are fetched at deploy time;
CI and the dev stack run a generated test model whose scores say nothing
about faces. So cameras ship in the stream mode with the stream
thresholds (OD18) and **an unknown false-flag rate**.

What the owner or an operator runs to get it, on a deployment with the
real model:

1. Sampler in `observe` mode (it pages no one), `rooms.cameras.enabled`
   on the relay, and cameras used in rooms for real: several people,
   different lighting, at least the hours the stream calibration used
   (docs/71 CF9: 100 broadcast-hours) or a stated smaller number.
2. Portal → **Calibration** → replay the deployed rule (`threshold`,
   `window`, `windowHits`) over that period. The result's **Of which
   cameras** line is the cameras' would-trips, sessions, broadcast-hours
   and would-trips per 100 hours; the streams' share is the total minus
   it. The same numbers are `cameras` in `POST /api/v1/screening/replay`.
3. Cross-check with the observed flags by kind
   (`GET /api/v1/content-flags?mode=observe&state=all&kind=camera`, and
   `kind=stream`) and with the samplers'
   `gawk_sampler_window_trips_total{kind}` over
   `gawk_sampler_samples_by_kind_total{kind}`.
4. Judge the camera trips by looking: a replay counts trips, not
   mistakes. A trip is a false flag only if a person who saw the camera
   says so.

To record here when it has run: the model and its version, the rule,
camera broadcast-hours and sessions, camera would-trips and how many
were false, the same four numbers for streams over the same period, and
the verdict.

The verdict has a cost either way. Cameras cannot have their own
threshold today: the sampler has one rule (`gawk-sampler`'s
`TestCamerasRunInTheStreamModeAndThresholds` pins it), so "cameras need
their own" is a new chunk (a second rule in the sampler, keyed by the
kind it already carries), not a setting. Until the number exists, an
operator who screens in `flag` mode with a deadline or an auto-kill
policy should expect that either could end a camera on a false flag.

### 11.2 CM8: the first run of the relay and the app together

Until CM8 the relay (CM2) and the app (CM3 to CM6) had been built against
this document and had not met. They were run together on 2026-11-29, in
headless Chromium on its fake camera, on one relay and on a two-pod kind
cluster with the chart.

**The protocol held.** Creating a room with and without cameras, the
publish ticket, the attach, the roster, the view ticket, the face player,
camera off, the owner leaving, an operator's kill and the `Forbidden`
after it, a room removal, an IP ban, and across pods the consume, the
confirm, the edge's Lease read, the deny-list and the 403s: each worked
the first time it was tried. Nothing in the wire or in §5.2 changed.

**What it found**, each fixed with a test that failed first:

| Found | Cause | Fix |
|---|---|---|
| On a fleet at its broadcast cap, pressing Camera left camera hubs with no publisher on the pod for five minutes each, three a press, and they filled the pod's own cap | The cluster-wide cap binds at the origin Lease's creation, after the upgrade; a refused mint leaves its hub to the broadcast grace, and a camera took that path too | The camera's hub is removed with the refusal (`claimMint`; `TestCameraRefusedAtTheClusterCapLeavesNoHub`) |
| A person's initial flashed through their face whenever the bubble or tile changed size, and stayed until the next frame | A face's canvas takes its box's size, and setting a canvas's size clears it | The canvas keeps its picture across the change (`resizeKeepingPicture`). *Superseded 2026-12-07: the canvas is now the frame's size and CSS crops it (`object-fit: cover`), so a box change never touches it; this also fixed iPhone Safari squeezing a face into its tile instead of cropping it.* |
| Below 1100 px a toast and "Tap for sound" were drawn over the call bar, and at full width over the camera's failure line | All three had fixed heights over the footer, and the bar's lift was a container query nothing else could see | One stack above the bar, wherever it is (`CallBar`'s `above`) |
| Below 1100 px a streamer's face on a bottom-row tile in Grid and Fit, and that tile's volume and pop-out, were drawn under the call bar | Tile chrome cleared the footer's band only | The room view measures the stage, tells the bar and the stage where the bar is, and raises the bottom chrome band to the bar's top |

**Seen and left**, for the owner:

- **Speaker promotion re-dials.** On a phone's People page and in a full
  column, a speaker takes the place of the last quiet person (§5.5) and
  gives it back when they stop. Each swap closes one face's session and
  opens another's (D20). With several people talking in turn that is a
  steady trickle of dials. It is what the design says; a promotion that
  sticks until someone else needs the place would dial less.
- **A camera's ticket is in the browser console.** `connectWebTransport`
  logs the URL it dialled, as it does a stream's with its resume token, and
  a camera's URL carries the publish or view ticket. Both are short-lived
  (30 s single use, 60 s). Not changed here.
- **The corner face fades with the chrome in Grid and Fit.** A streamer's
  face on their own tile goes when the header and footer fade, and comes
  back on a pointer move. §5.5's idle rule says bubbles fade; whether a
  face on a tile is one was not put to the owner.
- **The phone's footer is two rows**: the call bar, and under it the
  existing footer (layout, What to show, volume, leave). Board P3 draws one
  thumb bar. Both fit at 320 px wide; at 390 px the playback preset's
  label is cut to "B…".
- **A name beside the Mumble tag is cut short** on a bubble ("nati…").

**Run, and how**:

- `e2e/cameras.mjs`: all seven steps pass, about 20 s, repeatedly.
- `e2e/cameras-assert.sh`: all six steps pass on a local two-pod kind
  cluster with the chart (kind v0.31, node image v1.34.0, the relay image
  built from this branch), four runs, with the viewer's twelve flows on
  both pods in each. Not run: the `e2e-cluster` job itself, which runs on
  release-please PRs and on dispatch.
- By hand in the same browser, with room voice through a real murmur and
  bridge: the join card and its preview, tiles with nobody streaming,
  bubbles when a stream arrives, Focus with three thumbnails and two
  streamers' faces on them, Grid and Fit with the gutter, the phone's two
  pages. Screenshots were taken at 1280×760, 900×700 and 390×844 and
  compared with the boards by eye.

**Not run**: a home move with a camera on, and a camera that comes back
after a room-session reconnect, in a browser. A lab relay restarted under
headless Chromium was not re-dialled for minutes (`docs/gotchas.md`), so
the attempt showed nothing about the app. Both are covered by CM2's and
CM3's own tests only. Firefox and Safari were not run at all. No row of
§9.1 was measured in CM8: the host ran seven browsers on software encoders
at a load average over 50, and cameras there delivered 2 to 7 frames a
second, which says nothing about the product. CM0's own passes, with fewer
browsers at a time, are §11.0.
