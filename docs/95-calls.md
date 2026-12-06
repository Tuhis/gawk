# R91 — Calls: a room with cameras is a call

**Status**: designed 2026-12-05 and 2026-12-06 with the owner on a design
canvas; the owner's decisions are in §2. CL0, the Mumble permission spike,
ran on 2026-12-06 against real murmur 1.5.939 and 1.6.1001 (§10). The
chunks are in §9. **CL1 to CL8 are built (2026-12-06)**; what the build
changed is in §12. CL9 (the lobby) and CL10 (the e2e script and the
revision notes in docs/44 and docs/93) are not done.

**Design canvas**: <https://claude.ai/artifact/LRHSQSqgJfpX88AVGQoqwd>.
The canvas is private to the owner until shared from its Share menu. Its
boards were not rendered or checked while they were drawn, so their
spacing is a sketch, and the faces and shared screens in them are
placeholders. Where this document and a board disagree, this document is
the decision (§2 lists what changed after the boards were drawn).

**Scope**: the web app's landing page and room view
(`gawk-app/src/features/landing`, `features/room`), the relay's room
registry and `/room/new` (`gawk-server/internal/roomsrv`,
`internal/transport`), the room control protocol
(`gawk-server/wire/room.go` and its two mirrors) for one new event, the
public `gawk-server/voice` link messages, and the Mumble bridge's
temporary channels (`gawk-mumble-bridge/internal/bridge`,
`internal/mumble`). No change to the media wire, the hub, the camera
path, the `Room` CRD, the desktop broadcasters or the iOS app beyond the
wire mirror (§7).

---

## 1. Why, and what "done" means

R89 made a room with cameras a call with faces, but the way in is still a
streaming tool's: start a broadcast, open the Room sheet, tick two boxes,
then join voice from a panel. Someone who wants to talk to their family
does none of that. This milestone makes the call the thing you start:
one link on the start page, a room that opens with nobody sharing, voice
already on, and faces as the picture.

A call is not a new object. It is a dynamic room with cameras and voice
(D1), so everything R42, R79 and R89 built is the call.

### Milestone acceptance criteria

| Goal | Verified by |
|---|---|
| From the start page, one click opens a call and shows its link, with no broadcast | CL4 unit tests; CL10 e2e on a real relay |
| The relay creates a call room without a broadcast only when the operator allows it, and under caps | CL1 tests, the chart render check, `TestRoomOptionsCarryAllKnobs` |
| Joining a call puts you in voice without a prompt, hearing the others | CL5 unit tests; CL10 e2e: no `getUserMedia` call before Unmute |
| Unmute asks for the microphone, and a refusal leaves you listening with a line saying so | CL5 unit tests |
| With nobody sharing, the other people's faces fill the stage edge to edge and you are a circle in the corner | CL6 unit tests; CL10 e2e geometry |
| Nothing changes size or place when someone speaks | CL6 unit tests |
| A call's Mumble channel refuses everyone but the bridge's users, and the app says so only after the bridge read that back | CL2 tests on real murmur 1.5 and 1.6; CL3 tests; CL5 unit test |
| Rooms without cameras look and behave as before | the existing room and voice suites pass unchanged |

---

## 2. Owner decisions (2026-12-05 and 2026-12-06)

| # | Question | Decision |
|---|---|---|
| OD1 | Where does a call start? | **A "Start a call →" link on the start page**, as quiet as "Start a stream →". The code boxes stay the main thing and the heading becomes "Join with a code". This reverses docs/44 §4.9 for calls (D2). |
| OD2 | Is a call its own kind of room? | **No.** "Call mode" is a room with cameras. One room model, as docs/93 D13 says. |
| OD3 | What is on stage when nobody shares? | **The other people's faces, edge to edge.** No padding, a 2 px gap, as stream tiles have. |
| OD4 | Is voice a separate step? | **No.** Joining a call joins voice, listening. The browser asks for the microphone at the first Unmute and for the camera at the first Camera click, never before. Someone who was unmuted last time and whose browser already allows the microphone starts unmuted. |
| OD5 | How do you see yourself? | **Always a circle in the bottom-right corner**, never in the grid or the face column. It carries your microphone mark and never fades. |
| OD6 | Does the speaker's face grow? | **No.** Nothing moves or resizes when someone speaks: a green outline and a green name, as in voice rooms. This revises docs/93 D27 for the speaker (D9). |
| OD7 | Do controls fade? | **Yes**, after the room's 3 s idle timeout while a screen is on stage, the call bar included. Faces and your own circle with its microphone mark do not. |
| OD8 | Layout modes | **Grid, Fit and Focus are not offered in a room with cameras.** The stage arranges itself; with two or more screens a two-way switch, All screens / One big, appears. |
| OD9 | The People panel in a room with cameras | **One panel, with the parts the call bar covers switched off**: no Voice section, no Leave voice, no "Start streaming here", no kind line under a name. Rooms without cameras keep today's panel. |
| OD10 | Share screen | **A split button**: the button shares from the browser; its arrow offers "Share from the desktop app". |
| OD11 | Leave | **In the call bar.** |
| OD12 | Is a call's voice private? | **The bridge makes it so and checks it, for calls only.** Rooms with voice and no cameras keep the shared channel and its notice. The app says "Only people in this call can hear you" only after the check. |
| OD13 | Left out for now | **Remembering rooms ("Your rooms"), and raise hand.** Reactions too (2026-12-06, after CL8). |
| OD14 | Someone on the Mumble server got into a call's channel before the lock | **They stay, and the people list shows them** (2026-12-06, after CL2 was built with a remove-and-recreate step). The bridge does not remove the channel. A proper way for Mumble users to join a call comes later. |

What changed after the boards were drawn, and is therefore not as the
canvas shows it:

- The lobby does not claim the call is private (D12): the app cannot know
  before it joined. The line is in the Microphone popover.
- Deafen stays on the call bar (D10), where it is today, rather than
  moving under ⋮.
- With two or more screens, faces sit in today's side gutter, not in a row
  of tiles under the screens (D8).
- The lobby (CL9), chat, the mini window, the "Listening" mark
  and the after-call screen are not in this pass (§7, §9).

---

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **A call is a dynamic room with cameras, and with voice where the relay has a bridge.** There is no call flag on the room, in the CR or on the wire: `RoomCapCamera` in the room's state is what the app keys on. | OD2. Every rule about a call then has one definition, and a room made with cameras from the broadcaster page is a call too. |
| D2 | **`CONNECT /room/new?call=1` mints a room with no broadcast.** It asks for cameras and voice itself, ignores `broadcast`, `resume` and `label`, and the minting session is the creator and the first participant. It is refused with 404 unless the relay runs `-room-calls` and `-room-cameras`. *This replaces docs/44 §4.4 step 1's "only a publisher creates a dynamic room" for calls only*; a room without `call=1` still needs a live broadcast. | OD1. A call has nothing to prove ownership of, so the proof-by-broadcast gate cannot apply. Default off, as `-room-cameras` is. |
| D3 | **What stands in for the gates a broadcast brought.** (a) `-room-create-secret`, when set, is required as today. (b) `-publish-secret`, when set, is required as `secret=`: a call room lets its participants publish cameras, which is publishing. (c) `-max-rooms` counts call rooms with the others. (d) **`-max-calls-per-ip`** (default 2) caps the call rooms one source address has open on a pod; the count drops when the room ends. (e) The connection rate limiter and the IP ban run first, as on every route. | Without a broadcast, "one room per broadcast" (docs/44 D1) no longer bounds how many rooms one client holds, and a participant-only room would let anyone publish cameras past the publish secret. The per-address cap is per pod: a fleet does not share it, and `-max-rooms` remains the fleet-wide bound. |
| D4 | **The app shows "Start a call →" only when the deployment says so**: `startCalls: true` in `config.js` (the app chart's value). A relay that refuses still answers 404, and the app then says the server does not offer calls. | The app cannot ask a relay what it allows before connecting (it never fetches `/statusz`), and a link that always fails is worse than no link. |
| D5 | **Starting a call is the route `#/call`.** It mounts the room view with a mint target; on the first room state the URL becomes `#/room/<code>` by `history.replaceState` (no remount, so the creator's session lives on) and the creator token is stashed as a room grant in session storage, so a reload of that tab is still the creator. | The broadcaster page already hosts a minted room without a route change. A reload must not turn the person who started the call into a guest who cannot end it. |
| D6 | **In a room with cameras and voice, joining the room joins voice, listen-only.** One attempt per room join, after the first room state. If voice is unavailable the bar shows "Join voice", which now joins directly instead of opening the panel. | OD4. Listen-only never calls `getUserMedia` (docs/80), so there is no prompt. |
| D7 | **Unmute from listening restarts the voice session with a microphone.** The call bar shows a green "Unmute" while listening; it leaves voice and joins again with capture, unmuted. If capture fails (refused, no device) the app joins listen-only again and shows one line above the bar. The last state is remembered on the device (`gawk:call-mic`); on the next join, `on` plus a browser permission already `granted` joins with the microphone at once. | Listen-only is fixed at the voice hello on the bridge, and no capture or encoder exists in that session, so there is nothing to upgrade in place. The restart costs a fraction of a second once per call. |
| D8 | **The stage arranges itself in a room with cameras.** No stream: the others' faces as edge-to-edge tiles. One stream shown: Focus, faces as circles. Two or more: the person's choice between All screens (today's Fit, faces in its gutter) and One big (Focus), All by default; clicking a stream makes it big. The Grid · Fit · Focus segment is not rendered; the two-way segment is, only with two or more streams. | OD3, OD8. This is docs/93's layout model with the choice of mode taken away where there is nothing to choose. |
| D9 | **You are never in the tiles, the column or on your own stream tile; you are one circle in the bottom-right corner**, above the call bar, with your name chip reading "You" and your microphone state. **No face is drawn larger for speaking** in any layout; the speaker's outline and name turn green. *Revises docs/93 D27*: the speaker sizes (15 % of the stage, 136–184 px) are gone and every Focus circle uses the bubble size. | OD5, OD6. One place to check how you look and whether you are muted. A column that reflows every time the speaker changes moves faces over whatever is being read. |
| D10 | **The call bar**: Unmute or the microphone toggle with its settings arrow, Camera with its arrow, Share screen with its arrow, Deafen, then Leave. It fades with the rest of the chrome (OD7). *Revises docs/93 D17*, which had no Leave and never faded. The footer's own Leave is not rendered in a room with cameras. | OD10, OD11. With your microphone mark on your own circle, the bar is no longer the only sign that the microphone is live. |
| D11 | **"Share from the desktop app" opens the desktop link and stays in the call.** It does not hop to `#/broadcast`. | The hop unmounts the room view and ends voice and the camera (docs/93 D18's reason). The desktop app joins the room with the link's own room and name. |
| D12 | **A call's temporary Mumble channel is locked by whoever creates it, before any audio goes there.** Right after creating the channel the bridge's connection sets the channel's own ACL (deny `@all` Enter, Traverse, Speak, Whisper, TextMessage and Listen; grant the access-token group those plus Write and Move) and reads it back. A connection that joins an existing channel reads the ACL back and reports what it found. Whoever entered, or started listening, before the ACL stays; the room's voice roster names them, the listener included (OD14). *Revised 2026-12-06: the first version removed and recreated such a channel, at most twice.* | OD12, OD14, CL0 (§10). The creator of a temporary channel has Write on it, so this needs neither Ice nor the operator. A stranger who entered or started listening before the ACL keeps hearing; the owner chose to show them over removing the channel. |
| D13 | **Private is asked for by the relay and answered by the bridge.** The relay sets `private: true` on the `voice` link's Observe and Accepted messages for a dynamic room with cameras; the bridge answers in each session's Joined. The relay holds the room private while at least one session is joined and every joined session said so, and tells participants with a new out-of-sequence room event, `RoomEventVoicePrivacy` (0x52). | The relay's home pod is the authority over a room's voice (docs/80 D2). A new event kind is skipped by parsers that do not know it, where a new flag bit in an existing record would be rejected by every shipped parser. |
| D14 | **The app's notice follows the event**: "Only people in this call can hear you." while the room is private, today's Mumble notice otherwise, in the Microphone popover. | OD12: never claim it before the check, and say the truth when the check fails. |
| D15 | **The People panel in a room with cameras** renders its header, a Streaming section only while something is attached, People without the kind line, and the creator's End room. No Voice section and no "Start streaming here". | OD9. |

---

## 4. Where it plugs into the existing code (grounded)

- **Mint**: `handleRoomNew` (`gawk-server/internal/transport/room.go`)
  and `Registry.Mint` (`internal/roomsrv/registry.go`). `Mint` requires a
  known broadcast and its resume token and attaches it. A call needs a
  sibling path that reserves the code the same way (`Options.Reserve` in
  cluster mode), applies cameras and voice, arms the empty grace and
  attaches nothing. `AdoptDynamic` and the janitor need nothing from an
  attachment, so a re-homed call is restored from its CR as any room is.
- **Knobs**: `internal/config/config.go`, `roomOptions` in
  `internal/serve/options.go` (guarded by `TestRoomOptionsCarryAllKnobs`),
  `limits`, `sanitized.go`, `gawk-server/docs/flags.md`, the chart's
  `values.yaml` and `templates/deployment.yaml`.
- **Voice link**: `voice.Message` (`gawk-server/voice/link.go`), filled in
  `internal/transport/voice_observer.go` and `voice_session.go` from
  `roomsrv.VoiceRoom` and `VoiceAccepted`, which are built with the room
  in hand.
- **Bridge**: `enterTemp` (`gawk-mumble-bridge/internal/bridge/mumbleconn.go`)
  is the one place both modes create or join a temporary channel: the
  observer in observer mode, the first voice user in Ice mode (docs/89 D5).
  `internal/mumble` already encodes `ACL`; it gains the query, the reply
  and channel listeners (written during CL0).
- **App**: `LandingPage.tsx`; `routing.ts` and `App.tsx`;
  `transport/room-session.ts` (`RoomTarget`, `url()`); `RoomScreen.tsx`
  (`capable`, the layout mode, the chrome fade, the footer);
  `stage/stagePeople.ts`, `StagePeople.tsx`, `CallBar.tsx`;
  `voice/voiceController.ts`; `RoomPanel.tsx`.

---

## 5. Design

### 5.1 Relay: minting a call (CL1)

`/room/new?call=1[&create=…][&secret=…][&name=…]`. Checks in order, each
answering before the upgrade: draining (503), rate limit (429), IP ban
(451), calls enabled and cameras enabled (404), the create secret (403),
the publish secret (403), the per-address cap (429), `-max-rooms` (429),
the store (503).

`Registry.MintCall(ctx, MintCallRequest{CreateSecret, Source})` returns
the same `MintResult`. The room is `KindDynamic` with cameras, and with a
temporary Mumble channel when voice is enabled and under
`-voice-max-rooms` (a call without voice is still a call: faces and no
sound, and the bar shows no microphone). It has no `minter`. The source
address is kept on the room for the cap and released in `EndRoom`.

New knobs, all plumbed through `roomOptions`:

| Flag | Env | Default | Chart value |
|---|---|---|---|
| `-room-calls` | `GAWK_ROOM_CALLS` | `false` | `rooms.calls.enabled` |
| `-max-calls-per-ip` | `GAWK_MAX_CALLS_PER_IP` | `2` | `rooms.calls.maxPerIP` |

`-room-calls` without `-rooms` and `-room-cameras` is a startup error, as
`-room-cameras` without `-rooms` is. The chart fails the render the same
way.

Events: a call room publishes the room-opened event as any dynamic room.
No event carries the source address (CLAUDE.md: no event carries a
publisher IP, and a call's creator is the nearest thing to one).

### 5.2 Bridge: the private channel (CL2)

`voice.Message` gains `private` (JSON, omitted when false) on Observe and
Accepted (the relay asks), and on Roster and Joined (the bridge answers).
An old bridge ignores the request and never answers, so the room is never
marked private; an old relay never asks.

In `enterTemp`, when the room asked for private:

1. **We created the channel.** `SetACL` with the two entries of D12, then
   `QueryACL` and compare the channel's own (not inherited) entries with
   what was sent. Anyone who got in or started listening before the ACL
   is left there (OD14).
2. **The channel existed.** Join it, `QueryACL`, and report private only
   if both entries are there. A refusal to read (no Write: the channel was
   made without the ACL) reports not private.

The bridge never moves a stranger out and never removes the channel over
one (OD14). In observer mode a private room's roster is everyone who
hears the channel: the users in it and the users listening to it from
another channel, so the app's People list shows both with its "Mumble"
mark. In Ice mode the roster comes from murmur's Ice users, which carry
no listeners. So each voice session of a private room also reports the
outside listeners its own Mumble connection sees, on its session link
(`voice.TypeListeners`, the whole set on every change, in both modes),
and the relay adds them to the room's roster once each, as Mumble users,
while a session that reported them is there. Until the first web user is
in voice an Ice-mode room lists no listener; nobody is speaking then.
A session whose channel disappears under it re-enters once through
`enterTemp`, private rooms only.

The access-token group gets Write on the channel so that any bridge
connection, on any pod, can read the ACL back. Those connections are the
bridge's own; a web user cannot send a Mumble message.

What this does not hide (§6): the channel's name and who is in it.

**As built (CL2, 2026-12-06)**, where the code is more exact than the
steps above:

- A connection joining an existing channel of a private room waits for
  murmur's announcement of the restriction (a `ChannelState` with
  `is_enter_restricted`) before it enters (up to 2 s), and private rooms
  create with a strict create. Without it the loser of a create race
  entered the winner's channel before its ACL and read it as not private.
- The read-back is exact: the channel's own entries are the two, in
  order.
- A session re-enters on its channel being **removed**, once. Being moved
  out by an admin keeps today's behaviour. A second removal ends the
  session with 4016; a re-entry that lands in a channel that is not
  private after a Joined that said private ends it with 4002, so the
  browser rejoins and reports the truth.
- While a private room's user is outside its channel or re-entering, the
  browser's audio is dropped rather than sent to the parent channel.
- `/statusz` shows `privateRequested`, `privateSessions` and
  `observer.private` per room.
- Revised 2026-12-06 (OD14): the remove-and-recreate step, its give-up
  ACL without Write and `gawk_bridge_private_channels_removed_total` are
  gone; `mumble.Client.UsersHearing` feeds a private room's roster.

### 5.3 Wire and relay: telling the room (CL3)

`RoomEventVoicePrivacy = 0x52`, out of sequence like the voice roster:

```
kind 0x52 | flags u8
  flags bit 0: the room's voice channel is verified private
  bits 1–7 reserved, a parser rejects them
```

Sent to participants that asked for `RoomCapVoice`, after every
`RoomState` and on every change, in rooms that asked the bridge for
private (so never in a room without cameras). A room's value is true
while at least one voice session is joined and every joined session
reported private. The observer's roster carries the field too, but the
relay does not count it: in Ice mode the observer link has no Mumble
connection and can verify nothing, and nothing on the link says which
mode the bridge runs (found in CL2).

The golden vectors are computed by hand in CL3 from the record framing in
`room.go` and restated in `wire.test.ts` and `golden.rs`; a parser without
the kind skips it.

**As built (CL3, 2026-12-06).** The message is eight bytes, the common
RoomEvent header and one payload byte:

```
byte 0    0x01   wire version
byte 1    0x15   RoomEvent
bytes 2-5 seq    uint32 BE: the room's current seq, not advanced
byte 6    0x52   RoomEventVoicePrivacy
byte 7    flags  bit 0 (0x01) private; bits 1-7 must be 0
```

Golden vectors, at seq 7, the same bytes in `gawk-server/wire/voice_test.go`,
`gawk-app/src/transport/wire.test.ts` and
`gawk-broadcast-desktop/crates/wire/tests/golden.rs`:

| Meaning | Bytes |
|---|---|
| private | `01 15 00000007 52 01` |
| not private | `01 15 00000007 52 00` |

A flags byte with any of bits 1–7 set, a missing flags byte and a trailing
byte are all a malformed record (the encoders refuse the same flags).

Where the code is more exact than the paragraph above:

- **Which rooms ask.** `rooms.KindDynamic`, cameras on (the room's setting
  and `-room-cameras`), and a temporary channel. That covers a call and a
  room minted from a broadcast with `?cameras=1&voice=1`. A static room
  never asks, whatever its mapping. The answer is constant for a room's
  life on a pod, so it is computed from the room and not stored.
- **Which sessions count.** A session counts from its `Joined`. One that
  has registered and not joined yet is in no channel and counts neither
  way, so a second person connecting does not flicker the mark off.
- **Order after a `RoomState`**: the voice roster, then `VoicePrivacy`,
  then the camera roster. The app clears its mark on every `RoomState`
  and takes the event that follows.
- **On a change** the event goes out only when the value differs from the
  last one pushed. Every path that adds or removes a voice session
  recomputes it: register (a newer session replaces the older one's
  answer), `Joined`, `Left`, the session link closing, the participant's
  control session ending, a kill or ban. The observer link going down
  changes nothing: it is not counted.
- **A room ending or moving** sends nothing: the sessions close with the
  room, and the new home starts from "not private" and says so after its
  first `RoomState`.
- **Other pods and PoPs** never read the event. The `/internal/room` proxy
  and a PoP's room link both pipe the home's records as bytes, so a pod or
  PoP built before CL3 carries it untouched (a test covers the proxy).
- **`/statusz`**: the home row of a room that asked has
  `voicePrivateRequested: true`, and `voicePrivate: true` while the mark
  is on.
- **Native apps** (desktop, iOS) never ask for the voice capability and so
  are never sent the event. Their shared parser knows the kind, and their
  room clients skip it.

### 5.4 App: starting and joining (CL4, CL5)

- Landing: heading "Join with a code"; under the divider, "Start a call →"
  (when `startCalls`) beside "Start a stream →".
- `#/call`: the publish-secret gate where the server needs one (the
  broadcaster's own modal), the nickname prompt as in any room, then
  `RoomView` with `target: {kind: 'call'}`. `url()` builds
  `/room/new?call=1`. A 404 renders "This server doesn't offer calls.";
  429 "This server has as many calls open as it allows. Try again in a
  moment."
- Alone in a call, the empty-room card is the invite card: the link,
  Copy link, Share link (where the browser can), and "Anyone with the
  link can join. The call stays open while someone is in it."
- Voice (D6, D7): `useCallVoice` in the room view. Auto-join once per
  room join; `unmute()`; the failure line; `gawk:call-mic`. The first-join
  talk-mode card is not shown in a room with cameras: Voice activity is
  the default and the Microphone popover has the switch.
- Above the bar, until the first successful Unmute on this device: "You're
  listening. The others can't hear you until you unmute."

### 5.5 App: the stage (CL6)

- `stagePeople` and `placeFaces` leave `you` out of the column and off
  your own stream tile; `SelfFace` renders it bottom-right, above the bar
  (above the phone's bar on a phone), with the bubble size, never large.
- Tiles shape: `inset: 0`, 2 px gap, no radius; a name chip in the bottom
  row sits above the bar.
- `data-large` and `--speaker-bubble` are removed; `focusBubbleSizes`
  became `focusBubbleSize`, which returns one size.
- `effectiveMode` in a room with cameras: `focus` with fewer than two
  shown streams, else the stored call choice (`gawk:call-screens`, `all`
  or `one`).

### 5.6 App: the bar, the chrome and the panel (CL7, CL8)

- `CallBar` gains Leave and the Share split; it takes `hidden` from the
  room's `showChrome`.
- The footer in a room with cameras: no layout segment (the two-way one
  instead, when it applies) and no Leave.
- `RoomPanel` takes `call` and renders per D15.

### 5.7 New words

All in `roomCopy.ts` or `voiceCopy.ts`, pinned by their tests: "Join with
a code", "Start a call", "Invite people", "Unmute", "All screens",
"One big", "Share from this browser", "Share from the desktop app",
"Only people in this call can hear you.", "You're listening. The others
can't hear you until you unmute.", "This server doesn't offer calls."

---

## 6. Risks and prohibitions

- **A call's creator address is kept in memory on the home pod only**,
  for the cap. It is never logged with the room code, never put in the CR,
  an event or `/statusz`.
- **The private mark is a claim about Mumble, not about gawk.** Anyone
  with the room code can join the call and its voice, as before. The mark
  says only that nobody on the Mumble server can walk in or listen.
- **What stays visible in Mumble**: the channel `gawk <key>` and the names
  of the people in it (`Alice [web]`), to everyone on the server (CL0).
  An operator who needs that hidden runs a murmur nobody else logs into.
- **A murmur admin can still enter or record**: SuperUser passes every
  ACL. That is the operator.
- **The access token is the key to every private channel.** docs/80
  already treats it as a credential.
- **A stranger who gets in before the lock stays and hears** (OD14). That
  takes someone on the same Mumble server running a client that follows
  new channels within milliseconds. They are in the People list in both
  modes (§5.2).
- **No voice audio is written, logged or recorded** (CLAUDE.md, docs/80
  D24): CL2 adds none.
- **`-room-calls` makes publishing cameras possible without a broadcast.**
  With a publish secret set, D3(b) keeps that behind the secret; without
  one, a relay that allows calls lets anyone who reaches it hold up to
  `-max-calls-per-ip` rooms of eight cameras. That is the same exposure
  as an open relay's `-max-broadcasts`, and the same answer: set the
  secret.

---

## 7. Out of scope

- **Remembering rooms** ("Your rooms") and anything that needs a room to
  outlive an empty call (OD13).
- **Raise hand** (OD13).
- **Reactions** (OD13) **and room chat.** Both need new room commands and events and
  a relay fan-out; chat is still reserved (docs/44 §4.11).
- **The mini window** (Document Picture-in-Picture).
- **A "Listening" mark that others see.** The voice roster has no field
  for listen-only and its flag masks are strict; a listening person shows
  as muted, as today.
- **An after-call screen.** The start page's "Left room · Rejoin" toast
  stays.
- **A QR code on the invite card.**
- **Faces as tiles in the spare room beside several screens.** Today's
  gutter is used (D8).
- **Dragging your own circle.**
- **The desktop broadcasters and the iOS app** starting or joining a call
  as a call. They parse the new event kind as unknown and skip it.
- **Changing docs/93's camera cap or per-viewer adaptation.**

---

## 8. Rejected

- **A call flag on the room** (in the CR, the state or the hello). It
  would be a second definition of something `RoomCapCamera` already says.
- **Locking the temporary-channel parent instead of each channel.** No
  race at all, but it locks every room's channel, and the owner wants
  rooms with voice and no cameras left as they are; the alternative, a
  second parent for calls, is operator setup that nothing can verify.
- **Setting the ACL through Ice.** It works only in Ice mode and needs
  ACL calls the minimal Ice client was designed not to have (docs/89 D7);
  CL0 showed the creating connection can do it in both modes.
- **Moving strangers out of the channel.** A listener cannot be moved, and
  a non-admin connection cannot tell a stranger from another pod's user.
- **A temporary channel inside the locked one**, created after the ACL so
  nothing could race it. Murmur refuses a temporary channel inside a
  temporary channel (CL0).
- **A flag bit for private in the voice roster or the voice state.** Every
  shipped parser rejects an unknown bit; an unknown event kind is skipped.
- **Upgrading a listen-only voice session in place.** It would need a new
  voice control message and a capture path started mid-session, for a
  switch people make once per call.
- **Asking for the microphone in the lobby or at join.** OD4.
- **Probing the relay for "does this server allow calls".** The app has no
  channel for it before a session; a deployment flag is honest and cheap.

---

## 9. Chunks

| Chunk | What | Acceptance criteria |
|---|---|---|
| **CL0** | Spike: Mumble permissions around a temporary channel, on real murmur | Done 2026-12-06 (§10) |
| **CL1** | Relay: `?call=1` on `/room/new`, `MintCall`, `-room-calls`, `-max-calls-per-ip`, flags, envs, sanitized config, limits, `flags.md`, chart | A call mints with no `broadcast` and the first `RoomState` has the creator flag, the creator token, `RoomCapCamera` for a hello that asked, and `RoomCapVoice` when voice is configured; 404 with `-room-calls` off and with `-room-cameras` off; 403 on a wrong or missing create secret and on a wrong or missing publish secret when each is set; 429 at `-max-calls-per-ip` from one address while another address still mints, and the count drops when a room ends; 429 at `-max-rooms`; a refused origin ends the minted room; the empty grace ends a call nobody joined; a camera starts in a call with no attachment; a room minted without `call=1` still needs a broadcast; `TestRoomOptionsCarryAllKnobs` covers both knobs; startup refuses `-room-calls` without `-rooms` or `-room-cameras`; the chart renders both envs and fails without `rooms.cameras.enabled`; cluster: `Reserve` is called and a re-homed call keeps cameras and voice |
| **CL2** | Bridge: `private` on the link messages, the ACL set and read-back, the re-entry, in both modes | On murmur 1.5 and 1.6: a private room's channel refuses a tokenless client's Enter and Listen and admits a second bridged user; the channel's own ACL is the two entries of D12; a stranger inside before the ACL stays, the channel is made once and is private, and the roster names the stranger; the same for a stranger listening, in observer mode (revised 2026-12-06, OD14); a non-private room's channel is created exactly as before (no ACL message is sent); a second pod's session joining an existing private channel reports private, and reports not private for a channel without the ACL; Ice mode and observer mode both pass; unit tests for the ACL encode, the query and the reply decode, and for the listening fields; the source-walk test for audio still passes |
| **CL3** | Wire: `RoomEventVoicePrivacy` in Go, TS and Rust; relay: ask the bridge, aggregate, send | Golden vectors byte-identical in the three copies and a parser without the kind skips it; reserved bits rejected; the `gawk-ios` commit; the relay sets `private` on Observe and Accepted only for a dynamic room with cameras; the event follows every `RoomState` for a participant with the voice capability in such a room, and is not sent in a room without cameras; true only while every joined session reported private; it turns false when a non-private session joins and true again when it leaves; a bridge that never answers leaves it false |
| **CL4** | App: the start page link and heading, `startCalls`, `#/call`, the mint target, the URL swap and creator grant, the invite card, the refusals | The link is absent without `startCalls` and goes to `#/call` keeping the relay suffix; the heading reads "Join with a code"; `url()` for a call target is `/room/new?call=1` with `name`, and `secret` or `create` when given; after the first state the hash is `#/room/<code>` and the room view was not remounted (one session constructed); the creator grant is in session storage; alone in the call the invite card shows the room link and Copy link copies it; 404 and 429 each render their line; the publish-secret modal precedes the mint where the server requires one |
| **CL5** | App: auto-join listening, Unmute, the failure line, the remembered state, the listening line, the privacy notice | In a room with cameras and voice the controller is asked to join listen-only exactly once after the first state, and never in a room without cameras; no capture is constructed before Unmute; Unmute leaves and joins with capture and `selfMuted` false; a capture failure rejoins listen-only and shows the line above the bar; `gawk:call-mic` is `on` after a successful Unmute and `off` after Mute, and `on` with a `granted` permission joins with capture at once while `on` with `prompt` joins listening; the listening line shows until the first successful Unmute and not after; the Microphone popover shows the private line only after a privacy event with the bit set, and the Mumble notice otherwise |
| **CL6** | App: the stage. You as the corner circle, edge-to-edge tiles, no speaker size, the self-arranging mode | You are not in `placement.column` nor on your own stream's tile; `SelfFace` renders with your microphone state and the "You" chip in every layout and on a phone; tiles have no inset (CSS test); no face has `data-large` and the Focus column's slots are one size; with cameras: no stream gives tiles, one gives Focus, two give the stored choice and All by default; a room without cameras keeps its modes and segment |
| **CL7** | App: the call bar (Leave, the Share split, fading) and the footer in a room with cameras | The bar's buttons in order for listening, talking, sharing; Leave leaves as the footer's did (detach first when sharing); the arrow's menu has the two entries and "Share from the desktop app" launches the desktop link without changing the hash; the bar gets the hidden class when the chrome is hidden and not while no screen is on stage; the footer has no Grid · Fit · Focus and no Leave in a room with cameras, and has the two-way segment only with two or more streams |
| **CL8** | App: the People panel in a room with cameras | No Voice section, no kind line, no "Start streaming here", Streaming only with attachments, End room for the creator; the panel in a room without cameras is unchanged (its existing tests pass untouched) |
| **CL9** | Lobby for someone opening a call link: who is there, name, preview, Join call. Needs a way to look at a room without joining it | Not started. Designed when CL1 to CL8 are in use |
| **CL10** | e2e on a real relay: start a call, a second browser joins by the link, both in voice listening, Unmute, a camera, a shared screen; `docs/gotchas.md`, `docs/self-hosting.md`, `docs/44` and `docs/93` notes | `e2e/calls.mjs` passes on one relay with a bridge and murmur; no `getUserMedia` before Unmute (counted in the page); geometry: the others' tiles reach the stage edges and your circle is in the corner; the docs carry the revisions named in D2, D9 and D10 |

Order: CL1 and CL2 are independent. CL3 needs both. CL4 needs CL1. CL5
needs CL3 for the notice only. CL6 to CL8 need nothing from the relay.

---

## 10. CL0: what real murmur does (2026-12-06)

Run on the build host against `mumblevoip/mumble-server:v1.5.939` and
`v1.6.1001` from `gawk-mumble-bridge/testdata/murmur.sh`, with the
bridge's own Mumble client, a parent channel carrying docs/80 §5's ACL
(`#token`: MakeTempChannel, Enter, Traverse, Speak), token-holding
clients standing in for bridged users and tokenless ones for native
users. Both versions gave the same result on every row.

| Question | Result |
|---|---|
| Can a tokenless client enter a fresh temporary channel? | **Yes.** `@all` has Enter by default. |
| Can it listen without entering (Mumble 1.4's channel listener)? | **Yes.** Listen is its own permission, 0x800. |
| Does the creator have Write on the channel it created? | **Yes.** Murmur adds an entry for the creator's certificate hash (`$<hash>`: Write, Traverse) on the channel. The creator can read and replace the ACL. Another token holder cannot, until an entry grants it Write. |
| After deny `@all` and grant `#token` on the channel | A tokenless client's Enter is refused (permission 0x4) and its Listen is refused (0x800). A token holder enters. |
| Someone already inside when the ACL is set | **Stays, and keeps receiving audio.** A connection with Move on the channel can move them out, and they cannot come back. |
| Someone already listening when the ACL is set | **Stays a listener and keeps receiving audio.** A `UserState` from another connection removing their listening is ignored. Every connection sees who listens to what, also one made later. |
| Can the channel be removed by its creator? | **Yes**, and everyone in it lands in the parent. |
| A temporary channel inside the temporary channel | **Refused** (`TemporaryChannel`). |
| What a tokenless client still sees | The channel, its name, and the names of everyone in it. |

Murmur 1.6.870, measured in CL2: it gives every temporary channel the
same ID (2002) even while several are alive, so clients see only the
last, and it keeps its permission cache when a client removes a channel,
so a recreated channel refuses its own creator Write. Two
dynamic voice rooms at once are broken with or without this milestone
(`docs/gotchas.md`). Temporary channel IDs are reused on every version:
1.5.939 hands out the lowest free ID.

Not measured: a
registered native user (the ACL denies `@all`, which includes them), and
whether SuperUser passes the ACL (it does by design; not tested).

---

## 11. Open decisions for the owner

| # | Question | State |
|---|---|---|
| OD-A | Does the reference deployment turn `-room-calls` on with the publish secret unset? | Open. §6's last bullet. |
| OD-B | CL9's lobby: is looking at a room without joining it acceptable (it shows who is in a room to anyone holding the code, which joining already does)? | Open |

---

## 12. As built (CL1, CL3 to CL8, 2026-12-06)

CL2's list is in §5.2. The rest, where the code differs from the text
above:

- **The app cannot tell why a call was refused** (D4, §5.4). The relay
  answers 404, 429 and 403 before the WebTransport upgrade and the browser
  hides the status, so a refused mint shows one card, "Call not started",
  with one line: the server may not offer calls, or has as many open as it
  allows (and that the secret may be wrong, when one was sent). The two
  separate lines exist for a close after the upgrade, which no relay
  sends today.
- **The per-address cap exempts loopback and `-trusted-cidrs`**, as the
  rate limiter does (D3). Behind `externalTrafficPolicy: Cluster` with
  node addresses trusted, `-max-rooms` is the real bound.
- **Auto-join waits for the voice roster to say voice can be joined**
  (D6). A `VoiceJoin` sent with the first state of a fresh call was
  refused: the bridge was not in the channel yet. The decision is still
  taken once per room session.
- **A room that gains cameras after its first state is not auto-joined.**
- **Someone who joins with the microphone at once** (D7) in a call that
  turns out not private is shown the Mumble notice as a toast two seconds
  after the session is in Mumble, since the privacy event only follows
  that.
- **The Share arrow is drawn only where the desktop app is offered**, and
  not on a phone or while sharing (D10). Its menu would otherwise hold one
  entry that repeats the button.
- **Clicking a stream in All screens makes it big** (D8). Before, only
  thumbnails and number keys focused.
- **The person who started a call can share a screen.** The room view
  excluded a room's creator from sharing, a rule for a native app's
  "Open room view"; it now applies only in rooms without cameras.
- **The join card is gone** (`stage/JoinCard.tsx`): nothing reaches it
  once the panel has no Voice section. Its camera sentence moved to the
  Camera popover. The Microphone popover gained Reset to defaults and the
  push-to-talk key, and on a phone ⋮ has "Microphone settings…".
- **Lost with the Voice section, not replaced**: the status lines for
  voice failed, unavailable and removed (the bar shows Join voice),
  "Connecting to Mumble…", and the muted-by-the-server note (the toggle's
  label still says it).
- **The call bar is wider**, so it lifts above the footer below 1140 px,
  and below 1400 px while the All screens / One big switch is shown.
- **On a phone** the people page keeps its padded tiles, Leave is in the
  bar, and Switch camera is in the bar only from 368 px (it stays in the
  Camera popover).
- **Leave is the power icon without the word**, as the footer's was.

Checked in headless Chromium against a real relay, bridge and murmur
1.6.1001 (observer mode): starting a call, the URL swap, the invite card,
a second and a fourth person joining by link, zero `getUserMedia` calls
before Unmute, the private line, a refused microphone, a shared screen,
the fade, the People panel and the share menu, at 1280×800 and 390×844.
Not checked: the path where the call is not private, Ice mode, Firefox,
Safari, a real phone, and sound.

Visibly unfinished: with three other people the 2×2 grid leaves a cell
empty; on a phone your circle can sit over a tile; the header's count
chip still reads "N streaming · N watching" in a call.
