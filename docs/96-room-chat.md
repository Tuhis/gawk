# R92 — Room chat

**Status**: designed 2026-12-06, not started. Nothing here is built or
measured. CH0 is a measurement spike that runs before the relay chunk;
the numbers in D6 and D8 are proposals until it has run. The decisions
that are the owner's are in §11, each with a recommendation; the design
below is written as if the recommendations stand.

**Design canvas**: the R91 canvas (linked from
[docs/95](95-calls.md)) drew chat in the People panel, on board 10 (the
panel in a call) and board P5 (the panel as a phone sheet). Its note
reads "The freed height goes to chat". Where this document and a board
disagree, this document is the decision (§2).

**Scope**: the room control protocol (`gawk-server/wire/room.go` and its
two mirrors) for one command, two events and one reject reason; the
relay's room registry (`gawk-server/internal/roomsrv`) and its knobs; the
web app's room session, room store and People panel
(`gawk-app/src/transport/room-session.ts`, `state/roomStore.ts`,
`features/room/RoomPanel.tsx`, `RoomScreen.tsx`); `gawk-roomsim`. No
change to the media wire, the hub, the voice link, the Mumble bridge, the
`Room` CRD, the event contract (`gawk-server/events`), `gawk-admin` or
telemetry. The desktop broadcasters and the iOS app get the wire mirror
and nothing else (§5.6).

---

## 1. Why, and what "done" means

A call (R91) has voice and faces and no way to pass a link, a code or a
sentence to someone who is listening without a microphone. Rooms have
reserved text chat since R42: a capability bit, a kind range and a slot
in the panel (docs/44 D18, §4.11). This milestone fills the reservation
with the smallest thing that is chat: plain text, to everyone in the
room, held in the relay's memory only.

### Milestone acceptance criteria

| Goal | Verified by |
|---|---|
| Two people in a room exchange messages in the People panel, each shown with the sender's name and the time | CH5 unit tests; CH7 e2e on a real relay |
| Someone who joins later sees the recent messages, bounded in count and bytes | CH2 tests; CH7 e2e |
| A relay without `-room-chat` behaves exactly as today, and so does every client that does not ask for chat | CH2 tests; the existing room, voice and camera suites pass unchanged |
| A released web bundle, desktop app or iOS app in a room with chat sees no chat record and no capability bit | CH1 and CH2 tests (D3) |
| One person cannot flood a room, and a room cannot flood a pod | CH2 rate-limit tests; CH0's numbers |
| A participant that stops reading loses chat, not its place in the room, and nobody else waits for it | CH0; CH2 tests (D8) |
| Message text is in no log line, bus event, webhook, `/statusz` row, admin response, metric label or telemetry report | CH2's marker test; CH4's diagnostics test (§6) |
| Message text is never parsed as markup | CH5 tests (D12) |
| The panel toggle shows that there are unread messages while the panel is closed | CH6 unit tests; CH7 e2e |

---

## 2. Starting points and what differs from the canvas

Settled before this document:

- **Reactions are out** (docs/95 OD13, 2026-12-06). Chat does not bring
  them back.
- **Chat is a capability of the room event model** (docs/44 D18), with
  its kind range and its panel slot reserved, and **no persistence in
  v1** (docs/44 §4.11).

Taken as a starting point here, and the owner's to overturn: no message
content on the event bus or in a webhook. The bus carries lifecycle and
roster transitions (docs/51, docs/52); this milestone adds no event
type (§6).

Not as the canvas shows it:

- **No "Mikko joined · 19:05" line in the chat** (D14, OD-C). The board
  drew one.
- **No "listening" line under a name.** That is docs/95 §7's, not chat's.
- **The message field grows to four lines** and takes Shift+Enter for a
  new line (D13). The board drew a one-line field.
- The React button on the board is not part of this (reactions are out).

---

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **v1 is plain text, to everyone in the room.** No direct messages, files, images, reactions, edits, deletes, replies, mentions, typing marks or read receipts. | The smallest thing that passes a link or a sentence in a call. Each of the others needs either storage, a second fan-out rule or a moderation story (§7). |
| D2 | **Chat is a relay switch, `-room-chat`, default off, and every room on a relay that has it has chat.** No per-room choice, nothing in the `Room` CR or the rooms file. | Voice and cameras are chosen per room because each holds something per room: a Mumble channel, camera broadcasts. Chat holds a few kilobytes and nothing outside the pod, so there is nothing to opt a room out of. Default off as `-room-cameras` and `-room-calls` are. OD-F. |
| D3 | **A participant sees `RoomCapChat` in `RoomState.caps` only if the relay has chat and that participant set the bit in its hello's `wantCaps`**, and only such a participant is sent chat events or may send a message. | Per participant, the rule cameras use (docs/93 D3 rule a), for a different reason: every shipped parser accepts the bit (it has been in `roomCapMask` since R42), but every web bundle released before this milestone renders "Chat is coming to this room." and a disabled field when it sees it (`RoomPanel.tsx`). No hello retry is needed: a relay older than this accepts the bit in a hello and ignores it. |
| D4 | **One command and two events, in the reserved range**: `RoomCommandChatSend` (0x40), `RoomEventChatMessage` (0x40), `RoomEventChatHistory` (0x41). | docs/44 §4.11 reserved 0x40–0x4F for chat in both spaces. 0x42–0x4F stay reserved. |
| D5 | **Both events are out of sequence**: they carry the room's current `seq` without advancing it. | They go only to participants that asked (D3), so they must not occupy a sequence number another participant would read as a gap. The same rule and reason as the voice and camera events (`wire/room.go`). The stream is reliable and ordered, so within a session nothing is missed; across sessions the history record covers it (D7). |
| D6 | **Limits**: a message is 1 to 1000 bytes of UTF-8. A participant may send a burst of 5 and then 1 per second. A room carries a burst of 20 and then 10 per second, across everyone. Constants, not knobs. | 1000 bytes is a long paragraph in any script and keeps the history in one record (D7). The per-person limit allows a run of short replies. The room limit is what bounds the fan-out; CH0 measures whether 10 per second holds in a full room. |
| D7 | **The relay keeps a short history per room and sends it once to each participant that asked, after the session's first `RoomState`** (and after a `Resync`): at most `-room-chat-history` messages (default 50, 0 keeps none, at most 50) and at most 8192 bytes of text, oldest dropped first. One record, `ChatHistory`. | Without it, the first thing a person who joins a call late sees is half a conversation. Bounded in bytes so it is always one record under `MaxRoomRecordSize` (16384): 50 messages of headers and names are under 2.8 KiB beside the text. Not after every `RoomState`: the relay resends states to a whole room on some changes (`resendStatesLocked`). OD-A. |
| D8 | **History lives in the home pod's memory and nowhere else.** It is dropped when the room ends, when the room has no participants, and when the room moves to another pod. | "No persistence in v1 of chat either" (docs/44 §4.11). Dropping it when the room empties keeps a static room, which never ends, from showing last night's conversation to the next person who opens the link. |
| D9 | **A chat record never evicts a participant.** It is queued for a participant only while that participant's outbox is under half full (128 of `outboxDepth` 256); otherwise it is skipped for that one participant and the participant is marked behind. The next chat record that does fit is preceded by a fresh `ChatHistory`. | Today a full outbox closes the session with 4001 (`enqueueLocked`), which is right for roster events: a participant that missed one has a wrong room. In a call that close also ends the person's voice and camera. Chat is the first room traffic whose volume other participants control, so it must not be able to push someone out. Skipping is "favor dropped frames over stalled playback" applied to text. The cost is in §6. |
| D10 | **A message carries the sender's participant ID, the sender's nickname at the time, the relay's clock and an ID.** The relay fills all four; the client sends only text. | A participant ID is per session and per home (`nextPID` restarts on a re-homed room), so history must carry the name. The relay's clock is the only one every reader shares. Nothing the client could spoof is taken from it. |
| D11 | **A message ID is 64 bits, opaque to the client and unique for the room's life**: a random 32-bit value chosen when a room's chat starts on a pod, then a 32-bit counter. The app keeps what it has and merges history by ID. | After a reconnect the app gets history that overlaps what it shows; after a re-home the counter restarts. An ID that cannot collide makes "merge by ID" the whole rule. |
| D12 | **Message text is text.** The app renders it as a React text node, never through `innerHTML` or `dangerouslySetInnerHTML`. A run that `new URL()` parses with scheme `https:` or `http:` becomes a link (`target="_blank"`, `rel="noopener noreferrer nofollow"`) whose visible text is the run as typed. Nothing else is recognised: no Markdown, no emoji shortcodes, no images, no previews. The relay never fetches a URL. | Passing a link is half of what chat in a call is for. The link's text is always exactly its target, so it cannot say one thing and go elsewhere. A relay that fetched previews would be an open request proxy. OD-E. |
| D13 | **The field**: placeholder "Message", label "Chat message" (both already in the app), a Send button. Enter sends; Shift+Enter is a new line; Enter while an input method is composing does not send. It grows to four lines, then scrolls. | The labels are the ones the reserved slot and the canvas use. A person pasting an address or two lines of text should not lose the line break. |
| D14 | **No system lines in v1.** Joins and leaves stay in the People list. | A reconnect is a leave and a join on the wire, so every network blip would write two lines to everyone; a full room would be mostly those lines; and history cannot carry them without the relay recording roster changes. OD-C. |
| D15 | **Unread is a dot on the header's "People and chat" button** while the panel is closed and a message arrived since it was last open and scrolled to the end. History does not count as unread. A new message does not wake faded chrome. | The toggle is the one control that is about the panel. Chrome that reappears on every message would put the header and the call bar over a shared screen whenever someone types (docs/95 OD7). The consequence is in §6. |
| D16 | **Chat is not bridged to Mumble text in v1.** | §8, OD-B. |
| D17 | **Nothing new for moderation in v1.** A room's creator can end a dynamic room; an operator can end any room from `gawk-admin` and can turn `-room-chat` off. Nobody can remove one person or one message, and no operator surface shows messages. | Removing a person is a room feature that concerns voice and cameras as much as chat, and does not exist today (`roomsrv` has `EndRoom` and nothing per participant). An operator view of messages would be the first place message text leaves the room. OD-D. |

---

## 4. Where it plugs into the existing code (grounded)

- **Wire**: `gawk-server/wire/room.go`. `RoomCapChat` (0x01) is declared
  and in `roomCapMask`; the kind comments reserve 0x40–0x4F; an unknown
  kind parses to `ErrUnknownRoomKind` and is skipped by readers and
  answered `RoomRejectUnsupported` by the relay (`HandleCommand`'s
  default arm). The reject reason byte is read without a range check in
  all three parsers (`room.go`, `wire.ts`, `crates/wire/src/room.rs`).
  Mirrors: `gawk-app/src/transport/wire.ts` (`ROOM_CAP_CHAT`),
  `gawk-broadcast-desktop/crates/wire/src/room.rs` (`ROOM_CAP_CHAT`), and
  through it `gawk-ios/rust`.
- **Commands**: `serveRoomSession`'s read loop
  (`gawk-server/internal/transport/room.go`) parses each record and calls
  `Participant.HandleCommand` (`internal/roomsrv/registry.go`). A
  malformed command closes the session; a refused one is answered with
  `CommandRejected` to that participant. There is no per-command rate
  limit today: every existing command is bounded by something else.
- **Fan-out**: `broadcastLocked` advances `seq`, frames one record,
  enqueues it to every participant and calls `busEventLocked`, the one
  funnel onto the R50 bus. **Chat does not go through it**: it has its
  own send path, as the voice and camera rosters do
  (`sendVoiceRosterToLocked`), which is also what keeps it off the bus.
- **Queues**: each participant has an outbox of 256 framed records and a
  writer goroutine (`writeLoop`); `enqueueLocked` is non-blocking and
  evicts on overflow.
- **Per-participant state**: `Participant.wantVoice` and `wantCamera`
  are set from the hello in `Join`; `wantChat` joins them.
  `stateRecordLocked` builds `caps`.
- **Cluster mode**: a participant connected to a pod that is not the
  room's home is proxied to it (`proxyRoom`,
  `internal/transport/roomcluster.go`): two `io.Copy` loops, records as
  bytes. A PoP guest's session is forwarded the same way over the PoP's
  link (`room_link.go`); it parses commands only to intercept Attach and
  Detach, and forwards a command it cannot parse. So chat needs nothing
  from `internal/roomcluster`, from NATS, or from a pod or PoP built
  before it.
- **Knobs**: `internal/config/config.go`, `roomOptions` in
  `internal/serve/options.go` (guarded by `TestRoomOptionsCarryAllKnobs`,
  and shared with `gawk-relay`), `limits`, `sanitized.go`,
  `gawk-server/docs/flags.md`, the chart's `values.yaml` and
  `templates/deployment.yaml`.
- **Status**: `RoomStats` and `Totals` (`registry.go`) are the
  `/statusz` rooms section; `AdminRooms` is what `gawk-admin` reads.
- **App**: `RoomSession` builds the hello's `wantCaps`
  (`room-session.ts`) and already skips unknown kinds; `roomStore.ts`
  holds the snapshot and the rosters and is not persisted;
  `RoomPanel.tsx` renders the reserved slot when `ROOM_CAP_CHAT` is set
  ("Chat is coming to this room.", a disabled field); the panel toggle
  is the header's "People and chat" button in `RoomScreen.tsx` and
  `BroadcasterScreen.tsx`; `lib/useHotkey.ts`'s `isEditable` is what
  keeps room shortcuts out of text fields.
- **Tools**: `gawk-roomsim` (`gawk-server/cmd/gawk-roomsim`) is a
  synthetic participant that prints every record as a JSON line; it
  gains chat for CH0 and the e2e script.

---

## 5. Design

### 5.1 Wire (CH1)

```
RoomCommand 0x40 ChatSend (client → relay):
  uint16 textLen (1..MaxRoomChatTextLen) + text

RoomEvent 0x40 ChatMessage (relay → client, out of sequence):
  one ChatMessage record

RoomEvent 0x41 ChatHistory (relay → client, out of sequence):
  uint8 count (0..MaxRoomChatHistory), then that many ChatMessage
  records, oldest first

ChatMessage record:
  uint64 id             opaque, unique within the room (D11)
  uint64 sentAtMillis   the relay's clock, Unix milliseconds
  uint16 senderID       the sender's participant ID when it was sent
  uint8  nickLen + nickname (1..MaxRoomNicknameLen), as it was then
  uint16 textLen + text (1..MaxRoomChatTextLen)
```

New constants: `MaxRoomChatTextLen = 1000`, `MaxRoomChatHistory = 50`,
`MaxRoomChatHistoryBytes = 8192` (the relay's bound on the text in one
`ChatHistory`; a parser enforces the record size, not this), and
`RoomRejectRateLimited = 8`.

Text is valid UTF-8 with no byte below 0x20 other than 0x0A, and no
0x7F. That is a byte-level rule, so the three parsers cannot disagree on
it. A `ChatSend` that breaks it, or the length bounds, is a malformed
command and closes the session, as every malformed command does. The
parsers do not judge whitespace: the app does not send a message with
nothing but whitespace in it, and the relay does not care.

There is no flags byte and no sender-kind byte. Every shipped parser
rejects an unknown bit or value in an existing record and skips an
unknown kind (docs/95 D13's reasoning), so a later addition, a message
from Mumble for one, is a new kind in 0x42–0x4F.

Golden vectors are computed in CH1 from the record framing and restated
in `wire.test.ts` and `golden.rs`: one `ChatSend`, one `ChatMessage`
with a multi-byte name and text, an empty `ChatHistory` and one with two
messages. Rejected: an empty text, 1001 bytes, invalid UTF-8, a control
byte, a trailing byte, a history count above 50.

### 5.2 Relay: the switch and the capability (CH2)

| Flag | Env | Default | Chart value |
|---|---|---|---|
| `-room-chat` | `GAWK_ROOM_CHAT` | `false` | `rooms.chat.enabled` |
| `-room-chat-history` | `GAWK_ROOM_CHAT_HISTORY` | `50` | `rooms.chat.history` |

Both plumbed through `roomOptions`. `-room-chat` without `-rooms` is a
startup error and a failed chart render, as `-room-cameras` without
`-rooms` is. `-room-chat-history` accepts 0 to 50.

`Join` records `wantChat` from the hello. Unlike `wantCamera`, a session
that came over a PoP's link keeps it: chat needs no ticket and no key.
`stateRecordLocked` sets `RoomCapChat` when the relay has chat and the
participant asked.

### 5.3 Relay: sending, limits and history (CH2)

`HandleCommand` gains a `ChatSend` arm:

1. Chat off, or the participant did not ask for it:
   `CommandRejected` with `RoomRejectUnsupported`.
2. The room has ended: dropped, as `SetNickname` is.
3. The participant's bucket (burst 5, 1 per second) or the room's
   (burst 20, 10 per second) is empty: `CommandRejected` with
   `RoomRejectRateLimited`. Nothing is sent to anyone else, and the
   refusal is counted.
4. Otherwise the relay builds the record (next ID, its clock, the
   participant's ID and current nickname), appends it to the room's
   history and trims that to the count and byte bounds, frames one
   `ChatMessage` at the current `seq`, and offers it to every
   participant with `wantChat`, the sender included.

The sender gets its own message back like everyone else. That echo is
the acknowledgement: it carries the ID and the time the others see.
Answers to one participant's commands leave in the order the commands
arrived, an echo or a rejection per `ChatSend`, so the app matches them
first in, first out and needs no client-chosen ID on the wire.

**Offering a record (D9).** A chat record is queued only if the
participant's outbox holds fewer than 128 records. Otherwise it is
skipped for that participant, counted, and the participant is marked
behind. When a later chat record finds room and the mark is set, the
relay queues a `ChatHistory` first and clears the mark. A participant
that is behind when the conversation stops stays behind until the next
message or its next session.

**History (D7, D8).** Sent after the session's first `RoomState` and
after a `Resync`, to participants with `wantChat`, also when it is empty
(the app then knows chat is loaded). Cleared when the last participant
leaves and when the room ends. Not written to the room's CR, so a room
adopted by another pod starts empty and with a new ID prefix (D11).

**Memory.** Per room: the history (at most 8192 bytes of text and 50
small headers) and two token buckets; per participant: one bucket and
one flag. A pod's total is bounded by `-max-rooms` and the static rooms
it holds.

**All of it runs under the registry's one lock**, as every room
transition does. What that costs at the room limit in a full room is
CH0's first question.

**`/statusz` and metrics: counts only.** A room's row gains
`chatMessages` (accepted on this pod since the room came here) and
`chatHistory` (messages held now); the totals gain the sums. Metrics, in
the house naming and with no room label: messages accepted, sends
refused by reason (participant limit, room limit), records skipped for a
behind participant. `AdminRooms` gains nothing.

**Logs.** A refused send is logged at debug with the room's obfuscated
key and the participant ID. No line at any level carries text, a length
that could identify a message, or a nickname beside chat activity.

### 5.4 Cluster mode and PoPs (CH3)

Nothing new is built; CH3 is tests. The home pod is the only place chat
exists. A participant on another pod reaches it through the room proxy
and a PoP guest through the link, both as bytes (§4). A drain closes
proxied sessions with the non-terminal code; the room is adopted
elsewhere from its CR without history; the app reconnects, keeps the
messages it has, and merges whatever the new home sends.

`gawk-relay` takes the two flags through the shared `roomOptions`. A
room that lives on a PoP has chat when the PoP runs `-room-chat`;
whether the PoP's installer exposes that is CH3's to settle.

### 5.5 App: session and store (CH4)

- `RoomSession` always sets `ROOM_CAP_CHAT` in `wantCaps`. Chat is
  available in a room exactly when the first `RoomState` has the bit.
- `roomStore` gains `chat`: the messages in arrival order, a set of the
  IDs it holds, the IDs it sent itself, the pending sends, and the
  unread flag. In memory only: not `localStorage`, not `sessionStorage`,
  not the diagnostics blob, not telemetry. The draft in the field is
  component state and is not stored either.
- `ChatHistory`: every message whose ID is not held is inserted in
  order; nothing is removed. `ChatMessage`: appended unless held.
- The list in the page is capped at 500 messages, oldest dropped.
- `send(text)`: trims, refuses nothing but whitespace, and refuses more
  than 1000 bytes counted with `TextEncoder`. It queues the text as
  pending and writes `ChatSend`. An echo from your own participant ID
  resolves the oldest pending send and marks that ID as yours. A
  `CommandRejected` for `ChatSend` resolves the oldest pending send as
  refused.
- Your own messages are known only within the page that sent them.
  After a reload your earlier messages come back in history under your
  name, unmarked.
- A reconnect with sends still pending marks them refused: the relay
  may or may not have taken them, and the history that follows shows
  which.

### 5.6 App: the panel (CH5)

`RoomPanel`'s reserved block is replaced by `ChatSection`, rendered when
the snapshot has `ROOM_CAP_CHAT`, in every room: with or without
cameras, in the room view and on the broadcaster page (both render
`RoomPanel`). The placeholder sentence "Chat is coming to this room." is
deleted.

- **Layout.** The heading "Chat", the message list, then the field and
  Send at the panel's foot. The sections above keep their content; the
  chat list takes the height that is left and scrolls on its own, with
  a minimum of about six lines, below which the sections above scroll
  instead. In a room with cameras the panel has no Voice section
  (docs/95 D15), which is the freed height the canvas note means. The
  creator's End room stays where it is.
- **A message**: the sender's name and the time on one line, the text
  under it, as the canvas draws it. The time is the relay's timestamp
  in the viewer's local time, hours and minutes. A message from the
  same sender ID within two minutes of the one above it omits the name
  line. Your own messages are laid out like everyone's, with the app's
  existing `YouChip` after the name.
- **Text** per D12, in an element with `dir="auto"`, with
  `white-space: pre-wrap` and `overflow-wrap: anywhere`, so one
  message's direction marks or one long word cannot affect another row
  or the panel's width.
- **Empty**: one faint line, "No messages yet."
- **Scrolling.** The list follows new messages only while it is at the
  end. Scrolled up, it stays put and a "New messages" button at the
  list's foot jumps to the end. Sending always jumps to the end.
- **The field** per D13. A pending send shows nothing special: the
  message appears when the relay echoes it, and the field is cleared at
  send. A refused send puts the text back in the field, unless the
  person has typed since, and shows one line above it: "You're sending
  messages too fast. Try again in a moment." for the rate limit, "Message
  not sent." otherwise.
- **Length.** A counter appears from 900 bytes ("940 / 1000"); past
  1000 it turns to the error colour and Send is disabled. The field
  does not truncate what was typed or pasted.
- **Phone.** The same section in the bottom sheet; the field's font is
  16 px so iOS does not zoom the page on focus (the canvas has this).
  How the sheet sits with the software keyboard up is checked on a real
  phone in CH8; nothing here claims it.

New words, all in `roomCopy.ts` and pinned by its test: "No messages
yet.", "New messages", "Send", "You're sending messages too fast. Try
again in a moment.", "Message not sent."

### 5.7 App: unread, accessibility, keyboard (CH6)

- **Unread** (D15): set by a `ChatMessage` that is not your own while
  the panel is closed, or open and not at the end; cleared when the
  panel is open and the list is at the end. The header button keeps its
  names ("People and chat", "Hide people and chat") and gains a dot and
  an accessible description, "New messages".
- **Live region.** The list is `role="log"` with `aria-label="Chat"`,
  which is polite by definition. History is rendered before the region
  is marked live, so opening the panel does not read fifty messages
  out. The refusal line is `role="status"`.
- **Keyboard.** The field and Send are in the panel's tab order after
  the sections above. Room shortcuts (the number keys, push-to-talk)
  already ignore editable targets (`isEditable`); a `textarea` is one.
  Esc in the field leaves the field and does not close the panel; the
  next Esc closes it. The panel's own Esc handling (`lib/useEscape.ts`)
  has no field in it today, so CH6 adds the rule and its test.
- Opening the panel does not move focus into the field.

### 5.8 Native clients and tools

- **Desktop broadcasters** (`crates/engine/src/room.rs`) send
  `want_caps: 0`, so the relay never sets the bit for them and never
  sends them a chat record (D3). The shared `crates/wire` gains the
  kinds, the limits and the vectors, as the mirror rule requires; the
  engine's room client ignores the two events. No UI.
- **iOS** (`gawk-ios/rust/crates/core/src/rooms.rs`) uses the same
  crate by path, so CH1 carries a commit touching `gawk-ios/`
  (`CONTRIBUTING.md`). Its hello does not ask for chat. No UI.
- A person in the room from a native app is in the People list and
  cannot read or write chat. §6 says what that looks like.
- **`gawk-roomsim`** gains `-chat` (ask for the capability, print
  `chatMessage` and `chatHistory` lines), `say <text>` on stdin, and
  `-stall` (stop reading after the first state) for CH0.

---

## 6. Risks and prohibitions

- **Chat is not end-to-end encrypted.** Messages are encrypted in
  transit (the client's QUIC session, the pod-to-pod room proxy, a
  PoP's link) and are plain text in the home pod's memory. Whoever runs
  the relay could read them. The app does not claim otherwise anywhere.
- **Who can read**: every participant whose client asked for chat, for
  as long as they are in the room, plus up to the history bound of what
  was said before they joined. Anyone holding the room code can become
  one. Everyone who receives chat is in the People list; a person can
  have read history from before they were in it.
- **A look at a room without joining it must not receive chat.**
  docs/95 CL9's lobby is not built. Whatever it builds, `ChatHistory`
  and `ChatMessage` go only to sessions that are participants on the
  roster. CL9's acceptance criteria take this as a row.
- **Message text never leaves the room path.** Not in a log line at any
  level, an R50 bus event, a webhook, `/statusz`, `/internal/admin/*`,
  a metric label, a `Room` CR, the telemetry service, the app's
  diagnostics blob or browser storage. CH2 pins the relay half with a
  marker string; CH4 pins the app half.
- **Nothing is written to disk**, on the relay or in the browser.
- **A participant that is behind misses messages until the next one
  arrives** (D9). If the conversation stops there, it shows a shorter
  conversation than the others and nothing says so. Evicting instead
  would take the person out of voice.
- **Unread can go unseen.** With a screen on stage the header fades
  after 3 s (docs/95 OD7), and the dot with it. Someone watching a
  shared screen sees that there are messages when they next move the
  pointer. A preview over the stage is §7's.
- **Native participants look like anyone else in the People list** and
  never answer in chat. In a room without cameras the kind line under
  the name tells them apart; in a call it is not drawn (docs/95 D15).
- **No moderation beyond ending the room** (D17). An abusive
  participant can write at the per-person limit until the room is
  ended, and can rejoin a static room. Ending a dynamic room is the
  creator's; a static room's only recourse is the operator.
- **Links are a way to send someone somewhere.** D12 guarantees the
  text shown is the address; it does not make the address safe.
- **Nicknames are not identities** (docs/44 D10). The relay keeps them
  unique within the room at any moment, but a name in history can be
  taken by someone else after its owner left.
- **Bidirectional and zero-width characters** pass the wire rule. Each
  message is isolated (`dir="auto"`), so they affect only the message
  they are in.

---

## 7. Out of scope

- **Direct messages, files, images, reactions, edits, deletes, replies,
  mentions, typing marks, read receipts** (D1).
- **Markdown, emoji shortcodes, link previews** (D12).
- **Chat in the desktop apps and the iOS app** (§5.8).
- **Bridging to Mumble text** (D16, §8, OD-B).
- **Removing or muting one person, deleting one message, a word
  filter, hiding one sender on your own screen** (D17, OD-D).
- **Screening text.** `gawk-sampler` screens keyframes; nothing reads
  chat.
- **A message preview over the stage, a sound, or a browser
  notification** for a new message (D15).
- **System lines** (D14, OD-C).
- **A per-room chat switch** (D2, OD-F).
- **History that survives an empty room, a pod change or a restart**
  (D8).
- **Chat for someone looking at a room from the lobby** (§6).
- **An operator view of messages** (D17).

---

## 8. Rejected

- **Bridging to Mumble text in v1.** It looks close: a bridged
  participant already has a Mumble connection, and a call's channel ACL
  already denies `TextMessage` to outsiders (docs/95 D12). What it
  needs: a text path on the voice link, which today carries control and
  whose authority is the relay's home pod (docs/80 D2); de-duplication,
  since every bridge connection in the channel receives the same
  message; a rule for rooms where nobody is in voice (in Ice mode there
  is then no Mumble connection in the channel at all); conversion from
  Mumble's HTML messages to text, which is a sanitiser to own; and an
  answer to Mumble clients keeping their own chat logs on disk, which
  ends "nothing is written" for every room with voice. It would also
  make chat depend on a room having voice. Left as OD-B.
- **Persisting history** (a database, the `Room` CR's status, NATS
  JetStream). Each makes message text durable somewhere an operator can
  read it later, and the CR and the bus are exactly the places §6 keeps
  it out of.
- **A chat service of its own.** A new deployable, a second session per
  participant and a second place that must know who is in a room, for a
  few records a minute on a stream every participant already holds
  open.
- **WebTransport datagrams for chat.** A datagram can be lost and a
  safe payload is about 1200 bytes; a message must arrive, in order,
  and the control stream already gives both.
- **Sending chat through `broadcastLocked`, in sequence.** It would
  reach the bus funnel, and every participant including the ones that
  cannot parse it; skipping them leaves gaps that trigger a resync.
- **Setting `RoomCapChat` for every participant of a room.** Released
  web bundles would show a dead chat box (D3).
- **Evicting a participant whose queue is full of chat** (today's
  rule). D9.
- **A client-chosen message ID or timestamp.** Either lets a client
  collide with or reorder other people's messages; the echo order
  already tells a client which message is its own.
- **One record per history message.** Fifty records at every join, and
  the app could not tell where history ends, which it needs for the
  live region and the unread mark.
- **Trusting the client to drop markup**, or rendering a subset of
  HTML. Text nodes need no sanitiser.
- **Rate limits as flags.** Three more knobs for values nobody has a
  reason to change yet. `-room-chat-history` is a flag because 0 is a
  policy an operator may want (OD-A).

---

## 9. Chunks

| Chunk | What | Acceptance criteria |
|---|---|---|
| **CH0** | Spike: chat fan-out on a real relay, with `gawk-roomsim` (a throwaway `-chat` and `-stall`, and the relay path behind a branch) | A written answer in §10 to each of: (1) with a room at `-max-room-participants` and messages at the room limit, how long one message's fan-out holds the registry lock, and what the round trip of a `Resync` in **another** room on the same pod is meanwhile, against the same with no chat; (2) the same for a room with its cap raised to what a PoP wall allows; (3) a participant that stops reading: it is not closed, the others' delivery does not change, and it receives a `ChatHistory` once it reads again; (4) how long a stalled participant's outbox takes to reach the half mark at the room limit. The limits in D6 and the half mark in D9 are then confirmed or changed here, with the measured reason |
| **CH1** | Wire: `ChatSend`, `ChatMessage`, `ChatHistory`, the limits and `RoomRejectRateLimited` in Go, TS and Rust | Golden vectors byte-identical in the three copies (§5.1's list); each rejection in §5.1 fails in all three; a parser built before this chunk skips both events and reports the command as unknown (the existing unknown-kind tests, moved to an unallocated kind in 0x42–0x4F); the capability masks are unchanged; the desktop engine's and the iOS core's room clients ignore both events and their hellos still carry no chat bit (their existing hello tests); the `gawk-ios` commit |
| **CH2** | Relay: `-room-chat`, `-room-chat-history`, `wantChat`, the send arm, the buckets, history, the half-mark rule, `/statusz`, metrics, flags, envs, sanitized config, limits, `flags.md`, chart; `gawk-roomsim -chat` | With chat off: no `RoomCapChat` for a hello that asked, `ChatSend` answered Unsupported, no chat record sent. With chat on: the bit is set only for a participant that asked; one that did not ask gets no chat record and its `ChatSend` is Unsupported; a message reaches every asking participant and the sender, with the relay's clock, the sender's ID and its nickname at the time, at the current `seq` and without advancing it; a sixth message inside a second is `RateLimited` and reaches nobody, and one more is accepted a second later; the room limit refuses a twenty-first message from twenty-one senders; a malformed `ChatSend` closes the session; history holds at most the configured count and 8192 bytes of text, oldest dropped, and is one record under `MaxRoomRecordSize` at both bounds; it is sent after a session's first `RoomState` and after `Resync`, not on a resent state, and is empty with `-room-chat-history 0`; it is gone after the last participant leaves and after the room ends; a participant with 128 queued records is skipped, not closed, and gets `ChatHistory` before the next message that fits; a nickname change shows in later messages and not in earlier ones; **no bus event is emitted for a message, and a marker string sent as a message is absent from the captured logs at debug level, every bus event, `/statusz`, `AdminRooms` and the metrics output**; `/statusz` carries the two counts; `TestRoomOptionsCarryAllKnobs` covers both knobs; startup refuses `-room-chat` without `-rooms` and a history outside 0 to 50; the chart renders both envs and fails without `rooms.enabled` |
| **CH3** | Cluster and PoP: tests only | A participant proxied from a non-home pod sends and receives chat; a proxy pod built without chat carries the records untouched (the byte-pipe test docs/95 CL3 added, extended); a PoP guest over the link sends and receives; a re-homed room starts with empty history and IDs that do not collide with the old home's; the kind e2e (`e2e-cluster`) passes a message between participants on two pods |
| **CH4** | App: `ROOM_CAP_CHAT` in the hello, the chat part of `roomStore`, send, echo and rejection matching, the reconnect rule | The hello carries the bit in every room; against a relay that never sets it the store's chat stays unavailable and nothing is rendered; history merges by ID without duplicates or removals, in order; an echo resolves the oldest pending send and marks it own; a rejection resolves the oldest pending send as refused; whitespace-only and over-length texts are never written to the stream; a reconnect refuses what was pending; the list holds at most 500; a marker string in a message is absent from the diagnostics blob, the telemetry payloads, `localStorage` and `sessionStorage` |
| **CH5** | App: `ChatSection` in `RoomPanel`: the list, grouping, time, links, the field, the counter, the refusal lines, scrolling, the sheet | No chat section without the capability and no "Chat is coming to this room." anywhere; a message renders name, time and text; a second message from the same sender within two minutes has no name line and one after it does; your own carries the You chip; `<img src=x onerror=…>` and `<script>` as message text render as those characters and add no element (asserted on the DOM); `https://example.com/a` is an anchor with the three `rel` values and `target="_blank"` whose text is the URL, while `javascript:alert(1)`, `data:` and a bare `example.com` are text; Enter sends, Shift+Enter adds a line, Enter during composition does nothing; the counter appears at 900 bytes and Send is disabled past 1000, counted in bytes (a test with multi-byte text); a rate-limit rejection restores the text and shows its line; the list follows at the end, holds when scrolled up and shows "New messages"; the section renders in the room view, on the broadcaster page and in the sheet; a room without cameras keeps its other sections unchanged (its existing tests pass untouched); the copy test pins the new words |
| **CH6** | App: the unread dot, the live region, keyboard | The dot appears on a message from someone else with the panel closed and not on your own or on history; it clears when the panel is open at the end and stays while scrolled up; the button's accessible names are unchanged and it has the description while unread; the list is `role="log"`; history rendered at open is not inside a live region when inserted; typing a digit or the push-to-talk key in the field neither focuses a stream nor talks; Esc leaves the field, then closes the panel; opening the panel leaves focus on the toggle |
| **CH7** | e2e on a real relay, and the docs | `e2e/chat.mjs` passes on one relay with `-room-chat`: two browsers in a call exchange a message each way; a third that joins afterwards sees both in order; the second's toggle shows the dot with its panel closed and loses it on opening; a link message opens nothing by itself and is an anchor; a burst past the limit shows the refusal line and the others receive only the accepted ones; a bundle built from the commit before CH4 joins the same room and renders no chat section; the same at 390×844. `docs/gotchas.md`, `docs/self-hosting.md` (the two flags and §6's first two bullets in an operator's words), `gawk-server/docs/flags.md`, a dated note in docs/44 §4.11 and docs/95 §7 that chat is this document, and docs/95 CL9's row gains "a look without joining receives no chat" |
| **CH8** | Owner pass on the reference deployment | A call with chat on a desktop browser and a real phone: the sheet with the software keyboard up, the field's size, a long conversation, the unread dot with a screen on stage. Findings recorded here |

Order: CH0 first, on a throwaway branch. CH1, then CH2 and CH4 in
parallel. CH3 needs CH2. CH5 and CH6 need CH4. CH7 needs all of them.

### Not in this pass

Everything in §7. In particular: chat in the native apps, Mumble text,
removing a person, a preview over the stage, and system lines.

---

## 10. CH0: results

Not run.

---

## 11. Open decisions for the owner

| # | Question | Recommendation | State |
|---|---|---|---|
| OD-A | Does someone who joins see what was said before they joined? | **Yes, bounded**: the last 50 messages or 8 KiB, dropped when the room empties (D7, D8). The alternative is `-room-chat-history 0` as the default: nobody reads anything written before they were in the People list, and a late joiner sees an empty chat | Open |
| OD-B | Is gawk chat bridged to Mumble's text chat? | **Not in v1** (§8). For: people in the room's channel from a Mumble client are in the People list and are otherwise cut off from chat. Against: a text path on the voice link, de-duplication, an HTML sanitiser, chat only where there is voice, and Mumble clients that log to disk | Open |
| OD-C | Do joins and leaves appear as lines in the chat, as board 10 drew? | **No** (D14) | Open |
| OD-D | Is ending the room enough moderation to turn `-room-chat` on at the reference deployment? | **Yes**, for rooms shared by link among people who know each other. Removing one person from a room is worth its own milestone: it concerns voice and cameras as much as chat | Open |
| OD-E | Are web addresses in messages clickable? | **Yes**, `https:` and `http:` only, text equal to target (D12). The alternative is plain text that people select and copy | Open |
| OD-F | One switch for the relay, or a choice per room as voice and cameras have? | **One switch** (D2). A per-room choice would add a `/room/new` parameter, a CR field and a checkbox for something that costs a room nothing | Open |
| OD-G | Does a new message show anything while the chrome is faded? | **No** in v1 (D15, §6). A preview over the stage is the alternative, and is a design of its own | Open |
