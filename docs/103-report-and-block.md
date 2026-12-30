# R100 — Report, block and contact in the apps

**Status**: designed 2026-12-23, with the owner deciding each open question
in an interview (§2, OD1–OD28). **RB0–RB9 implemented 2026-12-24** (§10);
RB10, the owner's pass and App Review, is open. Chunks **RB0–RB10** (`RB` =
Report and Block).

**Scope**: viewers on iOS, Android and the web app; the relay (one public
message on two session kinds, four knobs, three ops routes); `gawk-admin`
(report incidents, paging, two room actions, a migration, portal UI);
`gawk-server/events`, `gawk-server/adminapi` and `gawk-server/wire` with
their mirrors; `gawk-client` in `gawk-rust-core`. The native desktop
broadcaster and `gawk-whip-gateway` don't change: neither shows anyone
else's content.

**Takes up**: [docs/67](67-ios-app.md) §5's deferred "user-generated-content
report and block (guideline 1.2, with R39/R40)". **Builds on**: R39
([docs/42](42-admin-moderation-portal.md)), R40
([docs/71](71-content-flagging.md)), R70
([docs/72](72-moderation-timeline.md)), R37
([docs/40](40-relay-server-picker.md)), R23
([docs/29](29-terms-and-conditions.md)), R86
([docs/90](90-room-stream-visibility.md)), R89
([docs/93](93-room-cameras.md)), R91 ([docs/95](95-calls.md)) and R97
([docs/100](100-ask-to-join.md)).

## 1. Why, and what "done" means

The iOS app can't go to the App Store until it meets App Review guideline
1.2, *User-Generated Content*. Rooms carry other people's screens, cameras,
voices and nicknames, and the official relay accepts a broadcast from
anyone. Apple asks for four things, and expects users to agree to terms
that state zero tolerance for objectionable content and abusive users:

| 1.2 asks for | Before R100 | After R100 |
|---|---|---|
| (a) A way to filter objectionable material | `gawk-sampler` screens every broadcast in `flag` mode and pages the operator; `gawk-admin` kills and bans by broadcast ID and IP | Unchanged; the community rules (§5.7) and terms say so |
| (b) A way to report offensive content, and timely responses | Nothing in any app | **Report** on a stream and on a person (§5.4), paged to the operator and re-paged every hour until someone acknowledges it (§5.5) |
| (c) A way to block abusive users | Only a room creator's **Remove**; R86's per-stream hiding on the web | **Block** on a stream and on a person, kept on the device, hiding everything of theirs (§5.6) |
| (d) Published contact information | A "Terms of use" link; the contact appears only inside the web terms | **Contact** in Settings › About and on the Report and Block sheets (§5.8) |
| Terms agreement with zero tolerance | iOS and Android gate no one | A one-time **community rules** sheet before the first watch or broadcast in the native apps (§5.7) |

Android is sideloaded and the web has no store, but the owner chose one
feature on every viewer surface (OD1): an operator can't act fairly on
reports that only some apps can send.

### Milestone acceptance criteria

| Goal | Verified by |
|---|---|
| On a relay with `-reports`, a viewer on iOS, Android or the web can report a stream (standalone or in a room) and a person in a room, with a category and an optional note, and sees a thank-you that offers Block | RB5–RB8 unit and UI tests; RB9 e2e for the web in Chromium; RB5's `gawk-client` test against a real relay for the iOS and Android core |
| On a relay without `-reports`, or an older relay, no app shows Report; Block and Contact are still there | RB5–RB8 tests with an identity without the bit, and with no identity |
| A report reaches `gawk-admin` and pages: `report.received` goes to every unfiltered webhook within one scan interval, and `report.reminded` follows every `-report-repage` (1 h) while the incident is unacknowledged and its target live | RB4 store and dispatcher tests with a fake clock; RB9 e2e asserts the webhook delivery |
| Reports about the same target fold into one incident with a count; a brigade of 20 reporters is one page | RB4 tests; RB9 e2e |
| No event, webhook or telemetry carries an IP, the reporter's nickname or the reporter's hash; no log line, `/statusz` field or metric label from the report code and routes carries a reporter's address, D15's participant address, a reporter's hash or nickname; no report carries frames or audio | RB3 schema and golden-vector tests; RB2 and RB4 source-walk tests over the report code (the docs/80 D24 shape) |
| The operator can act on every incident from the portal: Acknowledge, Dismiss, Watch, Kill, Kill and ban, and, for a person in a room, Remove and Remove and ban | RB4 API and portal tests; RB9 e2e, single pod and `e2e-cluster` with the person on a non-home pod |
| Blocking hides the person's stream tile (unsubscribed), camera (never dialled), voice (muted on this device) and nickname, survives an app restart, and is undone from the Blocked list | RB5–RB8 tests |
| iOS and Android show the community rules before the first watch or broadcast, once per rules version, with the zero-tolerance line above Agree | RB6, RB7 UI tests |
| The web's bundled terms carry the zero-tolerance clause and the report and block paragraph, and their version moves so broadcasters acknowledge again | RB8 tests |
| Every new relay knob reaches production through `registryOptions`, `GAWK_*` envs and Helm values | RB2's carry-all options test and `helm template` checks |
| The iOS build passes App Review with this in it | RB10, the owner's submission |

## 2. Owner decisions (taken 2026-12-22 and 2026-12-23)

Each was put to the owner as a question with a recommendation first. Where
the owner chose differently, the decision says so: those are the ones
review should not "fix" back to the recommendation.

| # | Question | Decision |
|---|---|---|
| OD1 | Which apps? | **iOS, Android and the web.** iOS ships first because it gates the store release. |
| OD2 | How does a report travel? | **Over the session the viewer already has open, and `gawk-admin` pulls it**: a room command on the room control session, a message on a standalone `/subscribe` session, a bounded queue on the relay, and a new `/internal/admin/reports` route that `gawk-admin`'s relay scan reads. Keeps docs/42 D2 (the data plane never calls the admin plane). |
| OD3 | What does the app do on a server that doesn't take reports (third-party, no `gawk-admin`, older relay)? | **Hides Report.** *Not the recommendation*, which was to keep Report and fall back to a contact. Block and Contact stay everywhere. |
| OD4 | Is "accepts reports" advertised only when someone will be paged (a docs/71 D12 analogue)? | **No: the operator's `-reports` knob decides.** *Not the recommendation.* The chart docs pair the knob with a webhook (§6). |
| OD5 | What can be reported? | **A stream or a person.** Report stream on a tile, in the standalone player and in a stream's menu; Report person in People and on a face, covering their stream, camera, voice and nickname together. A native Mumble user can be reported by name; the report says the operator acts in murmur. |
| OD6 | What does the reporter fill in? | **One required category and an optional note of up to 280 characters.** Categories: sexual content; violence or gore; harassment or hate; spam or scam; illegal content or child safety; other. |
| OD7 | What does a report never carry? | **No frames or audio** (the docs/71 D8 rule) and **no copy of the reported person's IP** stored with it. *The owner did not rule out reporter identity*; OD9 settles it. |
| OD8 | Rate limits, grouping, automatic action? | **Relay-side limits; reports about one target fold into one incident with a count; nothing automatic.** Report counts are trivially gamed without accounts. |
| OD9 | What is recorded about the reporter? | **Their nickname (in a room) and a keyed hash of their address.** *Not the recommendation* (hash only). The raw address is never stored. The reported person never sees either. |
| OD10 | How is the operator told, and what do the terms promise? | **Page and re-page; no response time in the terms.** *Not the recommendation*, which stated 24 hours. The terms say reports are reviewed by the server's operator. |
| OD11 | What does the reporter see? | **A thank-you that offers Block.** No follow-up: there's nowhere to send one. |
| OD12 | How does a viewer learn the server takes reports? | **The relay sends its `RelayIdentity` on viewer and room sessions too**, when a knob that viewers need is set (§4.2), as docs/71 D13 does for publish sessions. |
| OD13 | Where does a block live? | **On the device only.** The relay never learns who blocked whom. |
| OD14 | What does blocking a person hide? | **Everything of theirs**: their stream tile (unsubscribed, R86's mechanism), their camera (never dialled), their voice (muted on this device), and their nickname, which People shows as one collapsed "Blocked person" row with Unblock. A blocked standalone stream shows a card with Unblock instead of playing. |
| OD15 | Does a block follow a new broadcast ID or a rejoin? | **No: a block covers only the IDs you saw.** *Not the recommendation* (a relay-issued person key). A broadcaster who resumes keeps their ID and stays blocked; a new broadcast or a rejoin is not blocked. |
| OD16 | Does the reporter's nickname go in the webhook? | **No, portal only.** The webhook carries the target, never the reporter. |
| OD17 | Which contact? | **The app's own contact only, compiled in.** *Not the recommendation*, which added a per-server contact advertised by the relay. |
| OD18 | When do native users agree? | **Before their first watch or broadcast**, not at launch. *Not the recommendation* (first launch). The web keeps docs/29 D5: viewers ungated, broadcasters gated. |
| OD19 | Which terms? | **The app's own community rules, plus each server's terms**, linked from the server's page. |
| OD20 | Where is the zero-tolerance wording? | **A clause in the terms and one line on the sheet above Agree.** The web's bundled terms gain the clause and their version moves. |
| OD21 | What is the app's contact? | **`info@tuhismedia.fi`**, the official deployment's `operatorContact` (operator name Tuhis Media), compiled into each app. A change needs a release. |
| OD22 | How does a third-party server's terms get linked? | **The relay advertises a terms URL**, a new `-terms-url` knob in an appended `RelayIdentity` field. |
| OD23 | How often does an unacknowledged incident re-page? | **Every hour** (`-report-repage`, default `1h`). |
| OD24 | How long does a block last? | **Until the user unblocks; never pruned.** Listed in Settings › Blocked, and on the web on a Blocked page. |
| OD25 | Which contact does the web show? | **The deployment's own `operatorContact`**: terms page, Report and Block sheets. Nothing when unset. *(It was in the landing footer too until 2026-12-30, when the owner removed it there.)* |
| OD26 | What form do the native "app terms" take? | **Short bundled community rules** (about one screen), versioned, re-asked when the version changes. The App Store listing keeps Apple's standard EULA. |
| OD27 | How long are reports kept? | **Everything is kept**: incident rows, notes, reporter nicknames and hashes. *Not the recommendation* (notes and nicknames cleared after 90 days). §6 records the GDPR exposure this keeps. |
| OD28 | What can the operator do about a reported person who has no broadcast (voice only, nickname only, a camera viewer)? | **Remove from room, or Remove and ban** (an IP ban). The relay hands the participant's address to `gawk-admin` only on an ops route, for the ban; it is never stored with the report. |

## 3. Decisions

These are the design's own decisions, built on §2. The owner pass can
revise them in place.

| # | Decision | Why |
|---|---|---|
| D1 | **Two feature knobs on the relay** (D7 adds two rate knobs). `-reports` (bool, default false; `GAWK_REPORTS`; chart `reports.enabled`) turns on the report message, the queue and the notice bit. `-terms-url` (string, https only, ≤ 200 bytes; `GAWK_TERMS_URL`; chart `config.termsUrl`) advertises the operator's terms. Both through `registryOptions` in `internal/serve/options.go`, so `gawk-relay` gets them too. The reference deployment sets both, `-terms-url https://gawk.ioio.fi/#/terms`. | OD4, OD22. The relay can't see `gawk-admin`, so the operator's switch is the only honest source. |
| D2 | **`RelayIdentity` gains a notice bit and a field.** `RelayNoticeReports = 0x02` in the existing notices byte; after it, an appended `uint8 termsUrlLen` + the URL. The notices byte is written when it is non-zero **or** a later field is present, so a relay with neither stays byte-identical to an R37 one. Parsers already ignore unknown notice bits and trailing bytes (docs/40 §4.4), so older apps are unaffected. | OD12, OD22. `RelayIdentity` is the extension point built for this; no new identity message. |
| D3 | **With `-reports` on or `-terms-url` set, the relay sends its `RelayIdentity` at the start of every `/subscribe` and room session**, on its own server-opened uni stream, the docs/71 D13 shape. With both off, those sessions stay byte-identical. Old clients drop the unknown stream (`gawk-app` logs and continues; RB1 asserts the Rust core and the iOS and Android paths do too). | OD12. The session a viewer opens is the one that has to say whether Report exists, without probe traffic the user didn't ask for (docs/40 SP6). |
| D4 | **The report message.** In a room it is `RoomCommandReport = 0xA0` with the answer `RoomEventReportAck = 0xA0`, out of sequence like `CommandRejected`, in a new moderation sub-range `0xA0–0xAF`. On a standalone `/subscribe` session it is a new top-level `TypeReport = 0x22` on a client-opened bidirectional stream, answered with `TypeReportAck = 0x23` on the same stream. Both carry: a category (`uint8`, §5.3), a target kind (`stream`, `person`, `voiceUser`), the target (a broadcast ID; a participant ID; a voice roster session ID and Mumble name), and a note (`uint16` length, ≤ 280 characters and ≤ 1 120 bytes of UTF-8). The standalone form has no target field; its target is the session's broadcast. Strict parsers in the house style; numbers are confirmed free when RB1 allocates them in `wire.go`. | OD2, OD5, OD6. Riding the open session proves the reporter was in the room or watching the stream, without a new public endpoint. A bidi stream on `/subscribe` keeps media datagrams untouched. |
| D5 | **The ack never tells the reporter about rate limits or duplicates.** It says only "received" (or, on a relay with `-reports` off, a room's `CommandRejected` `Unsupported`). | OD8's silent drop. An abuser learns nothing from the answer. |
| D6 | **The relay resolves the target when the report arrives** and queues a record: the category, note, target kind, the room code and home epoch, the target's nickname as the room shows it, every broadcast ID the target had (their stream, their camera), whether their voice was live, the reporter's nickname (rooms only) and the reporter's address. A room report is handled by the room's home pod; a proxying pod forwards it on the existing room link. A standalone report is queued by the pod serving the session. | The relay is the only place that knows, at that moment, which streams and camera belong to a participant ID. Resolving later would race a leave or a home move. |
| D7 | **Rate limits on the relay**: at most 5 reports a minute per reporter session, 20 an hour per reporter address, and one per target per session; the rest are dropped and counted (`gawk_reports_dropped_total{reason}`). Defaults are knobs (`-report-rate-session`, `-report-rate-ip`) through `registryOptions`. | OD8. Limits belong where the address is known and before anything is stored. |
| D8 | **The queue is bounded and pulled.** Each pod keeps up to 1 000 records for up to 24 h, each with a per-pod sequence number and the pod's boot ID. `GET /internal/admin/reports?after=<seq>&boot=<id>` (ops listener, the admin token or OIDC, like `/internal/admin/broadcasts`) returns the records after `seq`. A full queue drops the oldest and counts it. The records' type lives in `gawk-server/adminapi` (a `gawk-admin` commit in the same PR). The reporter's address crosses this route and nowhere else; this extends docs/42 D8, which lets `/internal/admin/*` carry publisher IPs, to a reporter's and (D15) a participant's address, on the same terms: ops listener only, credential-gated, never routed publicly. `gawk-admin` drops it as soon as it is hashed (D10). | OD2. Pull keeps docs/42 D2. A relay with `-reports` on and no `gawk-admin` drops its reports after 24 h, which OD4 accepts (§6). |
| D9 | **Only the `gawk-admin` leader pulls**, on the relay scan's existing tick, and remembers each pod's last `(boot, seq)` in Postgres. A new boot ID restarts from 0. | One writer, the docs/42 D16 pattern; no report is read twice across a leader handover. |
| D10 | **The reporter's hash is `HMAC-SHA256(-report-hash-key, address)`, truncated to 16 hex characters**, computed in `gawk-admin` from a key in a Secret. The raw address is never written to Postgres or a log. The portal shows the hash and the reporter's nickname, never in an event. | OD9, OD16. A keyed hash lets the operator see that thirty reports came from two sources without keeping anyone's address. The key lives where the hash is made. |
| D11 | **Incidents.** An incident has a **set of keys**: every broadcast ID of its target (their stream and their camera, D6), the room code, home epoch and participant ID when the target is a room participant, or the room code and Mumble name for a native Mumble user. A report joins the open incident that shares any key with the report's own keys, and adds its keys to it; if it matches more than one, it joins the oldest. Otherwise it opens one. So Report stream on someone's tile and Report person on the same someone fold into one incident, and so does a report made after they add a stream to their camera. An incident keeps every report (category, note, reporter hash and nickname, time), the count, the distinct reporters, and the target's IDs and nickname. | OD8. One page per brigade. A person's broadcast ID outlives their participant ID through a resume, so it is the better key when there is one. |
| D12 | **Incident states**: `open` → `acknowledged` → `resolved` (`dismissed`, `killed`, `banned`, `removed`, `removed_banned`). An incident stays open when its target leaves. Re-paging stops, and the portal marks it "no longer live". The operator resolves it. A kill or ban of one of the incident's broadcast IDs from anywhere in the portal resolves it, as R70 D6 does for content flags. | OD10's re-paging is for something still happening. Closing an incident by itself would hide a report about someone who left and came back. |
| D13 | **Events**: `report.received` (an incident opened), `report.reminded` (re-page) and `report.resolved` (with `resolution`) in `gawk-server/events`, all moderation rows, so they reach every unfiltered webhook, as `content_flag.raised` does. `data`: `incidentId`, the categories, `count`, `reporters` (distinct count), `targetKind`, `broadcastIds`, `roomCode`, the target's nickname, the newest note, `summary`, `portalUrl`. Never an address, the reporter's nickname or the reporter's hash. Schemas, golden vectors, AsyncAPI, the OpenAPI `EventType` enum and the webhook channel follow. A further report on an open incident updates the row and pages nothing. | OD10, OD16, docs/52 D9 (raw IDs and room codes are allowed in events). The note goes in the event because it is the reporter's own words about the target, and the operator reads it on a phone. |
| D14 | **Re-page**: every `-report-repage` (default `1h`) while an incident is `open` and its target is live. Acknowledge stops it. | OD23. |
| D15 | **Two new room actions on the ops listener**, for OD28: `GET /internal/admin/rooms/{code}/participants/{id}?epoch=` returns the participant's address, and `POST /internal/admin/rooms/{code}/participants/{id}/remove?epoch=` removes them as R97's Remove does (control session, camera and voice end; their camera viewers are revoked by docs/93 D22). `gawk-admin` runs **Remove and ban** as: read the address, write the IP `Ban` (docs/42 §4.7, tolerating `409 duplicate_active`), then remove. The address goes into the `Ban` row as every IP ban does, and nowhere else. A stale epoch is `409`. Response types in `gawk-server/adminapi`. | OD28. Ban first, then remove, so a rejoin between the two is refused (an IP ban already refuses room joins with 451 and ends voice with 4015). |
| D16 | **No auto-kill, auto-ban or auto-hide on report counts, ever.** | OD8. |
| D17 | **Blocks are a local list per server**: on iOS and Android in `gawk-client`'s store, on the web in `localStorage` under `gawk:blocked`. An entry holds the server, the kind (stream or person), the broadcast IDs, the participant ID with its room, the voice roster session ID, the nickname as seen and the time. Never pruned (OD24). A person matches by participant ID **and** the nickname together, a native Mumble user by session and name; a broadcast ID matches on its own (*changed 2026-12-25*: clients never see the home epoch, and IDs restart at 1 whenever a room starts on a pod, and Mumble sessions when murmur restarts, so an ID alone later named a stranger). A blocked person who renames within the same room snapshot keeps the block, which takes the new name; a rename across a new RoomState isn't followed, since the ID may then be someone else's (*added 2026-12-28*, review of #1114). Someone who owns a stream or camera whose broadcast ID a person block saw is that person, under any ID, on every client (OD15). | OD13, OD15, OD24. `gawk-client` holds the native half once for iOS and Android. |
| D18 | **What a block does**: any broadcast ID in the list is not subscribed (in a room, the R86 Choose mechanism; a standalone stream shows a "You blocked this stream" card with Unblock), a camera whose roster entry names a blocked participant or broadcast ID is never dialled, a voice roster entry matching a blocked participant or session ID is muted on this device, and People shows a blocked participant as one collapsed "Blocked person" row with Unblock, without their nickname. A tile or face shows no nickname for a blocked person either. | OD14. A muted voice is still received from the bridge; muting it at playout is the only device-side option, and voice costs little. *Added 2026-12-25 (review of #1114)*: who attached each stream reached clients only in the camera roster, which a room without cameras never sends, so blocking a person there left their stream playing. Every room now sends `RoomEventStreamOwners` (0xA1, out of sequence) to every participant, after a RoomState when the list isn't empty and on every change; older clients skip it as an unknown kind, and an older relay never sends it. |
| D19 | **Report is offered only where the session's `RelayIdentity` has `RelayNoticeReports`.** No identity, or no bit, means no Report entry. Block and Contact don't depend on the server. | OD3. |
| D20 | **The native agreement is the community rules**, a bundled, versioned text (§5.7) in `gawk-client`, so iOS and Android show the same words. The sheet comes up before the first stream, room, call or broadcast, and again when `COMMUNITY_RULES_VERSION` changes. Declining returns to where the user was. The acceptance is a local record of the version, not sent anywhere. | OD18, OD19, OD20, OD26; the docs/29 no-identity model. |
| D21 | **A server's page shows its terms link** when its identity carries `termsUrl`, beside the host and never in place of it (docs/40 F6). The URL must be `https:`; anything else is dropped as a malformed field without failing the identity. The iOS Settings "Terms of use" row becomes "Community rules" (in-app) plus the selected server's terms when it has some. | OD19, OD22. The terms URL is attacker-influenced like the server name. |
| D22 | **The app contact is a constant in `gawk-client`** (`APP_CONTACT = "info@tuhismedia.fi"`), shown as a mailto in Settings › About and on the Report and Block sheets. On the web, `operatorContact` from the deployment's runtime config is shown on the terms page and the Report and Block sheets, and nowhere when unset. | OD17, OD21, OD25. One constant for both native apps; the web is per deployment. |

## 4. Where it plugs in (grounded 2026-12-23)

- **Wire**: `RelayIdentity` and its notices byte are in
  `gawk-server/wire/wire.go` (`AppendRelayIdentity`, `ParseRelayIdentity`,
  `RelayNoticeScreening = 0x01`). Room commands and events are in
  `wire/room.go`; the free sub-range after share (`0x90`) is `0xA0`. The
  highest top-level types are R97's `TypeRoomPeek = 0x20` (`roompeek.go`)
  and `TypeRoomKnock = 0x21` (`roomknock.go`), allocated outside `wire.go`'s
  const block, whose last entry is `TypeKeyframeCarrier = 0x1F`; `0x22` and
  `0x23` are free. Mirrors: `gawk-app`'s
  `wire.ts` and `gawk-rust-core/crates/wire`, with golden vectors kept
  byte-identical.
- **Relay**: routes in `internal/transport/server.go`; room commands in the
  room registry (`roomsrv`), where R97's `RoomCommandRemove` already ends a
  participant; the IP ban check for rooms is `roomRejectBanned`
  (`internal/transport/room.go`); the admin routes and their auth are where
  `/internal/admin/rooms` is served; `adminapi.RoomParticipant` has no
  address today, and keeps none (D15 adds a separate route).
- **`gawk-admin`**: `internal/relayscan` scrapes every pod
  (`/internal/admin/broadcasts`, `/rooms`, `/pops`); `internal/store` holds
  moderation rows and the content-flag lifecycle R100 copies;
  `internal/notify` dispatches webhooks; migrations are in
  `gawk-admin/migrations/` (the next is `0007`), forward-only and immutable
  once merged.
- **iOS**: Settings at `gawk-ios/app/Gawk/Settings/SettingsScreen.swift`
  (the "Terms of use" link, line 82); the room sheets and creator's Remove
  at `gawk-ios/app/Gawk/Rooms/RoomSheets.swift` (line 193); the player and
  room player in `Player/` and `Rooms/`.
- **Android**: `gawk-android/app/src/main/kotlin/fi/ioio/gawk/`; it has no
  terms link today.
- **Web**: terms in `gawk-app/src/features/terms/` (`BundledTerms.tsx`,
  `acceptance.ts`), `getOperatorContact()` in `src/config.ts`, the room view
  and R86's Choose in `src/features/room`.

## 5. Design

### 5.1 How a report travels

```
viewer app ──(room session: RoomCommandReport / subscribe session: TypeReport)──▶ relay pod
   ▲                                                                              │ resolve target,
   └──────────────────── ack "received" ◀─────────────────────────────────────────┤ rate-limit, queue
                                                                                  ▼
                      gawk-admin leader ──GET /internal/admin/reports?after=──▶ every pod
                             │ hash reporter address, fold into incident
                             ▼
                      Postgres incident ──▶ report.received ──▶ webhooks (pager)
                             │                    └─ every 1 h while open and live: report.reminded
                             ▼
                      portal: Reports  ──▶ Acknowledge · Dismiss · Watch · Kill · Kill and ban
                                           Remove · Remove and ban (person in a room)
```

### 5.2 What the relay advertises

| Relay config | `RelayIdentity` on `/echo` | on publish sessions | on `/subscribe` and room sessions |
|---|---|---|---|
| neither knob | as today | as today (only with `-screening-notice`) | none |
| `-reports` | bit `0x02` | bit `0x02` | identity with bit `0x02` |
| `-terms-url` | `termsUrl` | `termsUrl` | identity with `termsUrl` |

### 5.3 Report categories

Wire value, label shown, and the `events` vocabulary:

| Value | Label | `category` |
|---|---|---|
| 1 | Sexual content | `sexual` |
| 2 | Violence or gore | `violence` |
| 3 | Harassment or hate | `harassment` |
| 4 | Spam or scam | `spam` |
| 5 | Illegal content or child safety | `illegal` |
| 6 | Something else | `other` |

Any other value is a parse error. A new category is a wire change.

### 5.4 The Report sheet (all three apps)

- **Entry points**: on a stream, Report stream in the tile's menu, the
  standalone player's menu and the room's stream list; on a person, Report
  in their People row's menu and on their face's menu. A native Mumble user
  in the voice roster gets Report too. Not on yourself.
- **Sheet**: title "Report *nickname*" or "Report this stream"; the six
  categories as a single choice; "Add a note (optional)" with a live count
  to 280; Send. A line below names where it goes: "The operator of
  *host* reviews reports." For a native Mumble user: "*name* is on the
  voice server, not in gawk. The operator handles this in Mumble."
- **After Send**: "Thanks. The operator of *host* will review this.", then
  **Block *nickname*** and Done. If the ack doesn't arrive in 10 s: "This
  report couldn't be sent. Try again, or write to *contact*."
- **A person report spans one room snapshot.** It carries only the
  participant ID, and the relay names whoever has that ID when it lands.
  If a new snapshot arrived after the sheet opened (the room started again
  on another pod, so IDs restarted), the app sends nothing and shows the
  same "couldn't be sent" step; a rename within the snapshot still sends.
  The same snapshot rule as Block (§5.6, D17). *(Added 2026-12-29, #1158.)*
- **Contact** at the foot of the sheet (D22).

### 5.5 `gawk-admin`

- **Migration `0007_reports`**: `report_incidents` (key, state,
  resolution, target kind, broadcast IDs, room code, epoch, participant ID,
  voice name, target nickname, count, distinct reporters, first and last
  report, acknowledged by and at, resolved by and at, last paged), and
  `reports` (incident, category, note, reporter hash, reporter nickname,
  pod, received at), and `report_scan_cursor` (pod, boot, seq). Kept forever
  (OD27).
- **Knobs** (flags, envs, chart values): `-report-repage` (`1h`),
  `-report-hash-key` (from a Secret; required when any relay in the scan
  advertises reports, else a startup warning and reports are refused with a
  metric), and the existing relay-scan settings.
- **API** (role `operator`): `GET /api/v1/reports` (incidents, filterable by
  state), `GET /api/v1/reports/{id}`, `POST …/{id}/acknowledge`,
  `POST …/{id}/dismiss` (`reason`: `not_a_violation`, `duplicate`,
  `other`), `POST …/{id}/remove` and `POST …/{id}/remove-and-ban` (D15,
  durations as R39's ban form). Kill and ban reuse the shared R70 module
  (docs/72 D10). Each action is audited as a moderation event.
- **Portal**: a **Reports** tab beside Broadcasts, open incidents pinned
  first; the incident view shows the target, live or not, its categories
  and count, every report with its note, the reporter's nickname and hash,
  and the actions; Watch opens the broadcast as R39's does. Under 720 px the
  R70 bottom-bar pattern.

### 5.6 Block

- **Entry points**: the same menus as Report, and the thank-you after a
  report. A confirmation names what happens: "You won't see or hear
  *nickname* in rooms on *host*. They aren't told."
- **Blocked list**: Settings › Blocked (iOS, Android) and `#/blocked` on the
  web, grouped by server, each row the nickname as seen (or "Stream *code*")
  and when, with Unblock.
- **Applying it** (D18) is client-side in each app's room and player state;
  on iOS and Android the matching lives in `gawk-client`, so both apps
  decide the same way from the same roster. A person block applies to a
  participant ID only while it shows the nickname that was blocked, which
  follows a rename within the same room snapshot (D17). The web counts
  RoomStates; native views carry the engine's `snapshot_id`, and
  `SafetyStore::room_blocks`, asked on every view, moves the name.
- **Limits, stated in the confirmation's help text**: a block covers the
  streams and person you saw (OD15). Someone who starts a new broadcast or
  rejoins under a new session isn't blocked. Report them so the operator can
  ban them.

### 5.7 Community rules and the agreement (iOS, Android)

The sheet: title "Community rules", the rules text scrollable, and above
**Agree**: "There is no tolerance for objectionable content or abusive
users." A secondary button, **Not now**, returns. It comes up before the
first watch, room, call or broadcast, and again on a new rules version.

The rules text (a draft for the owner's pass; not legal advice, the docs/29
caveat applies):

> **Community rules**
>
> gawk lets you watch and share screens, cameras and voice with other
> people. By using it you agree to these rules on every server you use.
>
> **There is no tolerance for objectionable content or abusive users.** Do
> not share or say anything sexual, violent, hateful, harassing,
> threatening or illegal, and do not share anything involving a minor in
> a sexual or harmful way. Content or users that break these rules may be
> removed and banned without notice.
>
> **Report and block.** Use Report on a stream or a person to tell the
> server's operator, who reviews reports. Use Block to stop seeing and
> hearing someone on this device.
>
> **Each server has an operator.** The operator of the server you use runs
> it, moderates it and may have their own terms, which are linked on the
> server's page in Settings.
>
> **Contact**: info@tuhismedia.fi

### 5.8 Contact and terms links

- **iOS and Android**: Settings › About gains **Contact** (mailto
  `info@tuhismedia.fi`) and **Community rules** (in-app); each server's page
  gains **Terms** when its identity carries `termsUrl`. Android gains the
  About section it lacks.
- **Web**: the terms page and the sheets show the
  deployment's `operatorContact` (OD25). The bundled terms (`BundledTerms.tsx`
  §6) gain the zero-tolerance clause of §5.7 and a paragraph on Report and
  Block, and the bundled terms version moves, so broadcasters acknowledge
  again (docs/29 D7). Web viewers stay ungated (docs/29 D5).

### 5.9 Chat (R92, not built)

When R92 is built, Report person is offered from a chat message too
(target `person`; the message text is not attached, the reporter can
quote it in the note), and a block hides the blocked person's messages.
R92's doc takes this up; nothing here waits for it.

## 6. Risks and prohibitions

- **App Review**: three owner choices sit below what reviewers usually
  ask for. These are known and were chosen deliberately: no response time
  is promised (OD10; reviewers often ask for action within 24 hours);
  Report is hidden on servers that don't take reports (OD3), so a reviewer
  pointed at such a server would see no Report; and a block covers only the
  IDs seen (OD15). RB10 records what the review says. If it rejects one of
  these, that decision goes back to the owner rather than being changed in
  the build.
- **A queue nobody reads**: with `-reports` on and no `gawk-admin`, or no
  webhook, reports are acknowledged as received and expire after 24 h
  (OD4). The chart README and `docs/self-hosting.md` pair `reports.enabled`
  with `gawk-admin` and a webhook for `report.received`, and `gawk-admin`'s
  portal shows a banner when reports arrive and no enabled webhook would
  deliver `report.received`.
- **Retention**: everything is kept (OD27), including reporters' nicknames,
  hashes and notes. The bundled terms' personal-data section and
  `docs/self-hosting.md` say what is kept. *(Revised 2026-12-23 by R101,
  [docs/104](104-privacy-policy.md) OD3: terms §7 now points at the
  privacy policy, so the policy's section 4 states this, and R101's
  `privacyUrl` is appended after D2's `termsUrl`.)* Hashes are keyed, so rotating
  `-report-hash-key` unlinks old ones.
- **Prohibitions** (each enforced by a test in its chunk):
  - No IP address in any event, webhook or telemetry (the standing rule).
    The report code and routes log, expose on `/statusz` and label metrics
    with no reporter's address and no D15 participant address. The relay's
    existing connection logging (`remote` in `roomRejectBanned`, the
    session-notice loggers) is unchanged and out of scope. The reporter's
    address leaves the relay only on `/internal/admin/reports`, and a
    participant's only on D15's route.
  - No frames, audio or screenshots in a report.
  - The reporter's nickname and hash appear only in the portal, behind
    OIDC.
  - The reported person is never told they were reported or blocked.
  - The new `/internal/admin/*` routes are on the ops listener and never
    routed publicly (docs/42 §5).

## 7. Out of scope

- A server-side block or a person key that follows someone across IDs
  (OD13, OD15).
- Automatic action on reports (D16).
- Reports from or about the desktop broadcaster's own UI, OBS, or
  `gawk-telemetry`.
- A reply to the reporter, or a report status in the app.
- Reporting to authorities (docs/71 OD8 applies to reports too).
- A per-server operator contact advertised by the relay (OD17).

## 8. Rejected

- **A public report endpoint on `gawk-admin`** (OD2): a public write path
  on the moderation plane, and no proof the reporter saw anything.
- **Email-only reports** (OD2): no rate limit, no record, no page.
- **Sending reports about any server to the official operator** (OD3):
  they can't act on another operator's server.
- **Probing `/echo` to learn about reports** (OD12): breaks docs/40 SP6 on
  the web.
- **A `RoomState` caps bit for reports** (OD12): standalone viewers would
  never see Report.
- **Gating on first launch** (OD18), **gating web viewers** (OD18, docs/29
  D5).

## 9. Chunks

| Chunk | What | Acceptance |
|---|---|---|
| **RB0** | Read the code paths in §4 again at build time and confirm the type numbers (D4), the room link's forwarding path and the relay scan's leader loop | A note in §10 with file and line for each; any mismatch with §3 goes to the owner before RB1 |
| **RB1** | Wire: `RelayNoticeReports`, the `termsUrl` field and the notices-byte rule (D2); `TypeReport`/`TypeReportAck`; `RoomCommandReport`/`RoomEventReportAck` and the `0xA0` sub-range; mirrors in `wire.ts` and `crates/wire` | Round-trip and strict-parse tests per message in all three copies; golden vectors byte-identical (including an identity with neither field, unchanged from R37's vector, one with only `termsUrl` and its zero notices byte, and one with both); an over-long note and an unknown category are refused; an identity with a non-https `termsUrl` parses with the field dropped, keeping its name and notices (D21); an old parser reads the new identity without error |
| **RB2** | Relay: `-reports`, `-terms-url`, `-report-rate-session`, `-report-rate-ip` through `registryOptions` + envs + Helm; identity on `/subscribe` and room sessions (D3); report handling on both session kinds, target resolution on the home pod and forwarding from a proxy (D6); limits (D7); the queue and `/internal/admin/reports` (D8); the two participant routes (D15); `adminapi` types with the `gawk-admin` commit | Unit tests per message, limit and refusal; with both knobs off, the subscribe and room sessions are byte-identical (the off-path test); a report on a proxying pod lands in the home pod's queue; the queue drops the oldest at its bound and expires at 24 h; remove and the address read refuse a stale epoch; the carry-all options test; a source walk over the report code and routes that finds no reporter or D15 participant address in a log call, metric label or `/statusz` field |
| **RB3** | `gawk-server/events`: `report.received`, `report.reminded`, `report.resolved` with schemas, golden vectors, AsyncAPI and the OpenAPI enum; registered as moderation rows; a `gawk-admin` commit in the same PR | Contract tests; a vector test that the schema has no field for an address, a reporter nickname or a reporter hash |
| **RB4** | `gawk-admin`: migration `0007`, the leader's pull with cursors (D9), hashing (D10), incidents (D11, D12), events and re-paging (D13, D14), the API and actions (§5.5) including Remove and Remove and ban (D15), the Reports tab, and the no-webhook banner | Store tests with a fake clock for folding (a stream report and a person report on the same person make one incident; a camera-only person who later streams too stays one incident), re-paging, acknowledge and each resolution; a cursor survives a leader handover and restarts on a new boot ID; a kill or ban from the Broadcasts view resolves the incident; Remove and ban writes the IP ban before the remove; the address is in no table but `bans`; a source walk (the docs/80 D24 shape) that finds no address, reporter hash or reporter nickname in a `gawk-admin` log call or metric label; portal component tests at desktop and 390 px |
| **RB5** | `gawk-client`: identity parsing of the new bit and field, the report call on both session kinds, the block store and matching (D17, D18), the community rules text and version, `APP_CONTACT`; UniFFI for both apps | Rust tests for matching (a blocked participant's camera and voice entries, a resumed broadcast ID still blocked, a new one not), the store's persistence, and Report's absence without the bit; a `gawk-client` test against a real relay sends a room report and a standalone report and gets `RoomEventReportAck` and `TypeReportAck` |
| **RB6** | iOS: Report and Block sheets and entry points, Settings › Blocked, Contact, Community rules, server terms links, the agreement before first watch or broadcast, per-speaker voice mute for blocked people | XCUITests for each sheet, the agreement (shown once; again on a version change; Not now keeps the user out), Report absent on an identity without the bit; accessibility audit passes |
| **RB7** | Android: the same as RB6, and the About section | Compose UI tests matching RB6's list |
| **RB8** | Web: Report and Block in the room view, People and the standalone player; `#/blocked`; contact on the terms page and sheets; the bundled terms clause, paragraph and version | vitest component tests matching RB6's list; the terms version change re-prompts a broadcaster |
| **RB9** | e2e: a `--reports` step in `e2e/run.mjs` (relay, `gawk-admin`, a webhook sink, two browsers) and its `e2e-cluster` counterpart with the reported person on a non-home pod | A stream report and a person report each produce one `report.received` at the sink with no address in the body; a second reporter updates the count without a second delivery; Remove and ban ends the person's session and refuses their rejoin with 451; Block in the second browser unsubscribes the stream (`/statusz` subscribers drop) |
| **RB10** | Owner pass and App Review: the three apps on the reference deployment, the App Review notes (where Report, Block, Contact and the rules are; a demo room code), the submission | The review outcome recorded in §10; a rejection on OD3, OD10 or OD15 goes back to the owner; the App Store label for report notes decided first (*added 2026-12-23 by R101*, [docs/104](104-privacy-policy.md) §6) |

## 10. Verification

Filled in as chunks land.

### RB0 — the code paths, re-read 2026-12-24

| §3/§4 says | Found | Note |
|---|---|---|
| `RelayIdentity` and its notices byte in `wire.go` | `AppendRelayIdentity`/`ParseRelayIdentity`, `gawk-server/wire/wire.go` | As described |
| `0x22`, `0x23` free; `0xA0` free in room commands and events | `TypeRoomPeek = 0x20` (`roompeek.go`), `TypeRoomKnock = 0x21` (`roomknock.go`); room events end at `0x92`, commands at `0x91` (`room.go`) | Allocated in `report.go` |
| A proxying pod forwards a room report on the room link | A participant on a non-home pod is a byte pipe to `/internal/room` on the home (`proxyRoom`, `internal/transport/roomcluster.go`); commands reach the home's `runRoomControl` unchanged | **The home did not know the participant's address.** RB2 adds a PSK-gated `peer=` the proxy appends and the home reads (`roomPeerParam`, `roomSessionAddr`), stripped from anything a public request carries. A PoP's piped guest has none: its report is queued without an address and without the per-address limit |
| The relay scan's leader loop | `gawk-admin/internal/relayscan` | RB4 |
| The home epoch D15 checks | `roomsrv.Store.Epoch`, the home lease's generation (`roomcluster.Store.Epoch`) | The `/internal/admin/rooms` row now carries it (`adminapi.Room.Epoch`) |
| D4's report fields | — | The room form gains a `uint16 reportID` the client chooses and the ack echoes, so a client with two sheets open matches each answer. The standalone form needs none: the stream is the correlation |

### RB1 — wire

`gawk-server/wire/report.go` (with `report_test.go`), `wire.ts` (with
`wire-report.test.ts`) and `gawk-rust-core/crates/wire/src/report.rs` (with
`tests/golden.rs`) restate the same seven vectors byte for byte: a Report,
a ReportAck, a room report about a stream, a person and a Mumble user, its
ack, and RelayIdentity with only the reports bit, only a terms URL (and its
zero notices byte) and both; the R37 vector is unchanged. A non-https,
host-less, spaced or overrunning terms URL parses with the field dropped.

### RB2 — relay

| Acceptance | Test |
|---|---|
| Unit tests per message, limit and refusal | `internal/reports/queue_test.go`; `internal/roomsrv/report_test.go` (person, stream, unowned stream, Mumble user, yourself, unknown, no queue → Unsupported) |
| Both knobs off: subscribe and room sessions unchanged | `TestScreeningNoticeOffLeavesPublishSessionsAlone` (subscribe), `TestWithoutTheKnobsRoomSessionsStayAsTheyWere`; the whole existing transport suite |
| Identity on viewer and room sessions | `TestViewerAndRoomSessionsAreToldTheIdentity`, `TestTermsURLAloneSendsTheIdentity` |
| A report on a proxying pod lands in the home's queue | `TestProxiedRoomReportLandsInTheHomeQueue` |
| Queue bound and 24 h expiry | `TestQueueBoundDropsOldest`, `TestQueueExpiresAfterMaxAge` |
| Remove and the address read refuse a stale epoch | `TestAdminParticipantAndRemove`, `internal/ops/reports_test.go` |
| Carry-all options | `TestReportsOptionsMapEveryField`, `TestRoomOptionsMapEveryField`, `TestLimitsCoverEveryFeatureSwitch`, `TestReportKnobs`; the `relay chart report knobs` CI step |
| No address in a log call, metric label or `/statusz` | `TestReportCodeLogsNoAddress` walks `transport/reports.go`, `reports/queue.go`, `roomsrv/report.go`, `ops/reports.go` and `metrics/reports.go`. Writing it found the subscribe session's logger (which names the viewer) handed to the report code; the report code now gets its own |

### RB9 — e2e

Three lanes, because no one of them can carry the whole acceptance cell: a
browser can't page, the compose stack has one relay, and every client
reaches kind from one SNAT'd address, so a ban there would take the
reporter too. The reporter in the two non-browser lanes is `gawk-roomsim`
(`-report person:<nick>|stream:<id>`, `-report-standalone <id>`), the
browser-shaped room participant `rooms-assert.sh` already drives; no relay
code changed for it.

| Acceptance | Lane and step |
|---|---|
| A stream report and a person report through the real UI, with the thank-you | `e2e/reports.mjs` 1, 2 (CI: `e2e`, `viewer` group): Report stream… on a tile, Report… in People, the app's own words |
| The relay holds both, with the right targets and the reporter's nickname | `reports.mjs` 3: `/internal/admin/reports` has the stream (owned by the streamer) and the person, each from alice, at the epoch `/internal/admin/rooms` gives the room; 5 adds the standalone player's report (no room, no nickname) |
| Block in the second browser unsubscribes the stream | `reports.mjs` 4: the broadcast's primary subscribers on `/statusz` go 2 → 1 and the whole count falls; bob stays in the room |
| No Report without `-reports` | `reports.mjs` 6: tile, People and player menus offer Block only |
| A stream report and a person report each produce one `report.received`, with no address in the body | `e2e/reports-assert.sh` 1–3 (CI: `dev-stack-reports`, `dev/compose.reports.yml`): every string of every delivered body checked for IPv4 and IPv6, and for the reporters' and mallory's addresses, nicknames and hashes; again at the end, after the fold, the removal and the dismissal |
| A second reporter updates the count without a second delivery | `reports-assert.sh` 4: count and reporters 2, still one page after another pull |
| Remove and ban ends the session and refuses the rejoin with 451 | `reports-assert.sh` 5: the ban is mallory's /32, mallory's session closes with 4021, `report.resolved` says `removed_banned`, and a rejoin from mallory's address (a `docker compose run` in the same network namespace) gets 451; 6 dismisses the stream incident |
| The person on a non-home pod | `e2e/reports-cluster-assert.sh` (CI: `e2e-cluster`, relay with `reports.enabled=true`): the reported person and the reporter join through the proxy pod; the report is in the home pod's queue only, at the home's epoch; Remove on the relay's route answers 404 on the proxy, 409 to a stale epoch and 204 to the room's, and the proxied session closes with 4021 |

Run locally on the dev host: all three lanes (the compose lane on the
fast path, `.github/scripts/dev-stack-prebuilt.sh --reports`, with the
relay on another UDP port; kind with another `hostPort`), the compose and
kind lanes more than once against the same stack.

Found:

- **A room epoch at or above 2^63 came back as 0 from `gawk-admin`'s
  store** (fixed, `fix(gawk-admin)`, test first). A single relay's epoch
  is a random uint64, so half of all relay starts produce one; the store
  wrote it into a `bigint` bit for bit but read it back only when
  positive, and Remove and Remove and ban would then have named epoch 0
  and been refused as stale. The browser lane's runs hit such epochs.
- **Fixed 2026-12-30: a static room deleted and recreated under the
  same code started again at epoch 1**, with participant IDs from 1 again.
  The home epoch is the Room CR's lease generation, and the lease lives in
  the CR's status, so it goes with the CR. An incident from the first
  room's life then names (code, 1, participant N), which in the new room
  can be someone else, and Remove would remove them. The kind lane shows
  it: three runs, each a new `rb9room`, each at epoch 1. Dynamic codes are
  random, so this needs an operator to delete and recreate a static room
  and then act on an incident from before. The owner chose an epoch that
  survives the CR: a CR's first lease generation is now the time of its
  first take in milliseconds (docs/44 §4.5). A single pod had the same
  hole with no operator involved, since its epoch was one per process: a
  static room the rooms file lost for one poll came back with IDs from 1
  at the same epoch. Its epoch is now random per room start.
- Docker details the compose lane works around, noted so nobody "fixes"
  them back: a reporter that is a YAML merge of mallory keeps mallory's
  `network_mode` (so it would report from mallory's address), and a
  `run --rm` container's address goes straight to the next one (so the
  first reporter stays in the room while the second reports, or both hash
  the same).
