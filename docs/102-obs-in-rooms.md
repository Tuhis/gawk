# R99 — An OBS stream in a room

**Status**: implemented 2026-12-11 (OB1–OB6) in one PR. Left: OB7, the
owner's pass on the reference deployment with a real OBS. The owner
decisions OD1–OD3 (§2) were taken on 2026-12-09 and 2026-12-11.

**Design canvas**: <https://claude.ai/artifact/Jbx4n1GmNhcvYUGBmvaEWv>.
The canvas is private to the owner until shared from its Share menu. Its
boards mark what this milestone adds with an amber NEW tag; everything
else on them is the app as built (R33, R91, R97), with labels taken from
`roomCopy.ts` and `ObsPage.tsx`. Where this document and a board
disagree, this document is the decision.

**Scope**: the web app only — the room view (`RoomScreen.tsx`, the call
bar, People), the OBS page (`ObsPage.tsx`) and a new route for creating
a room from OBS. No change to the relay, the wire, `gawk-whip-gateway`,
the native broadcasters or the iOS app.

**Closes**: docs/83 §12.4's open item "The OBS page has no Room row
yet", and §5.7's Rooms paragraph, which assumed the OBS page could attach
once. It can't: OBS's Stop Streaming ends the broadcast with 4014, and
the relay takes an ended broadcast out of its room (R78).

## 1. Why, and what "done" means

An OBS broadcast could get into a room only through `gawk-whipsim
-room` in the dev stack. Nothing in the app did it, and
`docs/obs-setup.md` didn't mention rooms. Someone who streams with OBS
and wants to be on a friend's room or call had no way in. The owner
asked for it on 2026-12-09.

### Milestone acceptance criteria

| Goal | Verified by |
|---|---|
| In a call, the Share arrow offers Share from OBS, naming the key it will use, only where the server takes OBS and on a desktop | `RoomScreen.obs.test.tsx` "is the Share arrow’s third way…" |
| Armed, the room view attaches the key's broadcast as this person each time the gateway reads live, and never before | `RoomScreen.obs.test.tsx` "arms…", "attaches the key’s broadcast as you…" |
| OBS's Stop Streaming takes the stream out with a toast; the next go-live puts it back with no click, also when both happen between two polls | `RoomScreen.obs.test.tsx` "OBS’s Stop Streaming takes it out…", "a stop and a start between two polls…" |
| An Attach refused NotFound (the gateway a moment ahead of the relay) is retried quietly | `RoomScreen.obs.test.tsx` "retries an Attach the relay refused NotFound…" |
| The view keeps polling in a hidden tab, and Chrome's hidden-tab throttling stretches the poll only from 2 s to 3 s, also past five minutes hidden | `RoomScreen.obs.test.tsx` "keeps polling in a hidden tab…"; §8.1 (measured) |
| Stop sharing, Leave, Cancel, a keeper's removal and another share of this person's take it out and disarm; the toast says OBS is still streaming | `RoomScreen.obs.test.tsx` "Stop sharing detaches…", "Leave…", "Cancel…", "a removal by a keeper…", "Share from this browser ends the OBS share first…" |
| Without a key, Share from OBS opens the OBS page for this room, and the room's tab takes the key when it is saved | `RoomScreen.obs.test.tsx` "without a key…"; `ObsPage.test.tsx` "opened from a room without a key…" |
| A room that isn't a call offers "…or from OBS" and shows the status in a pill | `RoomScreen.obs.test.tsx` "…or from OBS in a room that isn’t a call" |
| The OBS page joins a room or creates one; a room is created from the OBS broadcast only while it is live, and waits for it otherwise | `ObsPage.test.tsx` "Show it in a room (R99)"; `ObsRoomStarter.test.tsx` |
| A reload keeps it armed; no secret is added to storage or a URL | `RoomScreen.obs.test.tsx` "a reload of an armed tab…"; `obsRoom.test.ts` |

## 2. Owner decisions

| # | Question | Decision |
|---|---|---|
| OD1 | Who keeps the OBS stream in the room across OBS's Stop and Start? | **The room view** (2026-12-09, as recommended). The alternatives are §7. |
| OD2 | Stop sharing in the room? | **Takes the stream out of the room only.** gawk can't stop OBS; the toast says it is still streaming on its code. |
| OD3 | What does the OBS page offer besides Join? | **Create a new room** (2026-12-11). The first draft offered "No room yet? Start a call"; the owner: "OBS users usually want to stream and not call". |

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **Attach is sent by the room view's own session, with the OBS key's ID and token.** The key `gawk1_<ID>_<token>` is the broadcast's resume token (docs/83 D2), which is the attach proof (docs/44 D8, D9). The OBS stream is the view's `own` broadcast, like a screen shared from the room, so the existing attach effect, Leave and the panel's Detach all apply. | The attachment is this participant's (`ownerPID`): in a call the camera rides it, the relay's one-screen rule ends a desktop-app share (docs/100 D21), and the person appears once. |
| D2 | **Where it is offered**: the selected server takes OBS and this is a desktop (`obsWayInOffered`, as the broadcaster page's way in), and the view could start a stream. In a call it is the Share arrow's third item; elsewhere "…or from OBS" under "…or in the desktop app" on the empty card and in People. | OBS runs on desktops, and the gateway publishes only to its deployment's relay (docs/83 OD4). |
| D3 | **Armed is per room code in session storage** (`gawk:obs-room:<code>`): a reload of the tab keeps it, another tab doesn't. It holds no secret; the key stays in localStorage only (docs/83 OD3). | Same lifetime as the desktop share's claim key (docs/100 D23). |
| D4 | **Armed, the view polls the gateway's status for the key every 2 s, also while hidden, and attaches on every go-live.** A removal of the OBS stream with reason `publisher` or `expired` (OBS stopped, or vanished past the grace) says so in a toast and stays armed; if the poll still reads live (a stop and a start between two polls) it attaches again a second later. | OBS is usually in front of the room's tab. The poll is the OBS page's (`useWhipStatus`), with a `whileHidden` option. |
| D5 | **An Attach refused NotFound while the poll reads live is retried every second, up to ten times per go-live, without a toast.** | The gateway reports live when OBS's session is up, a moment before its publish reaches the relay; `gawk-whipsim` retries the same way (`attachWithRetry`). |
| D6 | **Disarm**: Stop sharing and the panel's Detach (with the toast "Your OBS stream left the call/room. OBS is still streaming on CODE. Stop Streaming in OBS ends it."), Cancel, Leave, a removal by a keeper or of the person, the room's end, and starting another share of this person's (Share from this browser, Share from the desktop app). | One screen per person (docs/100 D21). A removal by someone else must not be undone by the next go-live. |
| D7 | **The status when armed and not live**: in a call, the Share button reads Waiting for OBS (or "OBS: check settings" with the gateway's refusal) and opens a popover with the OBS page and Cancel. In a room that isn't a call, a pill at the top says the same. The popover's and pill's refusal line is the OBS page's own (`describeObsStatus`). | The OBS page is where the detail lives; the room shows enough to act. |
| D8 | **Without a key, Share from OBS arms and opens `#/broadcast/obs?for=<code>` in a new tab.** That page says the room waits for the key. The room's tab reads the key from a `storage` event (and on focus), so nobody goes back to press anything. | The key's creation needs the terms and possibly the publish secret, which live on the OBS page. |
| D9 | **Create a new room** on the OBS page goes to `#/broadcast/obs/room`, which mounts the room view with a mint target built from the key and comes armed. A mint refused before its first state is tried again as a new mint, a second apart, up to ten times (review round 1 on #991): the page creates on its first live read, which can beat the relay to the broadcast, and the relay refuses an unknown broadcast's mint 404 before the upgrade. The browser can't see the status, so every pre-upgrade refusal (403, 409, 429, 451, 503) waits the same ten tries (about 10 s) before the room view's error card. The mint carries the resume token in the WebTransport `CONNECT` query (`/room/new?broadcast=…&resume=…`), as every web broadcaster's room mint does (docs/44 §4.4); the relay logs only the path. That is the one place the key's token is in a URL, never one a person sees, copies or shares. On the first state the creator token goes to the tab's grant stash, the code is armed and the address becomes `#/room/<code>` by `replaceState`, as `#/call` does. Before OBS is live the button turns into the chip "Creates a room when OBS is live", and the page's poll goes on in a hidden tab until it reads live. | A dynamic room is minted from a live broadcast (docs/44 §4.4). |
| D10 | **Join on the OBS page** reads a code or a link (`parseRoomLink`), moves a link's grant to the grant stash, arms the code and opens the room. The OBS page never joins a room itself. | Joining from the page would make a second participant for the same person. |

## 4. Where it plugs in

- `features/obs/useWhipStatus.ts`: `{ whileHidden }`.
- `features/obs/obsRoom.ts`: the armed stash and `useObsKey`, which
  follows the key across tabs.
- `features/room/screen/useObsShare.ts`: phases (`off`, `no-key`,
  `waiting`, `live`, `problem`), the attach epoch, the retries, removals.
- `features/room/RoomScreen.tsx`: the OBS stream as `own`; the call bar's
  `onShareObs`, `obsNote` and `obs`; the pill; People's `obsAction`;
  disarm on Leave, on the room's end and on another share.
- `features/room/stage/CallBar.tsx`: the third Share item, the Waiting for
  OBS button and its popover.
- `features/obs/ObsRoomSection.tsx`, `ObsPage.tsx`: Show it in a room, the
  pending create, the `?for=` banner.
- `features/obs/ObsRoomStarter.tsx`, `routing.ts`, `App.tsx`: the
  `obs-room` route; `relayOverride.ts` lets it keep `?relay=`.

## 5. UI

### 5.1 In a call (canvas boards 1–3)

The Share arrow lists Share from this browser, Share from the desktop
app and **Share from OBS**, whose second line is "Your OBS key on this
server, K7Q2XM" or "Get a stream key first". Armed, the Share button
reads **Waiting for OBS** and opens a popover: "Waiting for OBS…",
"Press Start Streaming in OBS. Your stream becomes your screen in the
call the moment it’s live, and again each time you start, while this
call is open here.", **OBS page ↗** and **Cancel**. Live, it is **Stop
sharing**, named "Sharing from OBS". OBS stopping: "OBS stopped
streaming. You’re back on screen when it starts again."

### 5.2 In a room that isn't a call (canvas board 4)

The empty card and People's foot offer **…or from OBS**. Armed and not
live, a pill at the top carries the same title, line, OBS page and
Cancel, and the empty card offers nothing more. Live, the stream is the
person's own in People, whose Detach is the Stop.

### 5.3 On the OBS page (canvas boards 5, 6)

**Show it in a room** sits under "Your viewers join on" (S2, S4, S5) or
under Copy link (S3), never beside a refusal: one "Room code or link"
field with **Join**, then "or **Create a new room**", with "Made when OBS
is live." while it isn't, and "Opens the room here. Your stream joins it
each time OBS goes live, while the room stays open in this browser."

## 6. Risks

- **The room's tab must stay open.** Closed, OBS keeps streaming on its
  own code and the stream stays in the room until OBS stops, then doesn't
  come back. The copy says "while this room is open here".
- **A hidden tab's timers.** Chrome stretches the poll from 2 s to 3 s
  (§8.1), and never to a minute. Other browsers were not measured.
- **Leave while reconnecting** can send no Detach: the view disarms and
  goes, and an OBS stream attached before the drop stays in the room
  (docs/44 §4.4 keeps attachments across a session end) until OBS stops.
  The same outcome as closing the tab, accepted above.
- **Two browsers with the same key, both armed in rooms**: whichever
  attaches last moves the stream (the relay allows one room per
  broadcast). Not handled; one person, one key.

## 7. Rejected

- **The gateway joins the room itself** (the room in the WHIP URL or the
  key). The room code, or a static room's attach secret, would sit in
  OBS's Server field, which is on screen; the relay would need a room
  session with no owner, so the camera wouldn't ride it; and nobody would
  see why it failed.
- **A relay-side attachment that survives 4014.** It would reverse part
  of R78 ("Stop ends the broadcast") for one kind of publisher, and needs
  a wire change in three copies.
- **The OBS page holding the room session.** The person would be in the
  room twice (the reason R97 made the desktop app a companion, docs/100
  D18), and the page would have to stay open beside the room.
- **"Start a call" on the OBS page** (the first draft). OBS users stream;
  a call is a different product (OD3).

## 8. Verification

| Chunk | What | Acceptance |
|---|---|---|
| **OB1** | `useWhipStatus` `whileHidden`; `obsRoom.ts` | `obsRoom.test.ts`; `RoomScreen.obs.test.tsx` "keeps polling in a hidden tab"; the OBS page's existing "never while hidden" test unchanged |
| **OB2** | `useObsShare` | The `RoomScreen.obs.test.tsx` rows of §1 |
| **OB3** | The call bar and the call's room view | `RoomScreen.obs.test.tsx` "Share from OBS in a call"; the existing `RoomScreen.askCall.test.tsx` desktop-share rows unchanged |
| **OB4** | A room that isn't a call: the empty card, the pill, People | `RoomScreen.obs.test.tsx` "…or from OBS in a room that isn’t a call" |
| **OB5** | The OBS page's room section, `?for=`, the `obs-room` route | `ObsPage.test.tsx` "Show it in a room (R99)"; `ObsRoomStarter.test.tsx`; `routing.test.ts` |
| **OB6** | Docs: this file, `docs/obs-setup.md` §7, docs/83 §5.7 and §12.4, `ROADMAP.md`, `docs/README.md` | — |
| **OB7** | The owner's pass on the reference deployment: OBS into a call and into a room, Stop and Start in OBS with the room's tab behind OBS for over five minutes | — |

### 8.1 The poll in a hidden tab (measured 2026-12-11)

Chromium 1255, headed under Xvfb on the dev host, driven over raw CDP (a
Playwright page is never hidden, `docs/gotchas.md`). A page polled a
local server exactly as `useWhipStatus` does: `fetch`, then
`setTimeout(poll, 2000)` after the answer. After 20 s in front, a second
tab was opened in front of it, and it stayed hidden for 12 minutes; the
server logged every request with the page's `visibilityState`.

| Page | Polls | Mean gap | Longest gap |
|---|---|---|---|
| In front | 10 | 2009 ms | 2031 ms |
| Hidden, minute 0 | 20 | 2968 ms | 3009 ms |
| Hidden, minutes 1–4 | 80 | 3000 ms | 3012 ms |
| Hidden, minutes 5–11 (past the point where Chrome's intensive throttling starts) | 140 | 3000 ms | 3012 ms |

Hidden, Chrome runs the timer on the next whole second, so the poll
lands every 3 s. Intensive throttling (timers once a minute after five
minutes hidden) never applied: it counts chains of timers, and each
`setTimeout` here is set from a network response, not from a timer, so
the chain never grows. In the worst case the stream joins the room about
3 s after OBS goes live, plus the relay's attach. The same harness put no
other load on the tab (no room session, no audio); a real room view only
adds network work. Firefox and Safari were not measured.

### 8.2 End to end on the dev stack (2026-12-11)

`docker compose --profile whip` (the relay, the WHIP gateway) with
`gawk-whipsim -key=…` (FFmpeg 8 over WHIP) standing in for OBS, and the
built app in headless Chromium in `devroom`: "…or from OBS" armed the
room, then the sender was started and stopped three times. The stream
was in the room 325, 9 and 798 ms after the gateway first read live (the
spread is where the read fell in the app's 2 s poll), and each stop took
it out with the "OBS stopped streaming" toast. The pill showed while
armed and went once the stream was in.
