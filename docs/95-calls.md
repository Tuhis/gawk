# R91 — Calls: a room with cameras is a call

**Status**: designed 2026-12-05 and 2026-12-06 with the owner on a design
canvas; the owner's decisions are in §2. CL0, the Mumble permission spike,
ran on 2026-12-06 against real murmur 1.5.939 and 1.6.1001 (§10). The
chunks are in §9. **CL1 to CL8 are built (2026-12-06)**; what the build
changed is in §12. **CL11 (the Listening mark others see, OD15) is built
too (2026-12-06)**, §5.8, **and so is CL12 (the invite card's QR code)**,
§12. **CL9 (looking at a room without joining it, the lobby and the
after-call screen, OD16) is built (2026-12-06)**, §5.9 and §5.10. CL10 (the
e2e script and the revision notes in docs/44 and docs/93) is not done. **CL16 (2026-12-07, OD20, D18)**: the stream
room's create sheet no longer offers cameras; a dynamic room gets them by
being started as a call.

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
(`gawk-server/wire/room.go` and its two mirrors) for two new events, the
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
| OD1 | Where does a call start? | **A "Start a call →" link on the start page**, as quiet as "Start a stream →". The code boxes stay the main thing and the heading becomes "Join with a code". This reverses docs/44 §4.9 for calls (D2). *Revised 2026-12-29 by [the first-time UX review](reviews/first-time-ux-review.md) (F1): both are now buttons, stream first, under a line saying what gawk is; Join takes the primary look once a code is complete.* |
| OD2 | Is a call its own kind of room? | **No.** "Call mode" is a room with cameras. One room model, as docs/93 D13 says. |
| OD3 | What is on stage when nobody shares? | **The other people's faces, edge to edge.** No padding, a 2 px gap, as stream tiles have. |
| OD4 | Is voice a separate step? | **No.** Joining a call joins voice, listening. The browser asks for the microphone at the first Unmute and for the camera at the first Camera click, never before. Someone who was unmuted last time and whose browser already allows the microphone starts unmuted. |
| OD5 | How do you see yourself? | **Always a circle in the bottom-right corner**, never in the grid or the face column. It carries your microphone mark and never fades. |
| OD6 | Does the speaker's face grow? | **No.** Nothing moves or resizes when someone speaks: a green outline and a green name, as in voice rooms. This revises docs/93 D27 for the speaker (D9). |
| OD7 | Do controls fade? | **Yes**, after the room's 3 s idle timeout while a screen is on stage, the call bar included. Faces and your own circle with its microphone mark do not. |
| OD8 | Layout modes | **Grid, Fit and Focus are not offered in a room with cameras.** The stage arranges itself; with two or more screens a two-way switch, All screens / One big, appears. |
| OD9 | The People panel in a room with cameras | **One panel, with the parts the call bar covers switched off**: no Voice section, no Leave voice, no "Start streaming here", no kind line under a name. Rooms without cameras keep today's panel. |
| OD10 | Share screen | **A split button**: the button shares from the browser; its arrow offers "Share from the desktop app". |
| OD11 | Leave | **In the call bar.** *Confirmed 2026-12-30, with a red hang-up phone in place of the power glyph every other exit has.* |
| OD12 | Is a call's voice private? | **The bridge makes it so and checks it, for calls only.** Rooms with voice and no cameras keep the shared channel and its notice. The app says "Only people in this call can hear you" only after the check. |
| OD13 | Left out for now | **Remembering rooms ("Your rooms"), and raise hand.** Reactions too (2026-12-06, after CL8). |
| OD14 | Someone on the Mumble server got into a call's channel before the lock | **They stay, and the people list shows them** (2026-12-06, after CL2 was built with a remove-and-recreate step). The bridge does not remove the channel. A proper way for Mumble users to join a call comes later. |
| OD15 | What do the others see of someone who joined listening? | **That they are listening** (2026-12-06, after CL8): they hear you and have not turned a microphone on. A "Listening" mark on their face and "listening" under their name in the People panel, in place of the muted mark. Before this they looked muted, and people asked "can you hear me?". |
| OD16 | The lobby and the after-call screen ("5 people are still there") both need to see who is in a room without joining it. The relay had no such peek; joining was the only way to get the roster. | **"Let's add support for such"** (2026-12-06). A peek: a session that is shown who is in a room and is not in it (D17, §5.9). This closes OD-B. |
| OD17 | Several screens, all shown, on a desktop: where do the faces go? | **Fit over the whole stage, and the faces as circles** (2026-12-06, after CL13's first pass was seen): "we should use the 'fill' logic when more than one screen is being shared (and none is focused). That'd work best with circles." The row of tiles under the screens, built that morning from board S1, squeezed the screens and left black bands beside them (four 16:9 screens at 1280×800 were 494 px wide with 145 px free on either side). A phone keeps CL13's one screen with tabs and tiles below. |
| OD18 | Where is your own preview while you share a screen? | **On your own screen, and never twice** (2026-12-06): "When the user themself is sharing, the preview should go to their screen and they shouldn't ever see themselves twice." This revises OD5 and canvas rule 9 for the sharer (D9). |
| OD19 | Where on a screen does its sharer's face go? | **Always the top right corner of their video** (2026-12-06): "To avoid overlaps, prob. it is clearest if users' cameras go always to their video's top-right corner?" The left edge is where the floating circles stand, the top left has the screen's label chips and the bottom has the call bar. "Always" includes a screen shown big: its sharer's face rides it instead of standing in the left column. This revises docs/93 D15 and D29's starting place (the bottom left of a tile) and CL14's rule for your own big screen. |
| OD20 | Does the stream room's create sheet still offer cameras? (2026-12-07) | **No.** "Now that we've dedicated call support, I think we should drop the cameras checkbox from the normal stream room creation." A room with cameras is a call (D1), so the checkbox made a call from the broadcaster page under a label that said none of that. The owner accepted that a relay with `-room-cameras` and without `-room-calls` then has cameras in static rooms only, and that the mechanism stays (D18). |

What changed after the boards were drawn, and is therefore not as the
canvas shows it:

- The lobby does not claim the call is private (D12): the app cannot know
  before it joined. The line is in the Microphone popover.
- Deafen stays on the call bar (D10), where it is today, rather than
  moving under ⋮.
- Chat and the mini window are not in this pass (§7, §9).
- Several screens on a desktop are not as board S1 draws them, on purpose
  (OD17): the screens have the whole stage and the faces are circles
  beside them, not a row of tiles under them.
- The lobby has no microphone and camera toggles on its preview, and no
  "By joining you accept the Terms of use" line (§12, CL9). *Revised by
  R98 (2026-12-09, [docs/101](101-lobby-devices.md)): the toggles, with
  device pickers and a camera preview, are built.*
- With one screen shown (boards 6 and 7), the sharer is not in the left
  column with everyone else: their face is in the top right of their
  screen (OD19). On every screen the face is top right, where board S1
  draws it bottom right.
- While you share, your own preview is on your own screen where that
  screen is a tile (OD18, D9). Board 9 ("When you are the one sharing")
  draws something the app does not have: the stage keeps the faces, your
  screen is a small "Your screen · preview" thumbnail, and you are the
  corner circle. In the app your own screen is on your stage like anyone
  else's.
- Your own circle does not read "You · Listening": it keeps the muted
  microphone mark it had, and the line above the bar says you are
  listening (§5.8).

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
| D7 | **Unmute from listening restarts the voice session with a microphone.** The call bar shows a green "Unmute" while listening; it opens the microphone first, with the listening session still playing, then leaves voice and joins again with capture, unmuted. If capture fails (refused, no device) the listening session is left as it was and the app shows one line above the bar. *Revised 2026-12-06 (review of #932): the first version left voice before opening the microphone, so the call was silent for as long as the browser's permission prompt stayed up, and a refusal cost a rejoin.* A microphone that fails later, mid-call (unplugged, track ended), still ends voice as in every voice room; falling back to listening there is not built. The last state is remembered on the device (`gawk:call-mic`); on the next join, `on` plus a browser permission already `granted` joins with the microphone at once. | Listen-only is fixed at the voice hello on the bridge, and no capture or encoder exists in that session, so there is nothing to upgrade in place. The restart costs a fraction of a second once per call. |
| D8 | **The stage arranges itself in a room with cameras.** No stream: the others' faces as edge-to-edge tiles. One stream shown: Focus, faces as circles. Two or more: the person's choice between All screens (today's Fit over the whole stage, the people who are not sharing as circles where the screens leave room) and One big (Focus), All by default; clicking a stream makes it big. On a phone held upright, two or more screens are one page: one screen at a time under the header, tabs to switch, the faces below. *Revised twice on 2026-12-06. CL6 put the faces in Fit's side gutter and a phone kept its two pages. CL13 first made the faces a row of tiles under the screens, as board S1 draws; the owner withdrew that the same day (OD17): the row squeezed the screens and left black bands beside them.* The Grid · Fit · Focus segment is not rendered; the two-way segment is, only with two or more streams. | OD3, OD8, OD17. This is docs/93's layout model with the choice of mode taken away where there is nothing to choose. |
| D9 | **You are on the stage once. You are never in the tiles or the column; you are one circle in the bottom-right corner**, above the call bar, with your name chip reading "You" and your microphone state, **except while a screen you share is on your stage as one of several or as the big one: then that one circle rides your screen**, where a sharer's face rides theirs (its top right, OD19), and the corner has none (§5.5). *Revised 2026-12-06 (OD18): it read "never … on your own stream tile; … always the corner". Revised again the same day (OD19): your own big screen carries it too.* **No face is drawn larger for speaking** in any layout; the speaker's outline and name turn green. *Revises docs/93 D27*: the speaker sizes (15 % of the stage, 136–184 px) are gone and every Focus circle uses the bubble size. | OD5, OD6, OD18. One place to check how you look and whether you are muted. A column that reflows every time the speaker changes moves faces over whatever is being read. |
| D10 | **The call bar**: Unmute or the microphone toggle with its settings arrow, Camera with its arrow, Share screen with its arrow, Deafen, then Leave. It fades with the rest of the chrome (OD7). *Revises docs/93 D17*, which had no Leave and never faded. The footer's own Leave is not rendered in a room with cameras. | OD10, OD11. With your microphone mark on your own circle, the bar is no longer the only sign that the microphone is live. |
| D11 | **"Share from the desktop app" opens the desktop link and stays in the call.** It does not hop to `#/broadcast`. | The hop unmounts the room view and ends voice and the camera (docs/93 D18's reason). The desktop app joins the room with the link's own room and name.  *Revised by R97 (docs/100 D18–D24): the desktop app no longer joins as a participant of its own; it shares as the person who clicked, through a one-time ticket in the link.* |
| D12 | **A call's temporary Mumble channel is locked by whoever creates it, before any audio goes there.** Right after creating the channel the bridge's connection sets the channel's own ACL (deny `@all` Enter, Traverse, Speak, Whisper, TextMessage and Listen; grant the access-token group those plus Write and Move) and reads it back. A connection that joins an existing channel reads the ACL back and reports what it found. Whoever entered, or started listening, before the ACL stays; the room's voice roster names them, the listener included (OD14). *Revised 2026-12-06: the first version removed and recreated such a channel, at most twice.* | OD12, OD14, CL0 (§10). The creator of a temporary channel has Write on it, so this needs neither Ice nor the operator. A stranger who entered or started listening before the ACL keeps hearing; the owner chose to show them over removing the channel. |
| D13 | **Private is asked for by the relay and answered by the bridge.** The relay sets `private: true` on the `voice` link's Observe and Accepted messages for a dynamic room with cameras; the bridge answers in each session's Joined. The relay holds the room private while at least one session is joined and every joined session said so, and tells participants with a new out-of-sequence room event, `RoomEventVoicePrivacy` (0x52). | The relay's home pod is the authority over a room's voice (docs/80 D2). A new event kind is skipped by parsers that do not know it, where a new flag bit in an existing record would be rejected by every shipped parser. |
| D14 | **The app's notice follows the event**: "Only people in this call can hear you." while the room is private, today's Mumble notice otherwise, in the Microphone popover. | OD12: never claim it before the check, and say the truth when the check fails. |
| D15 | **The People panel in a room with cameras** renders its header, a Streaming section only while something is attached, People without the kind line, and the creator's End room. No Voice section and no "Start streaming here". | OD9. |
| D16 | **Listening is told by the bridge, kept by the relay per voice session, and sent as a new out-of-sequence room event**, `RoomEventVoiceListening` (0x53): the IDs of the participants whose joined voice session is listen-only. The bridge sets `listenOnly` on the session link's Joined from the browser's hello flag. It is not a voice roster flag. | OD15. Listen-only is fixed at the voice hello (D7), so one bit per session is all there is to say. Every shipped parser rejects an unknown voice roster flag bit and skips an unknown event kind (§5.8), so a new kind is the only way that cannot break a deployed client. |
| D17 | **Looking at a room is its own session on its own route, `CONNECT /room/{code}/peek`, and what it is sent is its own record, `RoomPeek` (0x20).** A peeker is not a participant: it is in no roster or count, publishes nothing, can send nothing, is sent no room state, event, ticket or chat, and does not keep a room open (§5.9). | OD16. A parameter on the join route (`?peek=1`) is ignored by every relay already deployed, which would join the person; a path no older relay has is a 404 there, and the app then joins as before. A record with only a count, names and two capability bits has no field a broadcast ID, the room key or a ticket could ride in. |
| D18 | **The broadcaster page's Room sheet (part of Settings since 2026-12-29) offers voice only; a dynamic room gets cameras by being started as a call (2026-12-07).** The sheet's "With cameras, if the server has them" checkbox is removed and its mint never sends `cameras=1`. Nothing else changes: the relay still honours `cameras=1` on `/room/new` from any client, `RoomCapCamera`, static rooms' cameras (`spec.cameras`, `-rooms-file`, the `gawk-admin` form and API) and `?call=1` are untouched, and a live broadcaster still joins a call from the sheet by its code, attaching their stream. On a relay with `-room-cameras` and without `-room-calls`, dynamic rooms have no cameras from the app; static rooms keep them. *Revises docs/93 D25's dynamic-room half.* | OD20. One way into a call, under words that say what it is. Keeping the relay's parameter costs nothing, and removing it would break older apps and third-party clients that send it (R37). |

---

## 4. Where it plugs into the existing code (grounded)

- **Mint**: `handleRoomNew` (`gawk-server/internal/transport/room.go`)
  and `Registry.Mint` (`internal/roomsrv/registry.go`). `Mint` requires a
  known broadcast and its resume token and attaches it. A call needs a
  sibling path that reserves the code the same way (`Store.Reserve` in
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
- **Native apps**: the desktop broadcasters never ask for the voice
  capability and so are never sent the event. The iOS room player asks
  for it since R94 and shows it (docs/98 D27). Their shared parser knows
  the kind.

### 5.4 App: starting and joining (CL4, CL5)

- Landing: heading "Join with a code"; under the divider, a "Start a
  stream" button and, when `startCalls`, a "Start a call" button
  (quiet links until 2026-12-29, [the first-time UX review](reviews/first-time-ux-review.md)).
- `#/call`: the publish-secret gate where the server needs one (the
  broadcaster's own modal), the nickname prompt as in any room, then
  `RoomView` with `target: {kind: 'call'}`. `url()` builds
  `/room/new?call=1`. A 404 renders "This server doesn't offer calls.";
  429 "This server has as many calls open as it allows. Try again in a
  moment."
- Alone in a call, the empty-room card is the invite card: the link,
  Copy link, Share link (where the browser can), and "Anyone with the
  link can join. The call stays open while someone is in it."
  Wider than a phone it also draws the same link as a QR code, "Or scan
  with a phone" (CL12): a first-party encoder, `gawk-app/src/lib/qr.ts`,
  since the app takes no dependency for one picture. The card is
  `ui/InviteCard`, which a live stream nobody has watched yet shows too.
- With others in the call and nobody sharing, a viewer without the invite
  card reads "Nobody is sharing yet", which points at the call bar and
  offers no streaming actions; the count chip reads "N in the call".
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

**Several screens (CL13, as revised 2026-12-06 by OD17).** The first pass
reused Fit's 170 px side gutter for the faces. CL13 then built board S1: a
band under the screens with the faces as a row of tiles. The owner
withdrew it the same day: the band took a third of the stage from the
screens and left black bands beside them. What is built now:

- Fit lays the screens out over the whole stage. Nothing is reserved
  under or beside them.
- The people who are not sharing are circles, the same ones as beside one
  big screen: the same size (it grows a little with the stage), the same
  drag, the same remembered spots, "+N" and speaker promotion, and
  "Back to the column".
- Where the circles nobody dragged stand is `stage/screenFaces.ts`, a pure
  function of the stage, the screens' boxes, your own circle and the two
  chrome bands. Fit centres its block, so the stage's spare room is two
  equal bands. In order:
  1. **Beside the screens**: a band at least the circle plus 24 px wide
     holds a column, centred in the band and between the header and the
     bar (two 16:9 screens at 1280×800 are stacked, 709 px wide, with
     285 px on either side). The band is the left one, or the right one
     where the faces are kept on the right; there the column ends above
     your own circle.
  2. **Above the screens**, under the header: a row from the left (two
     16:9 screens at 1920×1080 are side by side with 270 px above and
     under).
  3. **Under the screens**, above the bar and the footer: a row from the
     left, short of your own circle.
  4. **Over the video**, where the screens leave no band: the Focus
     column's own edge. The stretches of that edge no screen reaches (a
     corner beside a screen that is shorter than its neighbours) are
     taken first. Over video the circles keep off each sharer's own face
     and, while everyone still has a place, off the screens' label chips;
     the labels fade with the controls, so they are given up before
     anyone goes behind "+N".
- No circle is placed on your own circle, under the bar or in the header.
- None of this reads who is speaking or whether the controls show.
- With nobody beside the screens (everyone on the stage is sharing) there
  is only Fit: the screens, each with its sharer's face on it, and your
  circle.
- "Move faces to the side" is the menu entry again (CL13's first pass
  renamed it): it takes the sharers' faces off their screens and puts
  them with the other circles, with a screen icon.

A phone held upright with two or more screens shown (board S3): the
focused screen is a box under the header at its own shape, at most 40 % of
the window's height; under it one tab per screen and the line "Swipe the
screen to switch. Turn the phone to fill it."; under that everyone else as
tiles, two to a row, down to the call bar, sharers included, with "+N"
when they do not fit. A sideways swipe on the screen goes to the next or
the previous one. Only the screen that shows has a tile and a media
session. One screen on a phone, and a phone on its side, keep the two
pages of docs/93 CM6.

**A sharer's face on their own screen (CL15, OD19, 2026-12-06).** It
starts in the top right corner of the screen's picture, 10 px in, on a
screen that is one of several and on a screen shown big; it was the bottom
left of a tile, and a big screen's sharer stood in the left column with a
screen icon. Yours and the others' alike. The size (72 to 144 px, a fifth
of the screen's shorter side), the drag anywhere on that screen, the
speaking outline and "Back to the corner" are as they were. A thumbnail
keeps its small face in its own top right corner. The px rule is
`sharerFaceBox` in `stage/screenFaces.ts`; the stylesheet has the same
rule (`.tileFace`, `.tileSpot`).

- **The picture, not the cell.** A Fit tile is its picture. A big screen
  is the whole stage with the picture letterboxed in it, and the face's
  area is the picture's rectangle (from the frame's own shape).
- **The header.** A face on a picture that starts in the header's band
  (4.5rem) stands 10 px below the band, always: the header fades, the face
  does not, and the offset does not follow the fade. The People button in
  the stage's top right corner is inside that band.
- **The thumbnails** hold the stage's top right corner beside a big
  screen: its face stands 12 px to their left. With the faces kept on the
  right the thumbnails are on the left and the big screen's label is on
  the right: the face stands 2.5rem lower, under the label.
- **A narrow screen.** Where the screen's face area is under 350 px wide
  the label chips (top left) and the face would touch: the face stands
  40 px lower, under the label. The label is not truncated.
- **A face someone dragged** stays where they left it: only faces nobody
  moved are stored nowhere, so only they follow the new starting place.
- **The floating circles** (CL13) keep off the sharers' faces where those
  now are. On the left edge that leaves only the label chips to keep off,
  so the give-up of labels happens in fewer stages (a 900×700 stage with
  four screens holds its circles without it); it is kept for the stages
  that still need it. No dragged circle is placed on a big screen's face.
- **Docked** ("Move faces to the side", all screens only): the sharers'
  faces stand with the other circles, yours in the corner.
- **A phone.** One screen filling the window carries its sharer's face in
  the picture's top right (60 px); the tabs page carries only your own
  preview there, on your tab, since the other sharers are tiles below.

**Your own preview while you share (CL14, OD18; the place and the big
screen revised by OD19).** One rule: your preview
rides your own screen wherever that screen is a tile of its own on your
stage or the big one, and is the corner circle everywhere else. `useCallStage` says which
(`selfStream`), the room view draws one or the other, never both.

| Your stage | Your preview |
|---|---|
| Not sharing, any layout | The corner circle |
| All screens, your screen one of them | On your screen: the place (top right), size (72 to 144 px with the tile) and drag of any sharer's face, remembered the same way |
| All screens, faces docked ("Move faces to the side") | The corner circle. Not in the column: you are never there |
| One big, your screen big; or you are the only sharer | On your screen, top right of its picture, beside the thumbnails when there are any (OD19; CL14 had the corner circle here) |
| One big, someone else's big, yours a thumbnail | The corner circle |
| Your screen not shown (What to show) | The corner circle |
| Phone held upright, several screens, your tab | On your screen, top right, 60 px, not dragged |
| Phone with one screen of yours, on its page (also a phone on its side) | On your screen, top right, 60 px. On the people page: the corner circle |
| Phone, another's tab | The corner circle |

- On your screen it is drawn as the corner circle is: your camera or your
  initial, the "You" chip, your microphone's state, the green outline
  while you talk. It has no menu and never fades with the controls.
- The others' circles keep off it as off any sharer's face
  (`screenFaces.ts`), and the corner it left is theirs to use: no dragged
  face is kept out of it and the row under the screens runs to the edge.
- It moves when you start or stop sharing, change layout, dock the faces
  or change the phone's tab: your own actions. Nothing moves it when
  someone speaks or the controls fade.
- What the others see of you is unchanged.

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
can't hear you until you unmute.", "This server doesn't offer calls.",
"Listening", "listening". CL9's words (the lobby and the after-call
screen) are in `lobby/lobbyCopy.ts`, pinned the same way.

### 5.8 The listening mark (CL11)

Built 2026-12-06, OD15 and D16.

**What a deployed client does with each option**, read from the parsers:

| Client | An unknown voice roster flag bit | An unknown event kind |
|---|---|---|
| Web app (`gawk-app/src/transport/wire.ts`, `room-session.ts`) | `voiceRosterEntry` throws a plain `WireError` ("reserved voice user flag bits set"); `room-session.ts` treats it as a malformed record, drops the connection and reconnects, to the same roster again | `parseRoomEvent` throws `RoomUnknownKindError`; `room-session.ts` catches it and returns |
| Desktop engine and iOS core (`gawk-broadcast-desktop/crates/wire/src/room.rs`, `crates/engine/src/room.rs`) | `voice_roster_entry` fails the record with `BadRoomEvent`; the engine drops it (the roster never updates) | `UnknownRoomKind { seq, kind }`; the engine keeps the seq and skips it |
| Go (`gawk-server/wire/room.go`) | `ErrBadRoomEvent` | `ErrUnknownRoomKind`, header filled in |

So a sixth `RoomVoiceUser*` bit would put every web bundle still cached
in a browser into a reconnect loop as soon as one person joined listening.
A new kind is skipped by all of them. The native apps never ask for
`RoomCapVoice` and are sent neither.

**The link.** `voice.Message` gains `listenOnly` (JSON, omitted when
false), set by the bridge on Joined when the browser's `VoiceHello` carried
`VoiceHelloFlagListenOnly`. A relay that does not know the field ignores
it; a bridge that does not know it never sets it, and nobody is marked.

**The event.** `RoomEventVoiceListening = 0x53`, out of sequence like the
other voice events:

```
byte 0    0x01   wire version
byte 1    0x15   RoomEvent
bytes 2-5 seq    uint32 BE: the room's current seq, not advanced
byte 6    0x53   RoomEventVoiceListening
bytes 7-8 count  uint16 BE, 0..200 (MaxVoiceRosterEntries)
then      count × uint16 BE participant ID, none 0, strictly ascending
```

Golden vectors, at seq 7, the same bytes in `gawk-server/wire/voice_test.go`,
`gawk-app/src/transport/wire.test.ts` and
`gawk-broadcast-desktop/crates/wire/tests/golden.rs`:

| Meaning | Bytes |
|---|---|
| participants 3 and 9 are listening | `01 15 00000007 53 0002 0003 0009` |
| nobody is | `01 15 00000007 53 0000` |

A zero ID, a repeated or descending ID, a count over 200, a short record
and a trailing byte are all a malformed record, and the encoders refuse
the same.

**The relay** (`internal/roomsrv/voice.go`, the last section):

- **Who is in the set.** A participant whose voice session has sent Joined
  with `listenOnly`. A session that registered and has not joined is not
  in it, and neither is one that ended.
- **Unmute.** Unmuting from listening is a new voice session (D7). Its
  Register replaces the older session, so the participant leaves the set
  then, before the new session has joined.
- **Who is told.** Participants that asked for `RoomCapVoice`, in every
  voice-live room, with or without cameras, static or dynamic.
- **When.** On every change of the set, the change to empty included. After
  a `RoomState` only while the set is not empty, behind the voice roster
  and `VoicePrivacy` and before the camera roster. A `RoomState` clears
  what the app holds, so an empty set needs no record, and a room where
  nobody ever listens never sends the kind.
- **A remapped channel** (a static room's mapping changed) ends every
  voice session and takes the marks back with one empty set.
- **Other pods and PoPs** pipe the home's records as bytes, as for
  `VoicePrivacy` (a test covers a proxied participant).
- **`/statusz`** has nothing new.

**The app.** `roomStore.voiceListening` holds the IDs; `mergeVoiceRoster`
sets `listening` on a gawk participant's row, never on a native Mumble
user's. A tile draws a "Listening" tag with the headphones icon in its top
right corner (below the header on the stage's top row) and no muted icon.
A circle in the column has no room for the word and carries the headphones
icon on its name chip, labelled "Listening". The People panel's row says
"listening" under the name (after the kind line in a room without
cameras) and drops the muted icon; deafened and muted-by-the-server are
still shown. Your own circle is unchanged.

**Mixed versions.** The mark needs the relay and the bridge both at CL11.
With either older, a listening person looks muted, as before.

### 5.9 Relay: looking at a room without joining it (CL9)

Built 2026-12-06, OD16 and D17.

**The session.** `CONNECT /room/{code}/peek`, a WebTransport session like
every other route (a browser cannot reach the relay any other way). The
relay opens **one unidirectional stream** and writes length-prefixed
`RoomPeek` records on it (the room control stream's framing): one at once,
and another whenever what it says changed. The peeker sends nothing. No
session notice is sent on a peek, so its one incoming stream is the peek
stream.

**The record**, `TypeRoomPeek = 0x20`, a whole snapshot each time:

```
byte 0    0x01   wire version
byte 1    0x20   RoomPeek
byte 2    flags  bit 0 (0x01) the room ended; bits 1-7 must be 0
byte 3    caps   RoomCapVoice (0x02) and RoomCapCamera (0x04) only; any
                 other bit is a malformed record
bytes 4-5 count  uint16 BE: participants in the room, all of them
byte 6    names  uint8, 0..24 (MaxRoomPeekNames) and never above count
then      names × (uint8 length + nickname, UTF-8, 0..32 bytes), in
                 participant ID order
```

With the ended flag the record is the session's last and says nothing
else (caps, count and names are 0). It exists because Chrome never reads
the 4007 behind it (`docs/gotchas.md`), as `RoomEnding` does for a
participant. The largest record is 799 bytes.

Golden vectors, the same bytes in `gawk-server/wire/roompeek_test.go`,
`gawk-app/src/transport/wire.test.ts` and
`gawk-broadcast-desktop/crates/wire/tests/golden.rs`:

| Meaning | Bytes |
|---|---|
| a call with voice and cameras; Aino, Kimmo and Jussi are in it | `01 20 00 06 0003 03 04 41696e6f 05 4b696d6d6f 05 4a75737369` |
| a room with neither, nobody in it | `01 20 00 00 0000 00` |
| 258 people, cameras only, one name sent ("Ä") | `01 20 00 04 0102 01 02 c384` |
| the room ended | `01 20 01 00 0000 00` |

**What a peeker gets**: that the room exists; whether it has cameras (so
it is a call) and voice; how many participants; up to 24 of their
nicknames. That is what joining to watch shows, to the same people:
whoever holds the room's code.

**What a peeker does not get, and is not** (`internal/roomsrv/peek.go`).
It is kept in `room.peekers`, never in `room.participants`, and everything
a room does for the people in it reads `participants`:

| | |
|---|---|
| In a roster, a participant event, a count | No. Nobody in the room is told it came or went; `/statusz`, the admin API, the metrics and the participant limit do not count it. `/statusz` has `peeks`, a number, on the room's home row. |
| On the event bus | Nothing is published. |
| A `RoomState`, a `RoomEvent` | Never. So no broadcast ID, room key, participant ID, creator token, voice or camera roster, voice or camera ticket, and no chat when R92 adds it: there is no code path from those to a peeker's stream. A test walks a busy room and checks every byte the peeker got. |
| A command | It has no stream to send one on. A stream of either kind opened by the peeker is a protocol error: the session closes with 400, nothing on it is read. |
| Keeping the room open | No. A dynamic room's empty grace is armed and fires with peekers looking; "the call stays open while someone is in it" means participants. A peek of a room in its grace does not disarm it. |
| When the room ends | The ended record, then 4007 a settle later. When the room only moves to another pod: 4002 and no record, and the app looks again. |

**Gates**, each before the upgrade, in the join route's order: the drain
(503), the connection rate limiter (429), an address ban (451), no
registry or `-rooms` off (404), then `-room-max-peeks-per-ip` (429), an
unknown code (404), `-room-max-peeks` (429), and the Origin allow-list
(403). **An unknown code is answered as the join route answers it, behind
the same limiter bucket**, so a peek is no cheaper a way to guess codes
than a join. A peek takes no credential, as joining to watch takes none;
an attach secret or creator token in its query is not looked at.

**Bounds.** One record per 250 ms a room, however many people came and
went in it, and none while nothing changed. A slow peeker skips
snapshots; nothing queues for it. A peek is closed after ten minutes
(close code 408), so a tab left on the lobby does not hold a slot; the
app looks again while the page is in front.

| Flag | Env | Default | Chart value |
|---|---|---|---|
| `-room-max-peeks` | `GAWK_ROOM_MAX_PEEKS` | `50` | `rooms.peeks.maxPerRoom` |
| `-room-max-peeks-per-ip` | `GAWK_ROOM_MAX_PEEKS_PER_IP` | `8` | `rooms.peeks.maxPerIP` |

The room cap is counted on the room's home pod. The address cap is per
pod, counted where the peeker's address is seen, and exempts loopback and
`-trusted-cidrs`, as `-max-calls-per-ip` does; 0 turns it off. Both are in
`roomOptions` (`TestRoomOptionsCarryAllKnobs`), the sanitized config and
`gawk_limit` (with `-rooms`). There is no switch: a relay that serves
rooms serves peeks.

**Cluster mode.** A peek that reaches a pod that is not the room's home
is piped to it: `CONNECT /internal/room/{code}/peek?gen=` with the cluster
PSK, the home's records copied to the peeker as bytes, the home's close
code passed on. **A peek adopts nothing.** A room no pod holds (its lease
released or stale, or a static room nobody has joined) answers 404, where
a join would adopt it: adopting arms a fresh empty grace, which would be a
peek keeping a room open. The app then joins as before, and that join
adopts. A home pod built before peeks answers the internal route 404, and
the proxying pod passes it on.

**PoP relays (R74).** A linked PoP sends the join of a room it does not
hold to the home fleet over its link. The link carries no peek, so such a
room answers 404 to a peek on the PoP. A room the PoP holds itself, a call
started there, is peeked there.

**Native apps**: the desktop broadcasters never peek. The iOS app peeks
for its lobby and after-call screen since R94 (docs/98 D25), through the
shared engine; the Rust wire crate has the type, its parser and the
vectors.

### 5.10 App: the lobby and the after-call screen (CL9)

**The gate** (`features/room/lobby/CallGate.tsx`). `#/room/<code>` looks
before it joins: a peek, and no room session until it answers.

| The peek says | The page shows |
|---|---|
| a room with cameras | the lobby |
| a room without cameras | the room view, as before: the name prompt, then the join |
| nothing: the handshake failed, or no record came in 5 s | the same. A relay built before peeks answers 404, and so does an unknown code, a refused origin or a limit; the browser hides which. The room view then says what it always said |
| the room ended while the lobby was up | "This call has ended", with the way back |

The decision is taken once, on the peek's own event. A peek lost after
the lobby is up only takes the "who is here" line away. Two cases skip
the look: the person who starts a call (`#/call` mounts the room view
directly; an empty call is its own waiting room), and a tab that holds a
grant for the room (that person reloading, a native app's "Open room
view").

**The lobby** (`CallLobby.tsx`): the room's code, "Ready to join?", up to
three faces and a line naming who is there ("Aino, Kimmo and 3 others are
here"), the name field prefilled with the remembered name (a `?nick=`
link's name when there is none), and one button, Join call. An empty name
joins as a guest. Join goes through the room view's own join with the
name already answered, and lands in the call listening, as CL5 has it.
The lobby calls neither `getUserMedia` nor `enumerateDevices`.

**After leaving** (`CallEnded.tsx`): Leave in a call shows "You left the
call", the faces and count of who is still there from a peek ("5 people
are still there", "Nobody is in the call now."), Rejoin, and Back to the
start page. Rejoin joins directly, with no lobby. When the peek says the
call ended the screen says so and Rejoin is gone; with no peek to be had
it stands without the line. The person who started the call gets the
same screen, and Rejoin makes them the creator again from the grant the
tab kept. A room without cameras leaves as before, to the start page and
its "Left room · Rejoin" toast.

The words are in `lobby/lobbyCopy.ts`, pinned by its test.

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
- **A peek shows who is in a room to anyone holding its code** (OD16).
  Joining already did; a peek does it without the others seeing anyone
  arrive. A room code is the only secret a room has, and the peek route
  is behind the same rate limiter and the same 404 as the join route.
- **A peek must never carry more than `RoomPeek` has fields for.** No
  broadcast ID (joinable), no chat (docs/96), no ticket. Add a field
  there only for something every holder of the code may see before
  joining.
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
  a relay fan-out; chat is still reserved (docs/44 §4.11). Chat is
  designed as R92 ([docs/96](96-room-chat.md)), not started.
- **The mini window** (Document Picture-in-Picture).
- **Microphone and camera toggles in the lobby**, and a camera preview
  there (§12, CL9). *Built by R98 ([docs/101](101-lobby-devices.md)).*
- **Faces as tiles beside several screens.** They are circles (OD17).
- **Dragging your own circle.**
- **The desktop broadcasters** starting or joining a call as a call.
  Their parser knows the two new event kinds and their room clients skip
  both. The iOS app does both since R94 (docs/98 §3.6).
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
- **A flag bit for listening in the voice roster.** The same: §5.8 has
  what each shipped parser does with it.
- **Sending the listening set after every `RoomState`, empty or not**, as
  `VoicePrivacy` is. A room where nobody listens would then send a kind
  that older bundles have to skip on every snapshot, for nothing: a
  `RoomState` already clears the app's set.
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
| **CL9** | Looking at a room without joining it (OD16, D17): `RoomPeek` in Go, TS and Rust; `CONNECT /room/{code}/peek` and its cluster proxy; `-room-max-peeks`, `-room-max-peeks-per-ip`; the app's gate, lobby and after-call screen | Done 2026-12-06 (§5.9, §5.10). Golden vectors byte-identical in the three copies, and reserved bits, more names than people or than 24, an ended record that says more, and a trailing byte are refused; a peeker is told the caps, the count and the names, and again after a join, a rename and a leave, coalesced; nobody in the room is sent anything because of a peek, a joiner's roster and every count leave the peeker out, the bus hears nothing, and a full room can still be peeked; every record a peeker gets in a busy room is a `RoomPeek` and none contains a broadcast ID, the code, the key, a token or a ticket; the empty grace is armed and fires with a peeker looking, and the peeker gets the ended record and 4007; a re-homed room closes its peeks with 4002 and no record; a stream opened by a peeker closes it with 400 and joins nobody; an unknown code is 404 as on the join route and spends the same rate-limit bucket; drain 503, ban 451, refused origin 403; both caps answer 429 and give the slot back, the address cap whatever the code and not for a trusted source; `TestRoomOptionsCarryAllKnobs`, the flag and env parse test, the limit series and the chart render check cover both knobs; a relay with only the older routes answers the peek path 404 and runs no join handler; cluster: a peek on another pod shows the home's roster, follows a join there, leaves the home when it goes, and gets the ended record and 4007 through the pipe; a room no pod holds is 404 and is not adopted, and the join after it adopts; the internal route answers 401, 404 and 409 in gate order; a linked PoP answers 404 for a room it sends home and opens nothing on its link; in the app a room link peeks and constructs no room session until the answer; a call shows the lobby with the people line, the prefilled name and one Join call, never the words "private" or "only people in this call", and calls neither `getUserMedia` nor `enumerateDevices`; Join call joins under that name, or as a guest when empty, with no prompt; a room without cameras, a refused peek and a browser without WebTransport get exactly the old flow (the existing room suites pass unchanged); a tab with a grant does not peek; Leave in a call shows the after-call screen with the live count, "Nobody is in the call now." at zero, no Rejoin once ended and no line without a peek; Rejoin joins directly; the creator's Rejoin carries the creator grant; in a real browser against a real relay, and against the same relay built from the commit before, where the old flow runs and looking joins nobody |
| **CL10** | e2e on a real relay: start a call, a second browser joins by the link, both in voice listening, Unmute, a camera, a shared screen; `docs/gotchas.md`, `docs/self-hosting.md`, `docs/44` and `docs/93` notes | `e2e/calls.mjs` passes on one relay with a bridge and murmur; no `getUserMedia` before Unmute (counted in the page); geometry: the others' tiles reach the stage edges and your circle is in the corner; the docs carry the revisions named in D2, D9 and D10 |
| **CL11** | The Listening mark others see (OD15, D16): `listenOnly` on the link's Joined; `RoomEventVoiceListening` in Go, TS and Rust; the relay's set; the app's tile tag, circle icon and People row | Done 2026-12-06 (§5.8). The bridge's Joined says `listenOnly` for a listen-only hello and for no other, muted or deafened included; golden vectors byte-identical in the three copies, a parser without the kind skips it, and a zero, repeated or descending ID, a count over the cap and a trailing byte are refused; the `gawk-ios` commit; the set names a participant only once their session joined listen-only, is pushed only on a change, and loses a participant when a newer session of theirs registers, when their session leaves and when their room session ends; it follows a `RoomState` only while not empty, behind the roster and the privacy and before the camera roster, at the state's seq; a participant without the voice capability never gets it; a room where nobody listens never sends the kind; a bridge that never sets the field marks nobody; a proxied participant gets it; in the app a RoomState clears the set, a listening person's tile says "Listening" and has no muted icon, a circle carries the labelled icon, the People row says "listening", a native Mumble user is never marked, your own circle is unchanged, and the mark goes when the set no longer names them |
| **CL12** | App: a QR code of the call link on the invite card. A first-party encoder (`lib/qr.ts`: byte mode, level M, versions 1 to 40, Reed–Solomon, the eight masks and their penalty score) and an SVG component (`ui/QrCode.tsx`) | Done 2026-12-06 (§12). For 22 texts over versions 1 to 11, 14, 21, 27, 32 and 40 the whole symbol equals an independent encoder's with the mask forced the same, for all eight masks on five of them, and the mask it picks itself is the reference's; the byte capacity of versions 1 to 10 is the standard's and a text one byte over takes the next version, for every version; a text past version 40, or past the given largest version, gives null; the component draws one path inside a four-module quiet zone, black on white whatever the theme, every module a whole number of pixels, with `role="img"` and the name "QR code for the call link", and draws nothing for a text past version 10; on the card the code holds exactly the string Copy link writes to the clipboard, on the default relay and with `?relay=`; at phone width the card has no code |
| **CL13** | App: several screens all shown. Fit over the whole stage with the faces as circles where the screens leave room (`stage/screenFaces.ts`, OD17), and a phone's one-screen-at-a-time page (`stage/phoneScreens.ts`). *Revised 2026-12-06: the row of tiles under the screens was built and withdrawn the same day* | Done 2026-12-06 (§12). For two, three and four 16:9 screens, two of different shapes and three of mixed shapes, with 1 to 8 people, at 1280×800, 1920×1080, 900×700 and 940×800: every circle is on the stage between the header's band and the bar's, off your own circle and off every other; where the stage has a band it covers no screen; over video it is off every sharer's face and label while everyone has a place. Two screens at 1280×800 give a column centred in the left band, and in the right band above your circle when the faces are kept right; screens with room above give a row under the header; with room only under them, a row short of your circle; four screens at 1920×1080 give the Focus column's edge with every label and sharer's face kept off; three screens at 1920×1080 fill the free corners first; a crowded stage gives up labels before a place. In the room view at 1280×800: the screens reach the top and bottom edges, no gutter, the faces are draggable bubbles in the band, your circle is not among them, nothing moves when someone speaks or the controls fade, a dragged circle is remembered and "Back to the column" returns it, everyone sharing leaves no other circle, "+N" and speaker promotion follow the plan's places. On a phone at 390×844: one tile in a 390×219 box under the header, a tab per screen, a tab and a swipe change the screen, the faces under the tabs with "+N", one screen and a phone on its side unchanged. A room without cameras is unchanged (its tests untouched) |
| **CL14** | App: your own preview goes to your own screen, and you are on the stage once (OD18, D9, §5.5) | Done 2026-12-06 (§12). Exactly one element is your preview (`data-self`), and you are no other face, in: not sharing with no screen, one big and all screens; sharing with all screens (on your tile, no corner circle, the same spot, size and drag as another sharer's face, the "You" chip and the muted mark, no menu); one big with your screen big, and with another's big (the corner); docked (the corner, not the column) and undocked again; the only sharer; your screen not shown; after you stop sharing and after you start; a phone's screens page on your tab (on the screen) and another's (the corner); a phone with one screen, on both pages. It does not fade or move when the controls fade or someone speaks. With four screens filling the stage no circle of the column reaches into the corner of your screen where your preview starts |
| **CL15** | App: a sharer's face starts in the top right of their screen's picture, on a big screen too (OD19, §5.5). *Revises CL14 for your own big screen* | Done 2026-12-06 (§12). `sharerFaceBox`: the top right of the picture 10 px in; below the header's band on a picture that starts in it; 40 px lower on a face area under 350 px, and the label and the face never touch from 200 to 709 px; beside the thumbnails and under a right-hand label on a big screen; on the letterboxed picture, not the cell. `placeFaces`: in Focus the big stream carries its sharer's face and nobody stands in the column with a screen icon; a sharer with two streams rides the big one. In the room view: a tile's and a big screen's face start at spot (1, 0) with the tile face's size and drag; the root says when thumbnails hold the right; "Back to the corner" returns a dragged face to the top right; your preview rides your big screen and your only screen, and is the corner circle on a thumbnail, docked, not shown and on a phone's people page; exactly one `data-self` element in each; a dragged circle lands on neither the thumbnails nor the big screen's face; the stylesheet has the px rule's numbers and no rule ties the face to the fade |
| **CL16** | App: the stream room's create sheet without cameras (OD20, D18); the cameras e2e starts its camera rooms as calls | Done 2026-12-07. The broadcaster page's Room sheet has the voice checkbox and no cameras one, and its mint carries no `cameras`; `CREATE_WITH_CAMERAS_LABEL` is gone; `e2e/cameras.mjs` runs its relay with `-room-calls`, makes its plain room from the sheet and asserts the sheet has no cameras checkbox, and starts its camera room at `#/call` with the live broadcaster joining it from the sheet by code; `--hold-camera` starts a call, and the cluster tier's relay runs `rooms.calls.enabled`; `e2e/measure/cm0.mjs` starts its room the same way; the relay's `cameras=1` tests pass unchanged |

Order: CL1 and CL2 are independent. CL3 needs both. CL4 needs CL1. CL5
needs CL3 for the notice only. CL6 to CL8 need nothing from the relay. CL11 needs CL3's event path and
CL5's listen-only join. CL12 needs CL4's card only. CL15 needs CL14. CL14 needs CL13. CL13 needs CL6 and
CL11's tag.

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
| OD-B | CL9's lobby: is looking at a room without joining it acceptable (it shows who is in a room to anyone holding the code, which joining already does)? | **Closed 2026-12-06: yes** (OD16). |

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

**CL11 (2026-12-06)**, where the code differs from OD15's wording or the
canvas:

- **The mark is not a call's alone.** Any voice room names its listeners:
  the People row of a room without cameras says "viewer · listening".
  No existing test expected otherwise.
- **A circle shows the icon, not the word.** The canvas draws the mark on
  tiles only.
- **Your own circle and your own People row.** The circle keeps the muted
  microphone mark; your row in the People panel says "listening" like
  anyone's, since the relay names you too.
- **A listening person who is also muted by the server** keeps the
  muted-by-the-server icon beside "listening".
- **The first moment after a `RoomState`** a listening person's tile can
  show the muted icon until the event behind the state arrives. The two
  come in one write from the relay.

Checked by unit and component tests only. Not checked: in a browser
against a real relay and bridge, real murmur (the bridge change is one
field on a message its fake-server tests read), and the iOS core, which
does not build on the Linux host.

**CL12 (2026-12-06)**, the invite card's QR code:

- **The size follows the link.** The canvas draws 88 px. A module is a
  whole number of pixels so all are the same width, which makes the
  picture 111 px for a link on the default relay (version 3, 3 px a
  module) and 90 px for one with `?relay=` (version 5, 2 px).
- **Black on white**, not the canvas's two greys, in every theme.
- **Not on a phone** (below 720 px): the canvas's phone boards have none,
  and the phone already holds the link.
- **No code for a link past version 10** (213 bytes): at 2 px a module it
  would be 130 px and denser than a phone reads off a screen. The card
  keeps the link and its buttons. The encoder itself goes to version 40.
- **The card is otherwise as CL4 built it.** The canvas's "Call link"
  label, the "You're in as … · Edit name" line and the left-aligned
  heading are not built.

How the encoder was checked, with tools installed outside the project:

- The fixture `gawk-app/src/lib/qr-fixture.ts` is node-qrcode 1.5.4's
  output with byte mode and level M forced and each mask forced in turn.
  python-qrcode 8.2 gives the same symbols for all 22 texts and eight
  masks; segno 1.6.6 does for the texts that fill their version and not
  for the others, where it adds a zero codeword before the pad codewords
  that the other two and ISO/IEC 18004 §7.4.10 do not have.
- 2,903 random texts over 36 versions: the symbol equals node-qrcode's
  for every one with its mask forced. The mask picked without forcing
  agrees for 2,872; the other 31 differ by rule N4 alone, where
  node-qrcode counts a symbol 50 to 55 % dark as one step from half and
  this encoder, like the standard, as none (with node-qrcode's rounding
  put in, all 2,903 agree). The three references do not agree with each
  other on the mask either; any of the eight is a valid symbol.
- Decoding: 62 symbols written as PNG (the 22 texts, eight masks on
  five) read back to the exact text by jsQR 1.4.0, and 61 by zxing-cpp
  3.2.1, which returns nothing for the empty text.
- In headless Chromium against a real relay with calls (no voice
  bridge), jsQR read the copied link out of a 1280×800 screenshot of the
  page, for the short link and for one with `?relay=`, at device pixel
  ratios 1 and 2.

Not checked: a real phone's camera pointed at a real monitor, a link
with `&certHash=` pins on screen, Firefox and Safari.

**CL13 (2026-12-06, as revised the same day by OD17)**, several screens
all shown (§5.5). The first pass, a row of tiles under the screens as
board S1 draws, was committed in 5fc66940 and withdrawn: its geometry
(`stage/screensRow.ts`) and stylesheet rules are gone, and the phone's
part moved to `stage/phoneScreens.ts`. Where what is built differs from
the canvas or from what one would expect:

- **A desktop is not board S1** (OD17): Fit over the whole stage, the
  faces as circles.
- **Where the circles are changes with the window.** Two 16:9 screens are
  stacked at 1280×800 (a column on the left) and side by side at
  1920×1080 (a row above them): Fit picks whichever shows more video, and
  the circles follow the band that leaves.
- **With no band the circles are over video.** Four 16:9 screens fill
  1920×1080 exactly, and nearly fill 1280×800: the circles stand on the
  left edge between each left-hand screen's label and its sharer's face.
  They can be dragged anywhere.
- **A sharer's face that was dragged is not kept off**: the plan knows
  where a sharer's face starts (the bottom left of the screen), not where
  it was moved to.
- **The dragged spots are shared with one big screen**: a face dragged in
  one layout is where it was left in the other, by the same fractions of
  the stage.
- **The circles' size** is the one-big size (84 to 112 px with the
  stage's height); the gutter's was a fixed 84 px.
- **A sharer's face is in the top right of their screen** (OD19, CL15;
  CL13 left it in the bottom left, where docs/93 put it). Board S1 draws
  it bottom right.
- **A phone**: "+N" is its own tile where board S3 draws a tag; the tabs
  carry the stream's label ("bob"), as its tile does; there is no
  fullscreen button on the screen (double tap and ⋮ have it); and one
  screen on a phone keeps its two pages (docs/93 CM6), so the phone's
  layout changes when a second screen arrives.
- **`GUTTER_PX` stays** for the column that waits beside a stage with
  streams and none shown; nothing reserves a gutter beside screens.

Checked in headless Chromium against a real relay, bridge and murmur 1.6
(observer mode) with up to seven people: everyone sharing (two of two,
four of four) at 1280×800 and 1920×1080; two screens and four people at
1280×800, 1920×1080, 1000×700 and beside the People panel; three screens
and three people; four screens and two people at 1280×800, 1920×1080 and
900×700, and with the sharers docked; controls shown and faded; a phone
at 390×844. Measured there: the screens reach both sides or the top and
bottom of the stage, no circle is on another, on your own, on a sharer's
face, under the bar, the footer's controls or the header's chips, no
circle is over video where the stage has a band, and no box moves when
the controls fade. At 900×700 with four screens the two circles stand on
the left-hand screens' labels, and docked at 1280×800 one of five does:
the give-up §5.5 describes. Not checked: Firefox, Safari, a real phone,
a swipe by touch, screens that are not 16:9 (unit tests only; the
headless screen source is 16:9), more than seven people (unit tests
only), the faces kept on the right in a browser.

**CL14 (2026-12-06)**, your own preview on your own screen (OD18, §5.5):

- **"On your screen" means a screen that is a tile.** With your screen
  big, or as the only screen, it fills the window and you stay the corner
  circle on it; as a thumbnail, or not shown, you are the corner circle.
- **Docked, you go to the corner**, not into the column with the other
  sharers.
- **It is not board 9.** The board keeps the faces on the stage and shows
  your screen as a small preview thumbnail; the app shows your own screen
  on your stage.
- **A preview you dragged on your screen has no "Back to the corner"**:
  it has no menu. Dragging it back is the way.
- **The others' circles keep off where your preview starts**, the bottom
  left of your screen, not where you dragged it (as for any sharer's
  face, CL13).
- **On a phone the corner circle still stands over the last tile** on
  another person's tab, as CL13 left it.

Checked in headless Chromium against a real relay, bridge and murmur 1.6
(observer mode), from the sharer's own browser, with a count of the
`data-self` elements in the page each time (always one): not sharing;
the only sharer; two sharers with all screens at 1280×800 and 1920×1080,
controls shown and faded, muted and unmuted; one big with your own
screen big and with the other's; docked and undocked; a phone at 390×844
on your tab and on the other's; four sharers at 1280×800 and 1920×1080,
shown and faded; and after Stop sharing. Not checked: Firefox, Safari, a
real phone, dragging the preview in a browser (component test only), a
share from the desktop app under the same participant.

**CL15 (2026-12-06)**, a sharer's face in the top right of their screen
(OD19, §5.5). It revises CL14's notes above: your preview rides your own
screen when it is big or the only one, and other circles keep off the top
right of your screen, not the bottom left.

- **One screen is not boards 6 and 7**: the sharer is on their screen,
  not in the left column.
- **A big screen's face is large**: the tile face's rule gives 128 to
  144 px on a full-window picture, where the column's circles are 84 to
  112 px.
- **A narrow screen moves the face, not the label** (under 350 px of face
  area: 40 px lower).
- **Faces kept on the right, one big**: the column is on the right edge
  and the big screen's face is top right, under the label. A long column
  there can reach the face; not checked in a browser.
- **A sharer's face that was dragged keeps its place**, by its stored
  fractions of the screen, also when that screen becomes the big one.
- **A phone's tabs page shows no other sharer's face on the screen**:
  they are tiles below, and a second face would show them twice.

Checked in headless Chromium against a real relay, bridge and murmur 1.6
(observer mode), from a sharer's own browser and from a non-sharer's,
with a count of the `data-self` elements each time (always one): the
only sharer (big) at 1280×800 and 1920×1080, shown and faded; two sharers
with all screens at 1280×800 and 1920×1080, shown and faded, and beside
the People panel; one big with another's screen and with your own, shown
and faded; docked; a phone at 390×844 on your tab and on another's;
three screens; four sharers with two people who do not share at
1280×800, 1920×1080, 900×700 and on a phone. Measured in each: every
face on a screen is in that screen's top right quarter; no circle is on
another, under the header's controls, the call bar or the footer's
controls, on a thumbnail or on a tab; no sharer's face is on a label
chip, and in this run no floating circle was either (the give-up of
§5.5 was never needed, docked and at 900×700 included); and no face
fades or moves with the controls. Not
checked: Firefox, Safari, a real phone, a stream that is not 16:9 (so a
letterboxed big picture and a screen under 350 px are unit and
stylesheet tests only), the faces kept on the right, dragging in a
browser.

**CL9 (2026-12-06)**, looking at a room, the lobby and the after-call
screen, where the code differs from the canvas or from what one would
expect:

- **No microphone and camera toggles on the lobby's preview, and no
  camera preview.** *Revised 2026-12-09 by R98 ([docs/101](101-lobby-devices.md)):
  the toggles are built, ask the browser only from a tap, and carry into
  the call. The note below is the CL9 reasoning they replace.* The canvas draws two round toggles. The browser may
  not be asked before Unmute or Camera in the call (OD4), and a toggle
  that only remembered a wish would look like a switch without being one.
  The preview is the person's initial and name, which is what the others
  see until a camera is on. Its line reads "Your microphone and camera
  are off until you turn them on in the call. Your browser asks the first
  time you do."
- **No "Only people in this call can hear you"** (D12), and **no "By
  joining you accept the Terms of use"**: joining a room accepts nothing
  today (the terms are accepted before publishing a stream or a camera).
  The lobby links the terms instead.
- **An empty name joins as a guest.** The lobby has one button, so there
  is no "Join as a guest" beside it; the hint under the field says so.
- **Someone whose microphone was left on and is already allowed** is told
  "You hear the call straight away, and your microphone is on, as you
  left it." in place of the listening line (D7 joins them unmuted).
- **The app cannot tell an unknown or ended call from a relay without
  peeks** before it has a peek: both are a failed handshake. So a link to
  a call that is gone shows the room view's own "not found or refused"
  card, after the name prompt where no name is remembered, as before
  CL9. "This call has ended" is shown only to someone who was looking
  when it ended.
- **A reload inside a call goes through the lobby again** (one tap),
  except for the person who started it.
- **A static room with cameras that nobody is in has no lobby in cluster
  mode**: no pod holds it, the peek is a 404, and the page joins directly.
- **A peek is not adopted across a home pod's death.** Until someone
  joins again the lobby loses its people line; the after-call screen
  keeps Rejoin.
- **The after-call title uses the start page's small heading**, as the
  canvas does; the count line has the green dot only while someone is
  there.
- **Avatars use the voice panel's six colours**, not the canvas's.
- **Leave in a call no longer leaves the "Left room · Rejoin" note** for
  the start page: the after-call screen is that way back. CL7's
  criterion "Leave leaves as the footer's did" now ends on that screen.
- **The JoinResolver** (a typed six-character code) still joins to find
  out whether the code is a room, then hands over to the room route,
  which peeks. A call entered by code therefore shows the lobby after a
  join-and-leave nobody but the relay's event bus sees for long. Not
  changed here.
- **The peek's words live in `lobby/lobbyCopy.ts`**, not `roomCopy.ts`
  (§5.7).

Checked in headless Chromium at 1280×800 and 390×844 against a real relay
with calls and no voice bridge: the creator gets no lobby; a second
browser sees the lobby naming the creator while the relay reports one
participant and one peek and the creator's People panel lists one person;
zero `getUserMedia` and `enumerateDevices` calls in the lobby; a third
browser sees two names; leaving shows the count, which follows another
leave and a rejoin; with everyone gone the call ends under three open
after-call screens and they say so. Against the relay built from the
commit before CL9: no lobby, the name prompt, the relay still at one
participant until the join, and the after-call screen without its line.

Not checked: a lobby with voice (the listening and microphone-on lines
are covered by component tests only), cluster mode and a PoP in a browser
(Go tests only), Firefox and Safari, a real phone, and the iOS core, which
does not build on the Linux host (it does not use the new record).
