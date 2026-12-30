# R97 — Ask to join: someone in the call lets you in

**Status**: implemented 2026-12-08 (AJ0–AJ12) in one PR. AJ0's result is
§9.1. Left: AJ14, the real-machine measurement of "everything except the
browser" (D25), and AJ13, the owner's pass. Until AJ14, macOS takes §6's
fallback for a screen (Everything, with the warning): an SCK display
filter that leaves the browsers' audio out also leaves their windows out
of the picture and needs `SCShareableContent`, whose permission prompt the
system picker exists to avoid (docs/54 G8). The bundle-ID list is ready
for when AJ14 settles it. The owner decisions OD1–OD11 (§2) were all taken
on 2026-12-07; OD7 widened the scope to static rooms with cameras (D26),
which the canvas does not draw.

**Design canvas**: <https://claude.ai/artifact/21HwXLifqZFn7wDm5Qth1g>.
The canvas is private to the owner until shared from its Share menu. Its
boards mark what this milestone adds with an amber NEW tag; everything
else on them is the app as built (R91, R93), with labels taken from
`lobbyCopy.ts`, `roomCopy.ts` and `voiceCopy.ts`. The faces are
placeholders. Where this document and a board disagree, this document is
the decision.

**Scope**: an optional setting on a call (a dynamic room with cameras,
docs/95 D1), and on a static room with cameras, where the operator sets
it on the CR or the `-rooms-file` entry (D26): with it on, the room's
link no longer lets you in by itself.
You ask from the lobby, everyone in the call sees who is asking, and one
of them lets you in or declines. The relay's room registry, `/room/new`,
the peek, a new knock route, the room control protocol (`wire/room.go`,
`roompeek.go` and their TS and Rust mirrors), the `Room` CR, the web app's
lobby, call stage and People panel, and the iOS app (AJ8). No change to
the media wire, the hub, the camera or voice paths beyond a removal, the
bridge, or the desktop broadcasters beyond the wire mirror and the
desktop share (§5.11).

**The desktop share** (§5.11, D18–D25) is in this milestone because Ask
to join breaks today's "Share from the desktop app": the desktop app
joins as a participant of its own and has no pass. It changes every
call, not only those that ask: the desktop app shares **as the person who
clicked**, through a one-time ticket in the `gawk://` link, and never
joins as a second participant. *Revises docs/95 D11.*

---

## 1. Why, and what "done" means

A call's link is its only key (docs/95 §6). Anyone who sees it, in a
forwarded message, a screenshot of the invite card or the QR code on a
shared screen, walks straight into the call, hears it and is seen. Meet
and Zoom answer this with a waiting room: the link gets you to the door,
and someone inside opens it. For a call between people who know each
other that is the expected behaviour, and it is cheap because the people
inside are already looking at the screen.

This is not identity. There are still no accounts: the person inside
decides on a name and a face they cannot verify, as they would at a door.
It turns "anyone with the link" into "anyone with the link whom someone
in the call recognises".

### Milestone acceptance criteria

| Goal | Verified by |
|---|---|
| A call can be started with Ask to join on, from the start card, only where the deployment offers it | AJ5 unit tests; AJ9 e2e |
| In an Ask to join call, the room's code alone gets no roster, no names, no ticket and no broadcast ID | AJ2 and AJ3 relay tests (a byte walk of everything a knocker and a refused join receive); AJ9 e2e |
| Someone outside asks with a name, everyone inside sees them within a second, and the first Let in puts them in the call listening, with no reload | AJ3 tests; AJ6, AJ7 unit tests; AJ9 e2e on a real relay |
| Decline, no answer, cancel, the call ending and nobody inside each end a knock with their own words | AJ3 tests; AJ6 unit tests |
| Someone let in reloads or rides a pod drain without asking again | AJ2 tests (pass); AJ6 unit tests; AJ9 e2e (reload) |
| "Share from the desktop app" puts the screen in the call as the person who clicked, in calls that ask and calls that don't: one name in People, their face on their screen, no prompt | AJ10 tests; AJ12 engine integration test on a real relay |
| One screen per person: sharing from the browser stops the desktop app's share, and the desktop app's stops the browser's | AJ10 tests; AJ11 unit tests; AJ12 engine integration test |
| The creator can turn it off or on mid-call, and remove someone, who then has to ask again | AJ2, AJ4 tests; AJ7 unit tests |
| A relay that does not know Ask to join is never trusted with it: the app says the call is open instead of implying it is not | AJ5 unit tests against an older relay's behaviour |
| A static room with cameras can ask: the operator sets it, the attach secret walks in, its holders switch it and remove people, and someone let in asks again after the room empties | AJ2 and AJ4 tests (CR and rooms file); AJ9 e2e on a rooms-file room |
| Calls without the setting, and rooms without cameras, behave exactly as before | the existing room, call, peek and voice suites pass unchanged |

---

## 2. Owner decisions (taken 2026-12-07)

| # | Question | Recommendation |
|---|---|---|
| OD1 | Is "Ask before people join" ticked by default on the start card? | **No, unticked, and remembered on the device** like the diagnostics box (docs/97). A call between family members should stay one click; someone who wants it ticks it once. **Taken as recommended.** |
| OD2 | Who can let people in? | **Anyone already in the call** (who has a client that understands it). Meet lets hosts and co-hosts; gawk has no accounts and the person who started the call is often the first to leave, which would leave a call nobody can enter. Being let in by a friend is how a door works. **Taken as recommended.** |
| OD3 | Who can change the setting mid-call? | **Only the creator** (creator-token holder), both ways. Turning it off lets in everyone waiting. A guest who was let in cannot open the door for good. **Taken as recommended.** |
| OD4 | Is "Remove from call" in this milestone? | **Yes, for the creator only.** Without it a mistaken Let in can't be undone: the person keeps a pass for the room's life. Removed, they leave and must ask again. Rooms without the setting do not get Remove (docs/44's "You can't remove people who are only watching" stays true there: they would walk back in). **Taken as recommended.** |
| OD5 | Does the lobby of an Ask to join call show who is in it? | **The count only, no names.** Joining shows names; a knock is by definition someone not yet trusted. `whoIsHere` already has the count-only line ("3 people are here"). **Taken as recommended.** |
| OD6 | Is a name required to ask? | **Yes.** "Guest wants to join" gives the people inside nothing to decide on. The button is disabled until the field has a name. **Taken as recommended.** |
| OD7 | Static rooms and rooms without cameras? | **Static rooms with cameras too; rooms without cameras never ask** (owner, 2026-12-07, against the recommendation "not now"). The operator sets it on the room (the CR or the rooms file); people who joined with the room's attach secret walk in, may turn it off and on mid-call, and may remove someone (D26). |
| OD8 | The iOS app? | **In this milestone (AJ8)**, as R94 brought R91 to iOS. Without it an iPhone cannot join an Ask to join call at all (an old build gets "Room not found or refused", §5.10). **Taken as recommended.** |
| OD9 | How does "Share from the desktop app" get into the call? | **As you, with a one-time ticket in the link** (D18–D20). The desktop app opens a companion session bound to your place in the call: it never appears as a person, its screen is yours, and it needs no pass and no prompt. This puts a credential in a `gawk://` link, which docs/68 D1 and docs/69 D3 forbid; the ticket is single use, lives two minutes and can only add a screen under your name, which you see at once (D19). Alternatives: the desktop app asks to join like anyone else (you let your own share in, and it shows as a second you), or no desktop share in calls that ask. **Taken as recommended.** |
| OD10 | Can one person share from the browser and the desktop app at once? | **No: one screen per person, the newest wins, both ways** (D21). The owner asked for the browser to stop the desktop app (2026-12-07); the reverse is the recommendation. **Taken as recommended, both ways.** |
| OD11 | The desktop app's sound in a call share | **Decided by the owner (2026-12-07)**: (1) sharing a single window defaults to that app's sound; (2) sharing a whole screen defaults to everything except the browser; (3) the person can switch to all sounds if they want (D25). |

---

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **Ask to join is a setting of a room with cameras**: a call chooses it at mint (`/room/new?call=1&ask=1`) and a static room has it set by the operator (D26). Either way it is stored in the `Room` CR (`spec.askToJoin`), so a re-homed room keeps it. The creator, or in a static room an attach-secret holder, can change it mid-call with a room command (D12). A room without cameras never asks. | One room model (docs/95 D1). The CR is where `cameras` already lives (docs/93), and a setting that a pod restart forgot would open the door silently. |
| D2 | **In an Ask to join room, `CONNECT /room/{code}` needs a pass, or the creator token in a call, or the attach secret in a static room (D26).** Without one it is refused before the upgrade with 403. The refusal reuses the join route's existing gates and order; it comes after an unknown code's 404. | A participant gets a `RoomState` (broadcast IDs, the room key, tickets). The only way to keep all of that from a stranger is to never make them a participant. A pre-upgrade refusal is what every shipped client already handles (docs/44 §4.2). |
| D3 | **Knocking is its own session on its own route, `CONNECT /room/{code}/knock?name=…`**, as a peek is (docs/95 D17). The relay keeps knockers in `room.knockers`, never in `participants`, and writes `RoomKnock` records on one unidirectional stream. The knocker sends nothing; closing the session is Cancel. | Everything the room does for its people reads `participants`; a knocker in a separate set cannot leak into a roster by a missed branch. The peek's argument for a new path over a query parameter holds: an older relay answers 404 instead of joining the person. |
| D4 | **Being let in gives a pass**: 16 bytes, a 4-byte pass ID and a 12-byte truncated HMAC over the room code, the room's pass epoch (`status.passEpoch`, D26; 0 for a call) and the ID, with its own domain-separation prefix and the fleet's existing room key. The knocker joins with `pass=`; the app keeps it as a room grant (`p:`) beside the creator (`c:`) and attach (`a:`) grants. The creator token is also a pass. | Stateless like the creator token (docs/44 D8) apart from the epoch, which every pod reads from the CR beside `passesRevoked`, so it survives re-homing and works on every pod. Riding the grant hand-off gives reload and a 4002 drain for free. The desktop app does not use a pass: it shares as you (D18), and the `gawk://` link carries no grant (docs/69 D3). |
| D5 | **Who answers**: every participant whose hello asked for `RoomCapAsk` gets the waiting list and may send Admit or Decline (OD2). The first answer wins; a later one gets `CommandRejected` with a new reason, Gone. Everyone then gets `KnockAnswered` naming who answered. | Two people clicking at once must not produce two outcomes. Saying who answered stops "did anyone get that?". |
| D6 | **"Someone can answer" is told to the knocker**, as a flag on every `RoomKnock`: set while at least one participant with `RoomCapAsk` is in the room. Clear, the app says "Nobody is in the call yet" and keeps waiting. A knock never keeps a room open: the empty grace runs and ends the call as with a peek. | A knock into an empty call would otherwise look like being ignored. |
| D7 | **A knock carries a name, required by the app** (OD6), sanitized as any nickname (`MaxRoomNicknameLen`). The relay refuses an empty name with 400 before the upgrade. | The name is the only thing the people inside decide on. |
| D8 | **A knock ends after `-room-knock-timeout` (10 min)** with an expired record, as a peek closes at ten minutes. | A tab left on "Asking…" must not hold a slot, and an answer after ten minutes would surprise the person who asked. |
| D9 | **Declines are bounded per source address and room**: after a decline the same address may knock again after 30 s, and after three declines it is refused for the room's open period, a call's life or a static room's epoch (D26) (the record says "This call isn't taking requests from you"). The people inside see "asked before" on a repeat knock from an address that was declined; they never see the address. Kept on the home pod in memory, and dropped when a static room's epoch advances. | A declined person pressing Ask again in a loop is harassment with a chime. Meet does the same. The address stays on the home pod, as a call's creator address does (docs/95 §6). |
| D10 | **The relay tells participants with two new out-of-sequence events**: `KnockQueue` (0x80), the whole waiting list, a snapshot; and `KnockAnswered` (0x81), one outcome. And a third, `AskToJoin` (0x82), the setting as one bit and, per recipient, whether they are a **keeper** (D26) and may switch it and remove people, after every `RoomState` and on a change. All three only to participants that asked for `RoomCapAsk`. Two more go to one participant each: `Pass` (0x83, §5.5) and `Removed` (0x84, §5.6). | The established pattern (docs/95 D13, D16): a snapshot event a parser without the kind skips, behind a capability a client must ask for. A new `RoomState` flag bit would be rejected by every shipped parser. |
| D11 | **`RoomCapAsk = 0x08`**, with docs/93 D3's two rules: the relay sets it in `RoomState.caps` only for a hello that asked; a relay older than R97 closes the session on a hello carrying it, and the client retries once without. The cap means "this client understands Ask to join"; whether the room asks is the `AskToJoin` event. | Every shipped parser rejects 0x08 in caps; the camera bit set the precedent. Separating "understands" from "is on" lets the creator turn it on mid-call in a room that started open. |
| D12 | **Commands**: `Admit` (0x80, a knock ID; 0 = everyone waiting), `Decline` (0x81, a knock ID), `SetAskToJoin` (0x82, one flag) and `Remove` (0x83, a participant ID; in an Ask to join room only). `SetAskToJoin` and `Remove` are for a keeper (D26: the creator in a call, a participant who joined with the attach secret in a static room) and Forbidden for anyone else; `Admit` and `Decline` are for every participant with `RoomCapAsk` (D5). Turning the setting off admits everyone waiting. | One command per action, each with its own reject reasons (CODE-REVIEW.md: no catch-all). |
| D13 | **Remove** (OD4) closes the participant's room session with a new close code, **4021 `RoomRemoved`**, terminal for the room session, after a `RoomEnding`-style final record so Chrome, which never reads the close code (`docs/gotchas.md`), still knows. Their pass ID goes into `status.passesRevoked` on the CR (bounded, for the room's open period: a call's life, or until a static room's epoch advances, D26), their voice session is closed with 4015, a `CameraDenied` entry is written (docs/93 D22), and their attachments are detached. Their desktop share, if any, ends with it (D24). | Every grant they held must end together, or Remove would leave them listening or watching. The revocation list lives where `cameraDenied` already lives so a re-homed room still refuses the pass. |
| D14 | **The peek says the room asks only when the peek asked**: `RoomPeek` flags bit 1 (0x02), set only on `/room/{code}/peek?ask=1`, and in an Ask to join room the names are not sent (OD5): `names` is 0, `count` is the true count. | Every shipped peek parser rejects flags bits 1–7 (docs/95 §5.9). A peek without `ask=1` comes from an older client, which then joins, gets 403, and says the room refused it: closed, not open. |
| D15 | **The app offers the setting only where the deployment says so** (`askToJoin: true` in `config.js`, the app chart's value, as `startCalls` is), **and trusts it only after the relay confirms it**: if the creator asked and the first `RoomState` has no `RoomCapAsk`, or the `AskToJoin` event says off, the invite card says "This server doesn't support Ask to join. Anyone with the link can join." | Fail loud, never fail open in silence: an older relay ignores `ask=1` and mints an open call. The app cannot ask a relay what it allows before connecting (docs/95 D4). |
| D16 | **The people inside are told without being interrupted**: a prompt card under the header (not a modal; the call keeps running), one soft chime per new knock (not while Deafened), a badge on People, and the tab title "(1) Mikko wants to join" while the tab is hidden. With two or more waiting the prompts fold into one ("3 people want to join"), whose button opens People. With the People panel open no prompt is drawn: its Waiting section is the prompt. The prompt does not fade with the chrome (docs/95 OD7). | Someone in the middle of a shared screen must notice a knock without losing the screen. A fading prompt is a missed knock. |
| D17 | **Being let in lands you in the call exactly as Join call does today**: the lobby swaps to the room view with no reload, joined listening (docs/95 D6). | Nothing about the call itself changes. |
| D18 | **"Share from the desktop app" shares as you** (OD9). The app sends `ShareHandoff` (command 0x90); the home pod answers that participant only with `RoomEventShareHandoff` (0x90, out of sequence): a share ticket and a 16-byte claim key. The app opens `gawk://broadcast?room=…&nick=…&share=<ticket>` (and `relay=` as today) and keeps the claim key in session storage. In a room without cameras the command is `Unsupported`, and the link is built without a ticket, as today. *Revises docs/95 D11, where the desktop app joined as its own participant.* | As a second participant the desktop app shows the person twice, its screen belongs to the copy with no camera, so their face does not ride it (docs/95 CL15), and in a call that asks it has no pass. Ownership is already per participant (`ownerPID`, docs/93 D4), so binding the share to the person who clicked fixes all three. |
| D19 | **The share ticket** has the camera ticket's shape (docs/93 D7): room, participant ID, nonce, home epoch and a **120 s** expiry, HMAC'd under a key derived from `-resume-token-key` with its own label. It is single use, with the nonce consumed on the home pod. It authorises only a companion session for that participant (D20). It does not authorise publishing: the desktop app still publishes with its server's publish secret where one is set. *Narrows docs/68 D1 and docs/69 D3 ("no secrets, ever") for this one parameter.* | A link gets copied and can land in OS logs, so what it carries must be worthless soon after the click. Two minutes covers a cold app start and docs/68 D5's add-server prompt. If a leaked ticket is used first, it puts a screen in the call under that person's name; they see it at once and can stop it (D22). It never lets anyone see or hear the call. |
| D20 | **The desktop app joins as a companion, not a participant**: `CONNECT /room/{code}?share=<ticket>`. The ticket passes the Ask to join gate (D2). The relay adds no participant: no `ParticipantJoined`, no count, no voice, no camera and no knock events. Its `RoomState` names the owner as `yourID`. Its Attach is owned by the owner, and the attachment carries the owner's nickname as its label, whatever the desktop app's own name is. The first record after the state is `RoomEventCompanionKey` (0x91, out of sequence): a 16-byte key for reconnecting with `?companion=`, valid while the binding stands, so a 4002 drain or a network blip needs no new link. | The stream-owner list says the owner, so the layout puts their camera on their screen, and People shows one person who is sharing. Nothing on the stage changes. A relay before R97 ignores `share=` and joins the desktop app as today; no companion key arrives, and the engine carries on as it does today. |
| D21 | **One screen per person; the newest wins** (OD10). When the owner or their companion attaches, the relay ends that person's other share. A browser share while the desktop app shares: the relay sends the companion `RoomEventShareEnded` (0x92, a reason byte), detaches its broadcast and closes it with **4022 `RoomShareEnded`**, which is terminal (no reconnect). The desktop app then ends its broadcast. A desktop share while the browser shares: the relay detaches the browser's broadcast and sends the owner `RoomEventShareEnded` (reason "moved to the desktop app"); the app ends its capture as Stop sharing does. | Only the relay can reach the desktop app, and the browser may be the side that hung. Both sides must also end their broadcasts, not only detach them, because a detached stream keeps running on its own code (docs/44 D1). |
| D22 | **The person controls the desktop share from the call too.** While their companion shares, the call bar's button reads Stop sharing, with "Sharing from the desktop app" as its tooltip and accessible name. Stop sharing sends Detach for the companion's broadcast (it is the owner's, so the relay accepts it); the relay then ends the companion with reason "stopped from the call". Leave detaches first, as it already does (docs/95 CL7). The desktop app's own Stop works as today, and the button goes back to Share screen. | Someone in a call looks at the call, not at the desktop app, and a share they did not start (D19) must be stoppable where they are. |
| D23 | **A companion outlives its owner's reload for 30 s.** When the owner's control session ends, a grace starts. The app rejoins and sends `ClaimShare` (command 0x91) with the claim key; the relay rebinds the attachment's owner and the companion to the new participant ID and sends the companion a fresh `RoomState`. With no claim inside the grace, the companion ends with reason "you left the call". | A camera has no grace (docs/93 D6) because the app restarts it by itself; a desktop share would need another click and another app launch. The relay cannot tell a reload from a leave, so the claim key is the proof. |
| D24 | **Remove ends the companion too** (reason "removed"), with the rest of D13. A second "Share from the desktop app" replaces the first companion (reason "replaced"). | A removed person must lose every way in. One companion per person follows from D21. |
| D25 | **A call share's sound follows what you share, and you can change it** (OD11). This applies only in a companion share (`share=`); an ordinary broadcast keeps today's rules. **A window** defaults to **the shared app's sound**, and every label names that app, never "this app", which reads as gawk itself: process loopback on Windows (as today), the window's app filter on macOS (as today), and on Linux the "Whose audio?" sheet as today, because the portal doesn't say whose window it is (docs/58 D9). **A whole screen** defaults to **Everything except the browser**: on Windows, process loopback in exclude mode (`PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE`) on the root process of the browser that is playing audio, found through the render endpoint's audio sessions; on macOS, the display filter that already leaves out our own audio (`sck.rs`) also excludes the running browsers by bundle ID; on Linux, the PipeWire graph links every app playing audio except browsers (by `application.process.binary`), with per-app capture's tee (`pwgraph.rs`). **The Sound row's Change** opens "Whose audio?" on every platform in a call share, with **<App> only** ("Rocket League only", "Sound from the window you share"; "Shared window only" when the name is unknown; only for a window), **Everything except the browser**, **Everything** ("Includes the call: people will hear themselves twice") and **No audio**. The choice is made on the ready screen before Start; while live, the same sheet switches only the audio lane, as Windows' "Share all sound instead" does today. It is not remembered: every share starts from the default for what was picked. | "This app's sound" reads as gawk's own sound (owner, 2026-12-07); the app's name says which app. The call's voices come from the browser, and the desktop app can't tell which tab is the call, so the screen default leaves out the whole browser (a video in another tab too). Everything stays one click away for the person who wants it. Windows' exclude mode takes one process tree, so with two browsers playing, the sheet says the other one is still heard. Each exclusion mechanism has to be measured first (AJ14), not assumed. |
| D26 | **Static rooms with cameras can ask** (OD7). The operator sets `spec.askToJoin` on the room's CR, or `askToJoin: true` on its `-rooms-file` entry; a room whose cameras are off ignores it, as `ask=1` is ignored on a mint without cameras. **The room's attach secret counts as a pass**: someone who joins with it walks in (the join gate, §5.5). The people who may send `SetAskToJoin` and `Remove` are the room's **keepers**: the creator in a call, and in a static room whoever joined with its attach secret. The relay tells each participant whether they are one (`AskToJoin` bit 1), because the app cannot work it out: `ATTACH_OK` is set for everyone in a room without an attach secret (docs/93 D24). A static room with no attach secret has no keepers, so only the operator opens or closes the door there. A mid-call `SetAskToJoin` writes `status.askToJoin` on the CR (or the rooms-file room's memory) as an override that holds until the epoch advances (below), or until the operator changes `spec.askToJoin` (or the rooms-file entry, on reload). An operator edit wins: it clears the override and applies at once, sending `AskToJoin` to everyone, as a live change to a static room's cameras does; the operator's `spec` applies again after that. **A pass is bound to the room's open period**: the HMAC covers `status.passEpoch` (§5.5), a counter on the CR. **When the open period ends is read from a heartbeat, not a timer**: a new field, `status.lastOccupied`, which the home pod writes in every lease renewal (`RenewInterval`, 5 s) while the room has a participant, and in the join that takes an empty room to one participant. The existing `status.emptySince` is not used: it is dynamic-only, best-effort on clear, and `Claim` re-stamps it on adoption (`rooms/rooms.go`, `internal/roomcluster/store.go`). **The epoch becomes due to advance when the room has no participant and `lastOccupied` (or, if it was never set, the lease's `renewedAt` as it was before this home claimed the room) is older than `-room-empty-grace` (60 s) plus the lease duration (15 s). Once due, it stays due until the advance lands.** The home runs the check on every join, whatever it presents (creator token, attach secret or pass), under the room's lock and before the participant is added to the roster, and it runs it inside `Claim`'s own `updateStatus` when it adopts a static Ask to join room, reading the pre-claim lease. If the advance is due it writes it first: one CR write that increments `passEpoch`, clears `passesRevoked`, the `status.askToJoin` override and the decline state (D9), and stamps `lastOccupied` now: the new period starts with the advance, or an empty room would be due again at once. Every status write in the store already carries the `resourceVersion` of its `Get`, the lease's own CAS, and `patchStatus` re-runs its function from a fresh `Get` on a conflict, so the due-check runs inside that function against the fresh `lastOccupied` on every attempt. A conflict alone cancels nothing. Only a join that filled the room before the due time cancels an advance; after the due time, `lastOccupied` is not refreshed until the advance lands. `renewOnce` learns whether the room is occupied through a new seam beside `OnRoomEmpty` (`Options.Occupied(code)`, from the registry). So the advance needs no surviving timer: a home that drains or crashes during the grace, or crashes with people inside and nobody returns, leaves a `lastOccupied` that ages, and the next home advances before it accepts any pass. A populated room keeps its heartbeat fresh, so a drain mid-call never advances it, and a renewal that failed heals at the next one. A lone participant's reload inside the grace keeps the pass. **The home pod's verdict is the gate**: a join that reaches another pod is proxied home (docs/44 D6), and that pod answers the client's CONNECT only after the home has checked the pass against its own epoch, revoked list and state, as the room proxy already passes the home's pre-upgrade status through (`internal/transport/roomcluster.go`; `CheckJoin` gains the pass on the public route and on `/internal/room`). A non-home pod's stale CR copy can never admit an old pass. **The advance fails closed**: while it is due and its write has not landed, the home accepts no pass (the creator token and the attach secret still join), treats the override as cleared, so the operator's `spec` applies and a keeper's "don't ask" from the last period can't open the door, and retries the write in the background with backoff, as `DenyCameraViewer`'s write is retried, because with people back in the room no later empty-room join would retry it. **Accepted**: a home cut off from the API server while keeping its clients for longer than the grace stops its heartbeat; if another pod adopts the room, it advances the epoch, and the people let in ask again after the 4002. That is rare and safe, and it is the lease's existing split-brain behaviour. A rooms-file room has no CR: its epoch, `lastOccupied` and override live in memory, the epoch starting at a random value when the process starts, and the same due-check advances it; a restart ends every session anyway. A call never advances its epoch: when that grace fires a call ends, so its passes carry 0. Someone let in once asks again next time. | A static room has no creator, and its attach secret is already the operator's answer to "who belongs here" (docs/93 D24). A static room lives for months; a pass for its whole life would turn one Let in into a permanent key, and a revocation list kept for its whole life would grow without bound. |

---

## 4. Where it plugs into the existing code (grounded)

- **Mint and setting**: `handleRoomNew` (`gawk-server/internal/transport/room.go`),
  `Registry.MintCall` (`internal/roomsrv/registry.go`); the CR types in
  the public `gawk-server/rooms` package (`RoomSpec.Cameras` is the
  model for `AskToJoin`; `RoomStatus.CameraDenied` for `PassesRevoked`).
  `rooms` is public and consumed by `gawk-admin`, so the CR change needs a
  `gawk-admin`-scoped commit in the same PR (`CONTRIBUTING.md`).
- **Join gate and pass**: the join handler in `internal/transport/room.go`
  beside the creator-token and attach-secret checks; the creator token's
  HMAC construction is the model for the pass.
- **Knock route**: `internal/roomsrv/peek.go` and its transport handler are
  the model (a session with one outgoing stream, its own caps, its own
  cluster proxy route).
- **Wire**: `gawk-server/wire/room.go` (caps, events, commands, reject
  reasons), `roompeek.go` (the flag), a new `roomknock.go`; close code in
  `wire.go`'s numbering comment; mirrors in `gawk-app/src/transport/wire.ts`
  and `gawk-broadcast-desktop/crates/wire`, golden vectors in all three.
- **Knobs**: `internal/config/config.go`, `roomOptions` in
  `internal/serve/options.go` (`TestRoomOptionsCarryAllKnobs`), the
  sanitized config, `gawk_limit`, `gawk-server/docs/flags.md`, the chart.
- **App**: `features/room/lobby/` (`CallGate.tsx`, `CallLobby.tsx`,
  `CallStart.tsx`, `useRoomPeek.ts`, `lobbyCopy.ts`), `grantHandoff.ts`,
  `transport/room-session.ts`, `RoomScreen.tsx`, `RoomPanel.tsx`,
  `stage/CallBar.tsx` (the People badge on a phone), `config.ts`.
- **iOS**: the shared engine's room session and peek (docs/98 D25), the
  lobby and People views.
- **Desktop share**: attachment ownership is `ownerPID` in
  `internal/roomsrv/registry.go` (`attachLocked`, `Participant.attach`),
  exposed as stream owners in `camera.go`; the camera ticket in
  `internal/roomsrv/camera.go` is the model for the share ticket. App:
  `lib/desktopLink.ts` (`buildDesktopBroadcastLink`), the Share split in
  `stage/CallBar.tsx`, `useRoomScreenShare.ts`. Desktop: `engine/src/link.rs`
  (the `broadcast` path's allowed parameters), `engine/src/room.rs`
  (`room_url`, the attach latch).
- **Paths move with R95.** R95 (docs/99) moves the shared Rust crates
  (`wire`, `engine`, `capture`, `audio`) into `gawk-rust-core`. If it lands
  first, the desktop paths above live there, and its release coupling
  replaces the `gawk-ios` commit this doc asks for.

---

## 5. Design

### 5.1 The setting (AJ2, AJ5)

Mint: `/room/new?call=1&ask=1`. The relay sets `spec.askToJoin: true` on
the CR (in memory without cluster mode) and the room asks from its first
instant: no join can precede it, because the code is not known to anyone
before the mint answers.

Mid-call: `SetAskToJoin` from a keeper (D26: the creator in a call, an
attach-secret holder in a static room). Turning it on affects the next
join; nobody inside is asked anything. Turning it off admits everyone
waiting (each gets a pass, as if let in) and the `AskToJoin` event goes
out. A participant who is not a keeper gets `CommandRejected` Forbidden.

The start card (board 1) gains one box under the name field, "Ask before
people join", with the line "Someone already in the call lets each new
person in. Without it, anyone with the link walks straight in." It is
drawn only with `askToJoin` in `config.js`, unticked by default (OD1) and
remembered on the device (`gawk:call-ask`).

A static room with cameras (D26): the operator's `spec.askToJoin` (or
the rooms-file entry) turns it on. Joining with the attach secret walks
in; a code-only join is the knock, exactly as in a call. Participants
holding the attach secret are its keepers and see the keepers' switch and Remove; nobody
else in a static room does.

### 5.2 The peek (AJ2)

`CONNECT /room/{code}/peek?ask=1`: in an Ask to join room the record's
flags bit 1 is set and `names` is 0 (D14). Without `ask=1` the bit is
never set, and the names are still left out, because the room asks
whatever the client understands. The lobby (board 3) shows:

- the count line, through `whoIsHere` with no names;
- one line, "Someone in the call lets you in. They see the name you give.";
- the name field with its hint ending "A name is needed to ask." in place
  of the guest sentence;
- one button, **Ask to join**, disabled while the name is empty.

### 5.3 The knock (AJ3, AJ6)

`CONNECT /room/{code}/knock?name=<nick>`. Gates, before the upgrade, in
the join route's order: drain (503), rate limit (429), IP ban (451), no
registry (404), `-room-max-knocks-per-ip` (429), an unknown code (404,
the join route's answer and bucket), a room that does not ask (409: the
app then joins as normal), the address's decline state (403 while it is
refused for the room, D9), an empty name (400), `-room-max-knocks`
(429), the Origin allow-list (403).

The relay opens one unidirectional stream and writes `RoomKnock`
records, each a whole snapshot:

```
byte 0    0x01   wire version
byte 1    0x21   RoomKnock
byte 2    state  0 waiting, 1 admitted, 2 declined, 3 expired,
                 4 room ended, 5 refused (D9); any other value is malformed
byte 3    flags  bit 0 (0x01) someone in the room can answer (D6);
                 bits 1-7 must be 0
then, admitted only:  uint8 16 + the pass (D4)
then, declined only:  uint16 BE seconds until the address may ask again
                      (0: not in this room again)
```

Waiting records go out on a change of the flag, at most one per 250 ms;
every other state is the session's last record and the relay closes the
session a settle later. The largest record is 21 bytes.

In the app (boards 4–6), the lobby's form becomes "Asking to be let in…",
the count line ("You join as soon as one of them lets you in"), "They see
you as Mikko", Cancel, and "Keep this page open. The request ends after
10 minutes without an answer." On admitted the pass is stashed as a `p:`
grant and the room view mounts with it, as Join call mounts it today. The
other states each have a card: "You weren't let in" (Ask again after the
cooldown, counted down), "Nobody answered" (Ask again), "Nobody is in the
call yet" (still waiting), "This call has ended" (today's card), and "This
call isn't taking requests from you". No card names who declined.

A 4002 on the knock (drain, re-homing) knocks again once, silently; the
people inside see the same person arrive again in the queue.

### 5.4 The people inside (AJ3, AJ7)

Events, out of sequence, to participants with `RoomCapAsk` only (D10).
The 0x80–0x8F range is allocated to admission:

```
0x80 KnockQueue     uint8 count (0..32), then count ×
                      uint16 knockID (non-zero, ascending),
                      uint8 flags (bit 0: this address was declined before
                                   in this room; bits 1-7 must be 0),
                      uint16 BE seconds waited,
                      uint8 nickLen + nickname (1..32 bytes)
0x81 KnockAnswered  uint16 knockID, uint8 outcome (1 let in, 2 declined,
                      3 cancelled, 4 expired), uint16 by (participant ID,
                      0 for cancelled and expired)
0x82 AskToJoin      uint8 flags: bit 0 the room asks; bit 1 you are a
                    keeper (D26); bits 2-7 must be 0
0x83 Pass           uint8 16 + the pass (to one participant, §5.5)
0x84 Removed        no payload (to the removed participant, §5.6)
```

`KnockQueue` follows every `RoomState` while not empty (a `RoomState`
clears what a client holds) and goes out on every change, coalesced to
one per 250 ms. `AskToJoin` follows every `RoomState` in a room with
cameras, after the camera roster, and on a change.

Commands (D12): `Admit` 0x80 `uint16 knockID` (0 = everyone waiting),
`Decline` 0x81 `uint16 knockID`, `SetAskToJoin` 0x82 `uint8 flags`,
`Remove` 0x83 `uint16 participantID`. New reject reason `RoomRejectGone =
8`: the knock was already answered, cancelled or expired, or the
participant has left.

The app (boards 7–9):

- **The prompt**, under the header on the right (on a phone, full width
  under the header): the knocker's initial, "Mikko wants to join", "Anyone
  here can let them in", **Decline** and **Let in**. Two or more fold into
  "3 people want to join" with **See who**, which opens People.
- **People** gains a **Waiting · N** section above People when anyone
  waits, oldest first, each row with the time waited, "asked before" when
  the flag is set, a Decline icon button and **Let in**, and **Let
  everyone in** in the section's head. Under the list, for a few seconds
  after an answer: "Kimmo let Sanna in." / "Kimmo declined Pekka."
- **The setting**, for keepers only (the creator in a call, attach-secret
  holders in a static room, D26), at the top of People: an "Ask to join"
  switch with "New people ask first, and anyone in the call can let them
  in. Only you can change this. Turning it off lets in everyone waiting."
  In a static room the line ends "Only people with the room's secret can
  change this." instead. Others see nothing (the lobby already told them).
- **Remove from call**, for keepers only, in a person's row menu in an
  Ask to join room: "They leave, and the link alone doesn't bring them
  back: they have to ask again." The removed person sees "You were
  removed from the call" with **Ask to join**.
- **The chime**: one short tone through the room's audio context when a
  knock ID first appears, not while Deafened, never repeated for the same
  knock.

### 5.5 The pass and the join gate (AJ2)

`pass = passID (uint32 BE) ‖ HMAC-SHA256(key, "gawk-room-pass\x00" ‖ code
‖ epoch (uint32 BE) ‖ passID)[:12]`, hex in the query, where `epoch` is
the room's `status.passEpoch` (D26; 0 for a call, which never advances
it). The pass ID is the home pod's counter
for the room, seeded from the CR's generation so a re-homed room never
reissues an ID. A pass verifies on any pod (the key is the fleet's
creator-token key), but the verdict that counts is the home pod's
(D26): a pod that is not the home proxies the join and answers the
CONNECT with the home's verdict. A pass fails if its ID is in
`status.passesRevoked`, if it was made in an earlier epoch, or while the
home is failing to write a due epoch advance (D26).

The join gate in an Ask to join room: in a call the creator token, in a
static room its attach secret (D26), else a valid pass for the current
epoch, else 403. In a room that does not ask, a pass is ignored, as an attach
secret is where none is needed. Turning the setting on mid-call does not
disturb anyone inside: their sessions are already joined, and a reload
needs a pass they do not have, so **every participant present when the
setting turns on is given a pass** in a new out-of-sequence event,
`RoomEventPass` (0x83, uint8 16 + pass), which the app stashes as a grant.
A participant joining a room that asks always gets one in the same way.

### 5.6 Remove (AJ4)

As D13. In order: write the revocation to the CR (fail closed: no write,
no removal, `CommandRejected` Unavailable), the final record
`RoomEventRemoved` (0x84, no payload) to the removed participant, close
its room session with 4021, close its voice session with 4015, write the
`CameraDenied` entry, detach its attachments with a new detach reason,
`RoomDetachReasonRemoved`. Its screen shares keep running on their own
codes (docs/44 D1), so someone who knew a share's code can still watch it
directly; §6 says so.

### 5.7 Cluster mode and PoPs (AJ3)

A knock on a pod that is not the home is piped to it,
`CONNECT /internal/room/{code}/knock?gen=` with the cluster PSK, records
copied as bytes, as the peek's proxy is (docs/95 §5.9). A knock adopts
nothing: a room no pod holds answers 404, and the app joins, which adopts
and then refuses without a pass (403). Commands and events travel on the
existing `/internal/room/` pipe untouched. A re-homed room closes its
knocks with 4002; the knock queue is not carried over and the app knocks
again (§5.3). A linked PoP answers 404 for a room it sends home, as for a
peek.

### 5.8 Knobs (AJ2, AJ3)

| Flag | Env | Default | Chart value |
|---|---|---|---|
| `-room-max-knocks` | `GAWK_ROOM_MAX_KNOCKS` | `10` (at most 32) | `rooms.knocks.maxPerRoom` |
| `-room-max-knocks-per-ip` | `GAWK_ROOM_MAX_KNOCKS_PER_IP` | `4` | `rooms.knocks.maxPerIP` |
| `-room-knock-timeout` | `GAWK_ROOM_KNOCK_TIMEOUT` | `10m` | `rooms.knocks.timeout` |

No on/off switch: a relay with `-room-calls` serves Ask to join, and the
app offers it only with `askToJoin` in `config.js` (D15). The decline
cooldown (30 s) and limit (3) are constants. All three knobs go through
`roomOptions`, the sanitized config and `gawk_limit`.

### 5.9 Observability

`/statusz` home row: `askToJoin`, `knocks` (a number). Metrics:
`gawk_room_knocks_total{outcome}` (let_in, declined, cancelled, expired,
ended, refused) and `gawk_room_removals_total`. No event on the bus and no
webhook for a knock or a removal: they would carry names. A knock's name
is never logged; a knock's log line carries the room's HMAC key, as every
room line does.

### 5.10 Clients that do not know Ask to join

| Client | In an Ask to join call |
|---|---|
| A web bundle before R97 | Peeks without `ask=1`, sees a call with no names, shows Join call, joins, gets 403 before the upgrade, shows "Room not found or refused". Closed, not open. |
| The iOS app before AJ8 | The same through the shared engine. |
| The desktop broadcasters | From AJ12, "Share from the desktop app" is a companion (D20) and passes the gate on its ticket. A build before AJ12 drops `share=` with a note (docs/68 D1) and joins as its own participant: in a call that asks it gets 403 and shows "Room not found or refused"; in a call that doesn't, it behaves as today (a second you). They never ask for `RoomCapAsk`, so they never answer a knock. |
| A participant without `RoomCapAsk` | Does not count as someone who can answer (D6) and is sent none of the events. |

### 5.11 Sharing from the desktop app (AJ10–AJ12)

```
browser (Aino, participant 4)      relay (home pod)            desktop app
  RoomCommand ShareHandoff  ───▶
                            ◀───  RoomEvent ShareHandoff
                                  (ticket, claim key)
  gawk://broadcast?room=K7XQ2P&nick=Aino&share=<ticket>  ─────────────▶
                                       ◀─── CONNECT /room/K7XQ2P?share=<ticket>
                                       ───▶ RoomState (yourID 4), CompanionKey
                                       ◀─── publish as today, Attach (owner 4)
  CameraRosterUpdated: stream owners [<id> → 4]   (Aino's face rides it)
  … Aino presses Share screen → Share from this browser …
  RoomCommand Attach        ───▶   ───▶ RoomEvent ShareEnded(shared from
                                        the browser), close 4022;
                                        the desktop app ends its broadcast
```

Wire, all out of sequence and sent only to the participant or companion
concerned:

```
RoomCommand ShareHandoff = 0x90   (no payload)
RoomCommand ClaimShare   = 0x91   claim key (16)
RoomEvent   ShareHandoff = 0x90   uint8 ticketLen + ticket, claim key (16)
RoomEvent   CompanionKey = 0x91   key (16)
RoomEvent   ShareEnded   = 0x92   uint8 reason: 1 shared from the browser,
                                  2 stopped from the call, 3 you left the call,
                                  4 removed, 5 replaced, 6 moved to the desktop app
CloseCode   RoomShareEnded = 4022 (companion session; terminal)
```

The ticket goes in the link only. The app never stores it, and the desktop
app never saves it to recents, its config or a log, and presents it only to
the server the link names (docs/68 D5a). Companion sessions are
counted on `/statusz` (`companions`) and in a metric; they are not
participants, so the room's count, the peek and the bus are unchanged.

---

## 6. Risks and prohibitions

- **It is a door, not identity.** The person inside lets in a name they
  cannot verify. The app never says "verified" or "only invited people".
- **Knock names are attacker-chosen text shown to everyone inside**, as
  nicknames already are. Sanitized the same way; bounded by the knock caps
  and the decline limit. A knock spam from many addresses is bounded by
  `-room-max-knocks` per room and the connection rate limiter.
- **The address of a knocker stays on the home pod**, in memory, for the
  decline state; never in a record, event, log line with the code, the
  CR, `/statusz` or telemetry (CLAUDE.md: no event carries a publisher
  IP; a knocker's address is treated the same).
- **A pass is a credential.** Never logged, never in `/statusz`, an event
  or telemetry; the grant hand-off strips it from the URL as it does the
  creator token.
- **Remove does not reach a screen share's own code.** A removed person who
  noted a shared screen's broadcast code can still watch it directly
  (docs/44 D1). The removal ends their room, voice and camera access.
- **A peek still shows the count** to anyone holding the code (OD5).
- **A share ticket is a credential in a link** (D19, OD9). It is single
  use, lives two minutes, and can do one thing: add a screen under the
  name of the person who made it, who sees it and can stop it. It is
  never logged, stored or shown, on either side.
- **A desktop share's Everything repeats the call** (D25). It is never
  the default in a call share, and its row says so. Where AJ14 finds a
  platform can't leave the browser out, that platform's screen default
  falls back to Everything with the same warning shown in the Sound row.
- **An older relay mints an open call** when asked for `ask=1`. D15 makes
  the app say so; it must never be relaxed to "probably fine".

---

## 7. Out of scope

- Ask to join for rooms without cameras, static or not (OD7).
- A switch for Ask to join in the `gawk-admin` portal: the operator edits
  the CR or the rooms file (D26).
- A per-person "Only the creator lets people in" setting (OD2's
  alternative).
- Browser notifications (the Notifications API) for a knock in a hidden
  tab; the title and the chime cover it.
- Remove in rooms that do not ask.
- Carrying the knock queue across a re-homing.
- Desktop broadcasters answering a knock.

---

## 8. Rejected

- **Holding the knocker on the join route as a participant with a
  "waiting" flag.** Every room path reads `participants`; one missed
  branch sends a stranger the broadcast IDs. A separate set on a separate
  route cannot.
- **A query parameter on the join route (`?knock=1`).** An older relay
  ignores it and joins the person (docs/95 D17's argument).
- **A flag bit in `RoomState` for the setting.** Every shipped parser
  rejects it; an event kind is skipped (D10).
- **A pass kept only in home-pod memory.** Lost on re-homing, so a drain
  would turn every participant into a knocker.
- **Letting the room's empty grace wait for a knocker.** A knock is not
  presence; a link alone must not keep a call alive (docs/95 §5.9).
- **The desktop app asking to join** (OD9's first alternative). You would
  let your own screen in, and it would still show as a second you, with
  your face beside it instead of on it.
- **A pass in the `gawk://` link.** A pass is a lasting entry to the call
  and survives a reload; a link must not carry that. The share ticket
  is single use and cannot be used to see or hear anything.
- **Telling the knocker who declined.** It invites an argument with a
  name, and the people inside did not agree to be named.

---

## 9. Chunks

| Chunk | What | Acceptance criteria |
|---|---|---|
| **AJ0** | Spike, headless Chromium against a real relay: a knock-shaped session held idle for 10 min with `-keepalive-period`, in a visible and a hidden tab; a record written to it at minute 9 is read in both, and the time from write to the page's handler | Written up in this doc before AJ3 starts. If a hidden tab misses the record or it arrives later than 2 s, D8 and §5.3 are revised first |
| **AJ1** | Wire, Go, TS and Rust: `RoomCapAsk`, `RoomPeek` flag bit 1, `TypeRoomKnock` 0x21, events 0x80–0x84, commands 0x80–0x83, `RoomRejectGone`, `RoomDetachReasonRemoved`, close code 4021, `RoomPassSize`; the `gawk-ios` commit | Golden vectors byte-identical in the three copies for each new record and event; reserved bits, an unknown state, a zero or descending knock ID, more than 32 entries, an empty name, a pass of the wrong length, `AskToJoin` with bits 2-7 set and a trailing byte are refused; a parser without the kinds skips them; `wire.go`'s numbering comment names 4021 |
| **AJ2** | Relay: `ask=1` on the call mint, `spec.askToJoin`, `SetAskToJoin`, the `AskToJoin` event, the peek flag and names rule, the pass (mint, verify, revoked list), the join gate, `RoomEventPass`, the `gawk-admin` commit for the CR | A call minted with `ask=1` asks from its first state and a re-homed one still does; a join without a pass or the creator token is 403 before the upgrade and constructs nothing, and a byte walk of everything sent to it finds no ID, key, token or ticket; a pass from another room, a revoked pass and a tampered pass are 403; a pass verifies on another pod; the peek sets the flag only with `ask=1` and never sends names in an Ask to join room; `SetAskToJoin` from a non-creator is Forbidden; turning it on gives every participant a pass, turning it off admits everyone waiting; a room without cameras ignores `ask=1`; static rooms (D26): `spec.askToJoin` and the rooms-file `askToJoin` make a camera room ask and are ignored without cameras, the attach secret joins without a pass, `SetAskToJoin` from an attach-secret holder writes the `status` override and from anyone else is Forbidden, a static room without an attach secret refuses it from everyone, the home writes `status.lastOccupied` in every lease renewal while the room has a participant (`renewOnce` learns that through the new `Options.Occupied` seam) and in the join that fills an empty room, and `Claim` never writes it except to start the period of an advance it makes; with no participant and `lastOccupied` (or the pre-claim lease's `renewedAt`) older than the grace plus the lease duration, the advance is due and stays due until it lands; every join kind (creator token, attach secret, pass) runs the check under the room's lock before the roster add, and `Claim` runs it in its own write for a static Ask to join room; the advance increments `passEpoch` and clears `passesRevoked`, the override and the decline state in one write whose function re-runs the due-check after a conflict; a join that filled the room before the due time cancels it and one after does not; a keeper with the attach secret who is first into a room empty for longer than the grace leaves every old-period pass 403; the same with the advance write failing: the keeper joins, old passes stay 403, and the background retry lands the advance; adoption after a crash with `lastOccupied` unset and a stale lease refuses an old-period pass; a reload inside the grace keeps the pass; no pass is accepted, and the override counts as cleared, while a due advance's write is failing; a pass from the previous open period is 403 on every pod, also after a drain or a crash during the grace, after a crash while populated with nobody returning until days later, and after a rooms-file relay restarts or its in-memory epoch advances after the grace; a populated room whose clear or renewal failed once and whose home then drains keeps every present participant's pass valid; an old-period pass presented to a non-home pod while the home's advance write is failing, or while that pod's CR copy is stale, is 403; the `rooms` CR change (`passEpoch`, `lastOccupied`, `passesRevoked`, the override, with their `rooms.go` comments) and its `gawk-admin` display (`adminapi.go`) land in this chunk's `gawk-admin` commit; an operator edit of `spec.askToJoin` or the rooms-file entry during an override clears it and reaches every participant; the decline state resets with the epoch; `AskToJoin` carries the keeper bit for the creator of a call, for an attach-secret holder of a static room and for nobody else, also in a static room without an attach secret; `TestRoomOptionsCarryAllKnobs` |
| **AJ3** | Relay: the knock route, its gates and bounds, `KnockQueue`, `KnockAnswered`, `Admit`, `Decline`, the decline state, the timeout, the cluster proxy and PoP behaviour, metrics and `/statusz` | Each gate answers its status in order; a knocker is in no roster, count, event or bus message, and a full room can still be knocked on; the queue reaches every participant with the cap within 250 ms and none without it; Admit gives the pass and closes the knock, and a second answer is Gone; Admit 0 admits everyone; Decline sends the cooldown, a knock inside it is 403, the third decline refuses the address for the room and a different address still knocks; the "can answer" flag follows the first and last capable participant; a knock expires at the timeout; the room ending sends the ended record; the empty grace fires with a knocker waiting; cluster: a knock on another pod reaches the home's queue and its answer comes back; a room no pod holds is 404 and not adopted; a re-homed room closes knocks with 4002; a PoP answers 404 for a room it sends home; the knock name never appears in a log line (source-walk test) |
| **AJ4** | Relay: `Remove` | A keeper only (D26; Forbidden otherwise) and only in an Ask to join room (Unsupported otherwise); the CR write precedes everything and a failed write removes nobody; the removed participant gets `RoomEventRemoved` then 4021, its voice session 4015, a `CameraDenied` entry and its attachments detached with the new reason; its pass is refused afterwards on every pod, also after re-homing; it can knock again |
| **AJ5** | App: `askToJoin` in `config.js` and the chart, the start card's box, `gawk:call-ask`, `ask=1` on the mint, the confirmation check (D15) | The box is absent without `askToJoin`; unticked by default and remembered; ticked, the mint URL carries `ask=1`; a first `RoomState` without `RoomCapAsk`, or `AskToJoin` off, after asking shows the "doesn't support" line on the invite card; with both, the invite card reads "People with the link ask to join. Anyone in the call can let them in." |
| **AJ6** | App: the lobby with the flag (count only, the line, the required name, Ask to join), the waiting page, the five outcome cards, the `p:` grant, the swap to the room view, the silent re-knock on 4002 | The lobby peeks with `ask=1`; in an Ask to join call no name is drawn and Ask to join is disabled while the name is empty; Ask to join opens the knock and constructs no room session; admitted stashes the grant and mounts the room view once, joined listening, with no `getUserMedia`; each state shows its card and words (`lobbyCopy.test.ts`); Cancel closes the knock; the countdown enables Ask again; a reload of a let-in tab joins with the grant and does not peek; a 4002 knocks once more without a visible change |
| **AJ7** | App: the prompt, the fold, the chime, the hidden-tab title, the badge, the Waiting section, Let everyone in, the answer line, the creator's switch, Remove | A knock shows the prompt within one event and plays the chime once (not while Deafened); two fold into one prompt; the prompt is not drawn with People open and does not get the hidden class when the chrome fades; Let in and Decline send the commands with the knock ID; Gone removes the prompt quietly; the answer line names who answered; the switch and Remove are drawn exactly when the latest `AskToJoin` has the keeper bit: for the creator of a call, for an attach-secret holder of a static room, and for nobody in a static room without an attach secret; the switch sends `SetAskToJoin`, its line names the secret in a static room, and Remove is in the row menu in an Ask to join room only and asks before it sends; the removed person sees their card; a room without the setting renders exactly as before (its tests untouched) |
| **AJ8** | iOS: the engine's knock session, peek flag and pass grant; the lobby, waiting and outcome screens; the prompt and Waiting list in the call; the keepers' switch and Remove (D26); drawn in Liquid Glass | The engine tests mirror AJ6's and AJ7's protocol cases, the keeper bit included; the app asks, waits, is let in and lands in the call listening, and lets a web knocker in, against a real relay in CI; the switch and Remove are drawn for a keeper only, in a call and in a static room |
| **AJ9** | e2e and docs: `e2e/ask-to-join.mjs` on a real relay with two browsers; `docs/gotchas.md`, `docs/self-hosting.md` (the chart value), `docs/95` and `docs/44` notes, `flags.md` | The script starts an Ask to join call, a second browser knocks, the first sees the prompt and lets it in, the second is in voice listening; a third knocks and is declined; the creator removes the second, whose reload knocks again; the same script against the relay built before R97 shows the "doesn't support" line; a rooms-file static room with cameras, an attach secret and `askToJoin`: the secret walks in, a code-only browser knocks and is let in, and after everyone leaves its pass is refused and it knocks again |
| **AJ10** | Relay and wire: the share ticket, `ShareHandoff`, the companion session (`?share=`, `?companion=`), `ClaimShare` and its grace, one screen per person, `ShareEnded` and 4022, Remove and replace; Go, TS and Rust mirrors with the `gawk-ios` commit; `/statusz` and the metric | Golden vectors for the three events and two commands, byte-identical in the three copies; a ticket that is expired, replayed (also on another pod), from another room, for a participant who has left, or tampered is 403 before the upgrade; a companion constructs no participant and appears in no count, peek, roster, voice or bus message; its attachment's owner is the owner and its label the owner's nickname, whatever nickname it sent; it passes the Ask to join gate on the ticket alone; a companion key reconnects after 4002 and after a re-homing and is refused after the companion ends; a browser attach ends the companion with the event then 4022 and detaches its broadcast; a companion attach detaches the browser's broadcast and tells the owner; the owner's Detach of the companion's broadcast ends it; a claim inside 30 s rebinds owner and companion and a fresh state reaches the companion, and none ends it; Remove and a second handoff end it with their reasons; a room without cameras answers `Unsupported`; a relay before AJ10 is simulated by an engine test that sees no companion key |
| **AJ11** | App: `ShareHandoff` before the desktop launch, the ticket in the link, the claim key and `ClaimShare` after a reload, the call bar while the desktop app shares (D22), the toast for each `ShareEnded` reason | The link carries `share=` in a call and no ticket in a room without cameras, and the ticket is never written to storage; Share from the desktop app with no answer in 2 s still launches without a ticket (an older relay); the bar reads Stop sharing with the tooltip while a companion's attachment is the user's and Stop sends its Detach; Share from this browser while the desktop app shares attaches and shows "Your desktop app stopped sharing."; "moved to the desktop app" ends the browser capture; a reload claims the share and the screen keeps the face; `roomCopy.test.ts` pins the words |
| **AJ12** | Desktop engine and shells: `share=` on `gawk://broadcast` (allowed, never saved to recents, config or a log, presented only to the link's server), companion mode in `room.rs`, the companion key on reconnect, 4022 ending the broadcast with the reason in the window, D25's defaults and the "Whose audio?" sheet on all three platforms; the `gawk-ios` commit for the shared crates | `link.rs` vectors with and without `share=`, and `to_gawk` round-trips it; a source-walk test finds no log of the ticket; the engine's integration test against a real relay: the companion attaches as the owner, survives a 4002 drain on its key, ends its broadcast on 4022 and does not reconnect; without `share=` the engine behaves byte for byte as before; in a call share a window picks its app's sound, labelled with the app's name, and a screen picks Everything except the browser on each platform, the sheet offers the four rows (no This app's sound for a screen), switching while live restarts only the audio lane, and the next share starts from the default again; the shell's audio choice tests pin each default |
| **AJ13** | The owner's pass on the reference deployment | — |
| **AJ14** | Spike, on a real machine per platform: whole-system audio with the call's browser left out (D25), while a call plays in Chrome, Edge, Firefox and Safari and a game plays alongside | Written up in this doc before AJ12's audio part starts: per platform and browser, whether the call's voices are absent and the game's sound present in the captured stream; on Windows, whether excluding the root process tree catches Chromium's audio-service process. A platform where it fails gets the warning instead, and D25 is revised |

Order: AJ0 first. AJ1 before everything else. AJ2 before AJ3 and AJ4.
AJ5 needs AJ2; AJ6 needs AJ3; AJ7 needs AJ3 and AJ4. AJ8 needs AJ2 to
AJ4. AJ10 needs AJ2 (the gate) and can run beside AJ3; AJ11 and AJ12
need AJ10 (and AJ12's audio part needs AJ14) and should ship before AJ5 turns the setting on anywhere,
because a call that asks has no other desktop share. AJ9 and AJ13 last.

---

### 9.1 AJ0: a knock in a hidden tab (measured 2026-12-08)

The relay built from this milestone (`-keepalive-period 10s`, the default
`-room-knock-timeout` 10m) on the dev host, a call minted with `ask=1`, and
two knocks from one Chromium 1255 (headed under Xvfb, driven over raw CDP):
one in the tab in front, one in a **background tab of the same window**
(`document.visibilityState` `hidden` throughout, checked every minute).
Neither page did anything for **9 minutes**; then the creator sent Admit 0.

| Tab | Visibility for the 9 minutes | Admitted record read by the page |
|---|---|---|
| In front | `visible`, focused | 2 ms after the creator's write |
| Background | `hidden` | 2 ms after the creator's write |

Both sessions stayed up idle for the whole time (the relay's keepalive),
and Chrome's hidden-tab and intensive timer throttling did not delay a
stream read: the record is delivered by the network task, not a timer. D8
and §5.3 stand as written. Playwright could not run this: it keeps every
page `visible` and turns background throttling off (`docs/gotchas.md`). A
session closed by the relay a settle after its last record is reported to
the page as "Connection lost", so the app acts on the record, never on how
the session closed — as it already does for RoomEnding.

## 10. Verification

Each chunk's criteria above, plus on the build host: the dev stack's call
lane with two Chromium profiles and a phone-width third, the knock taken
through every state by hand; the e2e script on one relay and on the
two-pod kind cluster.
