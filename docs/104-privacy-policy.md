# R101 — A privacy policy

**Status**: designed 2026-12-23, not started (PY1–PY9). The owner took
decisions OD1–OD18 (§2) on 2026-12-22 and 2026-12-23. Chunk prefix `PY`
(PolicY); `PP`, `PV` and every single letter are claimed.

**Scope**: a privacy policy for every gawk client, bundled in `gawk-app`
at `#/privacy` and overridable the way the terms are (docs/29). It
covers what the policy says, where it is hosted, how a deployment's
operator replaces it, how a relay tells the native apps where its
operator's policy is (one appended field of `RelayIdentity`, after
R100's `termsUrl`), where each app links to it, the App Store privacy
labels and `PrivacyInfo.xcprivacy` that must agree with it, and the
change to terms §7 that points at it.

**Why now**: App Store review needs a privacy policy URL in App Store
Connect and a link to it inside the app (guideline 5.1.1). The App Store
privacy labels must match the policy. Today there is no privacy policy.
The closest text is section 7 of the bundled terms, which was written
for the web app, and parts of it are wrong:

- It says diagnostics are collected "automatically and for every
  session". On iOS and Android they are off until the user turns them on.
- It says raw diagnostics are kept "currently 14 days". The code and the
  chart keep them **30** days (`gawk-telemetry/cmd/gawk-telemetry/main.go`,
  `-retention-days`, "raised from 14 by owner decision"; chart
  `retentionDays: 30`).
- It is silent about nicknames, voice, IP bans and on-device storage.

**Related work**: R100, report, block and contact in the apps
([docs/103](103-report-and-block.md), guideline 1.2), was designed in
parallel and merged first. This design builds on it in three places
(§5.2, §4, §7): R100 D2 adds the `termsUrl` field to `RelayIdentity` and owns
`-terms-url`, which PY3 appends `privacyUrl` after; R100 OD27 keeps
reports forever, and the policy states that (§4, section 4); R100 OD18
adds a community-rules agreement to the native apps. A separate small PR
adds the iOS `PrivacyInfo.xcprivacy`; PY7 holds it to §6's labels.

---

## 1. What "done" means

| Goal | Verified by |
|---|---|
| `https://gawk.ioio.fi/#/privacy` shows the policy, with the official operator's identity and contact | PY1 tests; PY8 manual check on the reference deployment |
| Every statement in the policy is true of the code and of the official deployment, as checked on 2026-12-22 (§3) | PY1 content review against §3, clause by clause |
| An operator replaces the policy without forking, the same two ways as the terms | PY1 config and chart tests; chart README |
| A relay can name its operator's policy and terms, and the native apps link to the selected server's | PY3 wire vectors in Go, TS and Rust; PY4–PY6 tests |
| iOS, Android, desktop and web link to the policy from Settings (or the web's equivalents) and from the diagnostics setting | PY1, PY4–PY6 |
| The App Store labels and `PrivacyInfo.xcprivacy` declare exactly §6's data types | PY7 CI check; PY8 App Store Connect entry |
| Terms §7 no longer restates data handling. It points at the policy, and the terms version is bumped | PY2 |

## 2. Owner decisions (2026-12-22 and 2026-12-23)

Each was put to the owner with a recommendation. "Rec." means the owner
took the recommended option.

| # | Decision | Taken |
|---|---|---|
| OD1 | **One policy for every client.** Shared sections, plus short per-client sections for on-device storage, permissions and the updaters. One URL serves App Store Connect, the Android app, the desktop apps and the web. | Rec. |
| OD2 | **Its own page at `#/privacy` in `gawk-app`**, bundled like the terms: always present, fetch-free at boot, rendered in the same chrome. Not a section of the terms: Apple asks for a privacy policy, and a notice doesn't belong inside a contract users accept. | Rec. |
| OD3 | **Terms §7 shrinks and points at the policy.** It keeps docs/29 D3's "present operation, not a warranty" recording sentence and drops the diagnostics and updater paragraphs. One source of truth; the terms version is bumped once. | Rec. |
| OD4 | **No "not legal advice" caveat** on the policy. The terms keep theirs (docs/29 §0); the policy is presented as the operator's policy. | Owner chose against the recommendation (which was a caveat as in docs/29). |
| OD5 | **The official deployment's controller is the company Tuhis Media.** It is printed by name only, without a business ID. | Owner. |
| OD6 | **The official contact is `info@tuhismedia.fi`.** | Owner. |
| OD7 | **Legal bases are mixed, per purpose.** Contract (Art. 6(1)(b)) for relaying streams, rooms, voice and nicknames. Legitimate interests (6(1)(f)) for relay logs, abuse prevention, bans, content screening and the web and desktop diagnostics. Consent (6(1)(a)) for the opt-in diagnostics in the iOS and Android apps. Legal obligation (6(1)(c)) for answering authorities. | Rec. |
| OD8 | **Rights requests go by email to the contact.** The owner's position: "No personal data is stored, IP addresses removed within 30 days." §3 shows the exceptions (IP bans, short-lived nicknames, diagnostics summaries); OD9 decides how they are stated. The policy asks the requester to name what identifies their data (an IP address and a time, a broadcast or room code, a nickname), names the one-month answer time (Art. 12(3)) and names the supervisory authority. | Owner, with OD9. |
| OD9 | **State retention as it is, with no code change.** The policy lists each retention, including that an IP ban keeps the banned address indefinitely, also after the ban ends. The recommendation was to drop a ban's IP 30 days after the ban ends; it was declined. | Owner chose against the recommendation. |
| OD10 | **The operator's own integrations are out of scope by name.** The official deployment sends room join and leave events (with nicknames) to an in-cluster webhook (`mumisija`). The policy says the operator may pass room events to its own tools, without naming them. | Owner. |
| OD11 | **Diagnostics keep their per-client defaults, disclosed.** No behaviour change: web streams always on, the web call box ticked by default, desktop on by default (opt out by typing `off`), iOS and Android off until switched on. The policy calls the data "not linked to you", not "anonymous". The raw records are pseudonymous for 30 days. | Rec. |
| OD12 | **App Store labels: the nickname and diagnostics** (§6). User ID is collected and linked. Performance Data and Other Diagnostic Data are collected and not linked. No tracking. IP addresses are not declared, because Apple has no IP category and gawk derives no location from them. | Rec. |
| OD13 | **Operator override mirrors the terms, and the relay names its operator's documents.** Web: `config.privacyUrl` / `privacyHtml`, with `operatorName` and `operatorContact` substituted into the bundled text. Relay: `-privacy-url`, appended to `RelayIdentity` (0x11) the way the screening notice is (docs/71 D13). | Rec. |
| OD14 | **Links in Settings beside Terms, and in the diagnostics setting's footer, on every client.** This adds the terms link Android doesn't have. No first-run screen. | Rec. (both recommended options) |
| OD15 | **English only**, as terms D4. Operators localise through the override. | Rec. |
| OD16 | **The policy carries a "last updated" date and re-prompts nobody.** Its version is a date string (`privacyVersion`); doc §10 keeps the revision table. The terms §7 change (OD3) is the one thing that re-prompts web broadcasters, through the terms version. | Rec. |
| OD17 | **The relay also names its operator's terms**, so a native app on a third-party server links to that server's terms instead of the hard-coded `gawk.ioio.fi/#/terms`. *Revised 2026-12-23*: R100 (docs/103 D2, D21, RB1–RB2) designs exactly this field (`termsUrl`, `-terms-url`) and the server-page link. R101 uses it and adds only `privacyUrl` (§5.2). | Rec. |
| OD18 | **No third party between users and the official deployment.** Public traffic goes straight to the homelab uplink: no CDN, tunnel or proxy. The policy names no hosting processor. | Owner. |

## 3. What gawk handles, checked in the code

This is the fact base the policy is written from. Each row was checked on
2026-12-22. "Code" cites the source; "Official" is what the reference
deployment runs, read from the `ioio` cluster. A change that alters a row
changes the policy in the same PR (§9).

### 3.1 On the servers

| Data | What happens | Code | Official |
|---|---|---|---|
| **Screen, camera, app audio, microphone (voice)** | Relayed in real time. The relay keeps the last keyframe and decoder config to start new viewers, plus a DVR ring of a few seconds, **in memory only**. The `hub` package does no file I/O. Nothing is recorded. | `gawk-server/internal/hub/dvr.go`; chart `dvrWindow: 3s` | as code |
| **Voice through Mumble** | The bridge passes Opus through and writes no audio, and a test forbids it. Each voice user is a Mumble user named `{nickname} [web]`, visible to everyone in that Mumble channel. Murmur itself, or a native Mumble client, *could* record a channel (docs/80 §8). | `gawk-mumble-bridge/cmd/gawk-mumble-bridge/d24_test.go` (`TestNoVoiceBytesWrittenOrLogged`); `internal/config/config.go:36` | bridge on |
| **Web voice users' IP at murmur** | With `-mumble-proxy-addr`, the bridge sends the browser's IP in a PROXY v2 header, and murmur sees and logs the user's real address. Without it, murmur sees the bridge's address. `gawk-mmproxy` logs no client address, and a test enforces that. | `gawk-mumble-bridge/internal/bridge/proxyv2.go`; `gawk-mmproxy/cmd/gawk-mmproxy/d10_test.go`; docs/92 | **on** (`GAWK_BRIDGE_MUMBLE_PROXY_ADDR`); murmur logs to stdout, so 30 days in Loki |
| **Client IP in relay logs** | Logged raw as `remote` (address:port) on every publisher, subscriber, room-join and rejection line, often with the `Origin` header. Logs go to stdout only. | `internal/transport/server.go` (session start/end lines), `room.go`, `room_peek.go`, `mint_only.go` | Loki keeps the `k8s-logs` stream **30 days** (`retention_stream … 720h`) |
| **Publisher IP, live** | Held in memory for ban matching and per-address limits. Returned to the operator's admin API as `publisherRemoteIp`, which is never routed publicly. | `internal/ops/admin.go`; `adminapi/adminapi.go` | as code |
| **Reports** (R100, designed, not built) | A report is queued on the relay (24 h at most) and pulled into `gawk-admin`. Stored there: category, note, the reporter's nickname (in a room) and a **keyed hash** of the reporter's address (`HMAC-SHA256(-report-hash-key)`, 16 hex characters; the raw address is never stored), and an incident with the reported person's nickname, broadcast IDs, room code and voice name. **Kept forever** (docs/103 OD27). A reported person's address is read only for a Remove-and-ban, and goes into the `bans` row only. | docs/103 D8, D10, D15, §6 | not deployed yet |
| **IP bans** | `gawk-admin` stores the ban target **raw** (a normalised CIDR; IPv6 widened to /64 by default), with a reason, the moderator's OIDC email and times. Expiry changes the row's state; **no code path deletes a ban row**. The ban event in `moderation_events` carries the raw IP and is never pruned. Webhooks get the target *type* only. | `gawk-admin/migrations/0001_initial_schema.up.sql`; `gawk-server/moderation/moderation.go`; `internal/store/store.go:418-421` | admin on; **kept indefinitely** (OD9) |
| **Nickname** | Sent to the relay in the room hello (≤ 32 bytes) and kept in memory while the participant is in the room; the relay drops it when they leave (`internal/roomsrv/registry.go`). The relay doesn't log it. It is in `room.participant_joined/left/updated` events, and as the stream label in `room.attached` (`internal/roomsrv/eventbus.go`), which `gawk-admin` keeps as activity rows for `-activity-retention` (default **72 h**). It is also delivered to webhooks that opt in to participant or attach events. Every client sends the nickname as its stream's room label (`gawk-app/src/features/room/useOwnAttach.ts`, `gawk-rust-core/crates/engine/src/room.rs`); in cluster mode the relay writes attachments with labels to the Room resource's status (`internal/roomcluster/store.go`, `AttachmentsChanged`), static and dynamic rooms alike, while the stream is attached. | `gawk-server/wire/room.go`; `events/data.go`; `gawk-admin/internal/store/activity.go`; `crd-room.yaml` | 72 h; NATS stream `GAWK_EVENTS` bounded at 256 MB; webhook `mumisija` (OD10) |
| **Content screening** | The sampler fetches the cached keyframe, decodes it in an ffmpeg subprocess and scores it **in memory**. Frames are never written, logged or posted, and a test enforces that. Scores ≥ the 0.3 floor are kept with the broadcast ID and time for `-screening-sample-retention` (30 d). Scores behind a real flag are part of the moderation record and are never pruned. A person decides what happens to a flag. | `gawk-sampler/cmd/gawk-sampler/d8_test.go`; docs/71 D8, D17, D20 | `flag` mode; auto-kill and deadline **off**, so a person decides |
| **Diagnostics** | See §3.3. | | |
| **Resume token, room tokens, publish secret** | A resume token is an HMAC of the broadcast ID. The relay recomputes it to check it and **stores none**. The static Room CR keeps only an 8-byte fingerprint of a room creator token. The publish secret is relay config; a permanent room's attach secret sits in a Kubernetes Secret (`gawk-admin/internal/kube/rooms.go`). Both are set by the operator. | `internal/transport/resume.go`; `crd-room.yaml` | as code |
| **OBS (WHIP)** | The gateway hashes the stream key and logs a 4-byte prefix of the hash. It keeps in-memory status records with no IP for 10 min. It reads the client IP for rate limiting and forwards it to the relay, which logs it as above. | `gawk-whip-gateway/internal/streamkey`, `internal/status`, `internal/clientip` | gateway on |
| **Local relay offer** | The relay compares the client's public IP with linked party relays' (IPv4 exact, IPv6 /64) to offer a relay on the same network. Nothing is stored. Anyone behind the venue's public IP receives the party relay's LAN address and name. The web, desktop and iOS apps **switch to it automatically** (docs/76 OD3); Android doesn't follow offers (`followOffers = false`). The host's relay then carries the client's IP and the streams it sends and watches; for a room it forwards the join query and room records home, which carry the nickname and any room key (docs/76 item 36, `internal/poplink/records.go` `RawQuery`). A stream goes home only while someone outside the event watches it (docs/76 OD4); the party relay reports each live broadcaster's LAN address home (`popclient/stats.go`, docs/76 item 30); a broadcast joins the party wall unless hidden (OD11, item 34). Whether every client keeps its publish secret off a party relay is PY1's check, not a stated fact. | docs/76 §6, OD3 | as code |
| **Telemetry "Ask"** | The operator's question box sends a model only the schema and the question, never a row. | `gawk-telemetry/internal/ask/ask.go` | on; no personal data leaves |

### 3.2 On the device

| Client | Stored | Code |
|---|---|---|
| **Web** | `localStorage`: the server list **with publish secrets** (`gawk.servers`), the nickname (`gawk:nickname`), an OBS key per server (`gawk1_<ID>_<token>`, which embeds that broadcast's resume token, a full publish credential), accepted terms version, the call diagnostics answer, the last shared area per screen shape (`gawk:last-areas`, R102), a test switch for how it is cut (`gawk:area-crop`), and UI, voice, camera and playback preferences. `sessionStorage`: room passes and share claims for the tab. **No cookies.** The browser broadcaster persists no resume token of its own. No third-party request (system fonts, same-origin assets). | `gawk-app/src/lib/storage.ts` and the keys listed in the PY1 review |
| **iOS** | **Keychain** (`fi.ioio.gawk`, after first unlock): per server, the last broadcast code with its resume token, the publish secret, and room credentials (attach key, creator token, Ask-to-join pass). **UserDefaults**: the server list, selected server, diagnostics switch, nickname, "Your rooms" (≤ 8), quality, and voice and camera preferences. No third-party SDK, no MetricKit, no crash reporter. | `gawk-ios/app/Gawk/Broadcast/IdentityStore.swift`; `Settings/AppSettings.swift`; `app/project.yml` |
| **Android** | `noBackupFilesDir/secrets.bin`, AES-256-GCM under an Android Keystore key: per server, the publish secret, code and resume token, and the room creator token. DataStore `settings`: servers, quality, diagnostics switch, nickname, room. `allowBackup="false"`. No third-party SDK. | `gawk-android/.../data/SecretStore.kt`, `data/AppSettings.kt`, `AndroidManifest.xml` |
| **Desktop** (Windows, macOS, Linux) | `broadcast.json` in the user's config directory (mode 0600 on Unix): servers and publish secrets, the last broadcast code and resume token, nickname, room credentials, recent rooms, the last source's label (a display or window title), audio choices, update state. **Windows** wraps the secrets with DPAPI. **macOS and Linux keep them in that file in plain text**, protected only by the file mode. A local `debug.log` rotates at launch and is never sent. | `gawk-rust-core/crates/engine/src/config.rs`; `crates/app-windows/src/dpapi.rs`; `crates/ui/src/debuglog.rs` |

**Permissions.** iOS asks for: camera (a camera in a room), microphone
(room voice), local network (a party relay), and screen capture through
ScreenCaptureKit. Android asks for: `RECORD_AUDIO`, which playback capture
needs (no microphone is captured), MediaProjection through the system
prompt, and notifications. Android has no camera or location permission.

### 3.3 Diagnostics (gawk-telemetry)

**Who decides.** A relay with a telemetry key sends a per-session hello
with a 24-hour token. Without the key, no client collects anything.
Reports go to the URL the server advertises (`TelemetryEndpoint` 0x12),
so to **that server's operator**. On the default server, the fallback is
`https://gawk.ioio.fi/api/telemetry/v1/ingest`.

| Client | Default | How to stop it |
|---|---|---|
| Web, watching or broadcasting a stream | **On** | None in the app (OD11) |
| Web, in a call | **On** (box ticked by default, remembered) | Untick "Send anonymous diagnostics" in the lobby or start card |
| Desktop broadcaster | **On** | Type `off` in Settings → Diagnostics address |
| iOS, Android broadcaster | **Off** | The "Send diagnostics" switch |
| iOS, Android viewer and calls | Never reported | — |
| OBS through the WHIP gateway | On (the gateway reports) | None |

**What a report holds**: playback and network statistics; events with
short error messages; the app version; the browser family and major
version and the OS family (the user-agent is reduced on the device;
native apps send a fixed OS name); on native broadcasters, the encoder's
name (which can reveal the GPU vendor); on Linux, the process name of the
app whose sound is shared (`audioApp`). Identifiers: a random
per-session ID, and the broadcast and room codes as a 6-byte HMAC.
The HMAC takes no session or time input under a fleet-wide key
(`internal/hub/options.go`), so it **recurs** for as long as the code
does: a resumed broadcast (the native apps keep the code with its resume
token), a static room, a room rejoined. It is an ID of the broadcast or
room, not of a person or device. `chainId` is random, kept in memory, and made per screen or call. **No IP
address, nickname, user-agent string, media or persistent device ID.**
The ingest neither reads nor logs the client IP.
(`gawk-telemetry/internal/ingest/ingest.go`,
`internal/schema/fields.go`, `gawk-app/src/lib/telemetry.ts`,
`gawk-rust-core/crates/engine/src/stats.rs`.)

**Retention**: raw records `-retention-days`, **30** by default and on
the official deployment, then deleted by an hourly loop. Per-session
summaries (the same identifiers, with percentiles and a verdict) are
**never pruned** (`internal/store/store.go`).

**Pseudonymity**: the broadcast HMAC is keyed by the fleet stats key, and
the code space is about 31^6. A telemetry service given that key (the
official one is) can recover a code by trying every one. Relay logs tie a
code to an IP for 30 days. That is why the policy says "not linked to
you" and not "anonymous" (OD11).

### 3.4 Outside the operator

- **GitHub**: the desktop apps fetch
  `raw.githubusercontent.com/Tuhis/gawk/badges/releases/<dist>/latest.json`
  at launch, at most every 15 minutes, and on "Check now". The
  User-Agent is fixed and carries no identifier. The check can be turned
  off (`disableUpdateCheck`, `GAWK_NO_UPDATE_CHECK`). Windows and the
  Linux tarball also download a new release when idle and install it only
  on the user's click; macOS only notifies. GitHub sees the IP
  (`gawk-rust-core/crates/engine/src/update.rs`).
- **Apple (App Store) and GitHub Releases** distribute the apps under
  their own policies; Android is sideloaded from GitHub Releases (docs/99
  OD7).
- **Third-party servers**: a server the user adds, or reaches through a
  `?relay=` link, is run by its own operator. That operator receives the
  same data the official relay would and keeps it under their own policy.
  The apps don't show any such policy today (§5).

## 4. The policy text (`BundledPrivacy`)

Placeholders are filled from runtime config, as in the terms:
`{{operatorName}}`, `{{operatorContact}}`, `{{privacyVersion}}` and
`{{logRetention}}` (new, §5.1; unset reads "for as long as the Operator's
logging system keeps them"). The official deployment sets them to "Tuhis
Media", `info@tuhismedia.fi` and "30 days" (PY8). Where a feature may not
run on a given deployment, the text says "if".

The text below is the deliverable PY1 embeds. A change to it is a change
to this section first.

---

### Privacy Policy

**Last updated: {{privacyVersion}}**

This policy explains what personal data this streaming service (the
"**Service**") handles, why, for how long, and what you can do about it.
The Service is operated by **{{operatorName}}** (the "**Operator**"), who
is the controller of that data. Contact: **{{operatorContact}}**.

The Service has **no accounts**. You join by code or link, and you may
give a nickname. It runs **no advertising, no tracking and no third-party
analytics**, sets **no cookies**, and sells no data.

**1. Your screen, camera, sound and voice.** What you broadcast — your
screen, its sound, your camera picture and your voice — is relayed in
real time to the people watching or in your room. It is **not
recorded**. To start new viewers quickly, the Service keeps the latest
picture and a few seconds of video in memory, and drops them as the
stream moves on. If the Service screens for explicit content, software
looks at a still frame of each live broadcast or camera every few seconds
in memory; the frame is never stored, and scores are kept with the
broadcast's code as described in section 5. Room
voice may be carried through a Mumble voice server. There you appear
under your nickname with "[web]" after it, and everyone in that voice
channel sees it. The Service does not record voice. Anyone using a
Mumble client can record what they hear, as with any call.

**2. Your nickname.** In a room you may give a nickname. Everyone in the
room sees it, and it is sent to the voice server if you use voice. The
Service keeps it while you are in the room. When you share a stream in a
room, your nickname is also its label, stored with the room until the
stream leaves or the room ends. If the Operator runs the moderation
tools, a record of who joined and left and which streams were shared,
with nicknames, is kept for **72 hours**. The Operator may also pass
these room events to its own tools.

**3. Your IP address.** Your device's IP address is needed to deliver the
stream to you. The Service's servers log it with each connection, for
running the Service, fixing faults and preventing abuse. These logs are
kept {{logRetention}} and then deleted. If you use room voice, the voice
server also sees and logs your address. If the Service offers a relay on
your local network, it compares your public address with that relay's,
and stores nothing. At an event whose host runs such a local relay, the
apps may switch to it by themselves (see section 10).

**4. Bans and reports.** To stop abuse, the Operator may ban a broadcast or the IP
address (or address range) a broadcast came from. *[with R100's RB4/RB8:]*
the Operator may also ban the IP address of a person in a room who has no
broadcast, such as someone only in voice. A ban record keeps that
address, the reason, who made the ban and when. **Ban records, including
the address, are kept indefinitely, also after the ban ends**, as the
record of the decision.

*[with R100's RB4/RB8:]* If you
report a stream or a person, the Operator keeps your report: what you
chose, any note you wrote, your nickname if you were in a room, and a
scrambled form of your IP address that lets the Operator see whether
reports come from the same place. The server holds your address with the
report for at most 24 hours until the scrambled form is made; the report
itself never keeps the address. The
report also records the reported stream or person: their broadcast, room
and nickname. **Reports are kept indefinitely.** The reported person is
never shown who reported them.

**5. Content screening.** If the Service screens broadcasts, it scores a
still frame of each live broadcast or room camera every few seconds for
explicit sexual content. **Frames are examined in memory only and never
stored.** Scores above a low threshold are kept with the broadcast's
code and time for **30 days**, to tune the screening. When a broadcast
is flagged, its scores become part of the moderation record and are
kept. A flag is not a decision: a person looks at the broadcast and
decides what happens.

**6. Diagnostics.** To find and fix streaming problems, the apps can send
**performance measurements** to the operator of the server you use.
These include frame rates, delay, buffering, packet loss, reconnects and
error messages, together with the app's version, your browser and
operating-system family (such as "Chrome 152" and "Windows"), and on the
broadcaster apps the name of the video encoder. On Linux they also
include the name of the program whose sound you share. They carry a
random ID that lasts one session and a scrambled form of the broadcast or
room code. The scrambled code stays the same for as long as the code
does, so sessions of one broadcast, including a broadcast you resume, or
of one room can be grouped together. **They do not include your IP
address, your nickname, your screen, camera or sound, or any ID of you or
your device**, and the Operator does not link them to you.

Whether they are sent depends on the app:

- **Web app**: sent while you watch or broadcast a stream. In a call,
  sent only while "Send anonymous diagnostics" is ticked. It is ticked
  unless you untick it, and your choice is remembered in your browser.
- **Desktop broadcaster**: sent unless you type `off` in Settings →
  Diagnostics address.
- **iOS and Android apps**: **sent only if you turn on "Send
  diagnostics"** in Settings, and only while you broadcast. You can turn
  it off at any time.
- **Streams sent from OBS**: the server that receives the stream reports
  its measurements itself.

The measurements are kept in full for **30 days**. After that, only a
summary of each session is kept, with the same random session ID and
scrambled codes, and still no ID of you or your device.

**7. What stays on your device.** The apps store your settings, your
server list, your nickname and your recent rooms on your device
*[with R100's RB5:]*, and the streams and people you blocked (never
sent anywhere). They
also store the credentials that let you resume a broadcast or reopen
your room after a restart: per-server publish secrets, resume tokens and
room keys. On iOS these credentials are in the Keychain. On Android they
are in a file encrypted with a key from the Android Keystore, excluded
from backups. On Windows they are encrypted for your user account. On
macOS and Linux they are in a settings file only your user account can
read. In a browser they are in the site's local storage. The apps send
your nickname to the server whose room you join, and each credential
only to the server it is for (or, in a room, through a local relay you
were switched to; see section 10). The Service does not store resume
tokens or the key to a room you created. Publish secrets and the keys of
permanent rooms are set by the Operator, who holds them. To delete
them:

- **Browser**: clear the site's data.
- **Android**: uninstall the app, or clear its storage.
- **iOS**: deleting the app removes its settings, but iOS may keep the
  credentials in the Keychain after the app is deleted, and they come
  back if you install it again. Deleting a server in Settings removes
  its publish secret, but not the resume token or room keys stored for
  it.
- **Desktop**: removing the app leaves its settings file in place. Delete
  the `gawk` folder in `%APPDATA%` on Windows, in
  `~/Library/Application Support` on macOS, or in `~/.config` on Linux.

**8. Permissions.** The apps ask for a permission only when you use what
needs it: screen capture when you broadcast, the microphone for room
voice, the camera when you turn your camera on, and, on iOS, the local
network when there is a relay on your network. On Android, the recording
permission is what lets the app capture other apps' sound; the Android app
does not record your microphone. The Android app also asks to show
notifications while it broadcasts.

**9. Updates on desktop.** The desktop broadcasters check GitHub for a
newer version at launch, and when you ask. The request goes to GitHub,
not to the Operator, and carries no identifier, but GitHub sees your IP
address. You can turn the check off in Settings. The Windows and Linux
apps may download an update from GitHub in the background. They install
it only when you choose to.

**10. Other servers.** The apps can connect to servers run by other
people. **A server you add, or reach through a link to another server,
is run by its own operator**, who receives the data described here and
handles it under their own policy. Where that server names its policy,
the apps link to it. **At an event with its own local relay, the apps
may switch to it by themselves**, without your adding it. Its host then
receives your IP address, the streams you send and watch and, in a
room, your nickname and the room's code or key. It passes room details to
the Operator, and your stream while someone outside the event watches
it. It also tells the Operator your device's address on the local
network while you broadcast. If the event has a party wall, your
broadcast is listed there unless you hide it. This policy covers only
servers run by the Operator.

**11. Who receives data.** The Operator runs the Service on its own
equipment. No hosting provider, content-delivery network or analytics
company receives your data. The people in your room or watching your
broadcast receive what you share. The host of a local relay you are
switched to receives what section 10 describes. Distributors (Apple's App Store,
GitHub) handle downloading the apps under their own policies. The
Operator discloses data to authorities only where the law requires it.

**12. Legal bases.** The Operator relays streams, rooms, voice and
nicknames to provide the Service you asked for (performance of a
contract, GDPR Art. 6(1)(b)). It keeps logs, bans and screening scores,
and collects web and desktop diagnostics, for its legitimate interests in
running a working, safe Service (Art. 6(1)(f)); *[with R100's RB4:]* it
keeps reports on the same basis; you can object (see
section 14). Diagnostics from the iOS and Android apps are sent on your
consent (Art. 6(1)(a)), which you withdraw with the switch. Data needed
to answer an authority is processed to comply with a legal obligation
(Art. 6(1)(c)).

**13. Children.** The Service is for people aged 18 and over, or younger
with a parent's or guardian's consent (see the Terms of Use). It does not
knowingly collect more about children than described here.

**14. Your rights.** You may ask the Operator for access to, correction
or erasure of your personal data, or restriction of its processing; you
may object to processing based on legitimate interests; and you may
withdraw consent at any time, without affecting earlier processing.
Write to **{{operatorContact}}**. Because there are no accounts, please
include what identifies your data: for example your IP address and the
time you used the Service, a broadcast or room code, or your nickname
and the room. The Operator answers within one month. Diagnostics are not
linked to you; to find yours, the Operator needs the broadcast or room
code they were sent for. You also have the right to complain to a data-protection
authority, in particular where you live or work. In Finland that is the
Data Protection Ombudsman (tietosuoja.fi).

**15. Changes.** The Operator may update this policy. The date at the top
shows the latest version.

---

## 5. Hosting, override and the relay's documents

### 5.1 `gawk-app` (web)

The route, component and config work exactly as the terms do (docs/29
§4, §10), reusing their pieces:

- **Route** `#/privacy` → `{ view: 'privacy' }` in `routing.ts`, rendered
  by a `PrivacyPage` that shares `TermsPage`'s chrome, fetch and fallback.
  `features/terms/` becomes the home of both (`BundledPrivacy.tsx` beside
  `BundledTerms.tsx`); the sanitizer is reused, not copied.
- **Runtime config** (`config.ts`, ConfigMap, chart `config.*`):
  `privacyVersion` (date string; empty → `BUNDLED_PRIVACY_VERSION`),
  `privacyUrl` (override body, e.g. `/privacy.html`), `privacyHtml`
  (chart value mounted over `public/privacy.html`, the `termsHtml`
  pattern), `logRetention` (free text substituted into section 3). The
  existing `operatorName` / `operatorContact` fill both documents.
- **Boot stays fetch-free.** The override is fetched only when `#/privacy`
  opens; a failed fetch renders the bundled text.
- **No acknowledgment.** `privacyVersion` re-prompts nobody (OD16).
- **The App Store URL is `https://gawk.ioio.fi/#/privacy`.** A hash route
  is a real URL to a browser; App Review opens it in Safari, which runs the
  SPA.
- **Web server picker**: a server whose `RelayIdentity` carries the new
  URLs (§5.2) shows "Privacy" and "Terms" links on its row.

Operators whose settings differ from the defaults the bundled text states
(72 h activity, 30 d screening samples, 30 d diagnostics, auto-kill off,
no hosting provider) must override the text. The chart README says so,
with the list.

### 5.2 Relay: `-privacy-url` after R100's `termsUrl`

One knob, plumbed through `registryOptions` (`internal/serve/options.go`)
per the relay invariant: flag `-privacy-url`, env `GAWK_PRIVACY_URL`,
chart `config.privacyUrl` on `gawk-server`, shared by `gawk-server` and
`gawk-relay`. Its sibling `-terms-url` is R100's (docs/103 RB2). The URL
must be an absolute `https:` URL of at most 200 bytes, in printable ASCII,
with no userinfo; anything else fails startup.

It rides `RelayIdentity` (0x11) as one more appended field, after the
field R100 D2 adds, by the extension mechanism docs/40 §4.4 reserved:

```
… existing: version, flags, versionLen+version, nameLen+name
next      uint8 notices (R40; R100 adds bit 0x02) — written when notices
          ≠ 0 OR a later field is present (R100 D2's rule)
next      uint8 termsUrlLen, then the URL (R100 D2)
next      uint8 privacyLen (0–200), then that many ASCII bytes — R101
rest      reserved extension bytes — parsers MUST ignore them
```

- With `-privacy-url` set and no `-terms-url`, `termsUrlLen` is written
  as 0. A relay with neither sends exactly R100's bytes; those equal
  R37's only when the notices byte is also 0 (no `-reports`, no
  screening notice).
- **Parsing**: an older client ignores the new bytes. A new client that
  finds the field overrunning the message, failing the URL rules, or
  absent treats **the privacy URL as absent** and keeps the rest of the
  identity, as R100 D21 does for `termsUrl`. If `termsUrlLen` itself
  overruns, the privacy field can't be located and is absent too. The flags byte stays strict.
- **Sent in every `RelayIdentity` the relay sends**, on whichever sessions
  R100 RB2 sends it. `/echo` always; publish sessions with the screening
  notice; R100 D3's `/subscribe` and room sessions when `-reports` or
  `-terms-url` is on. Whether `-reports` or `-terms-url` alone also puts
  it on publish sessions is ambiguous in docs/103 (its §5.2 table against
  D3) and is RB2's to settle; R101 adds no rule of its own.
  `-privacy-url` alone puts the identity on no new session: the apps
  read it from an `/echo` probe of the selected server (iOS's server list
  and the desktop already run one; Android needs one, PY5).
- **Depends on RB1 and RB2.** PY3 starts after them so the field order is
  fixed; the vectors extend R100's: privacy only (with `termsUrlLen` 0),
  both URLs, both with notices `0x03`, privacy overrun, `termsUrlLen`
  overrun (both URLs absent), non-https privacy
  URL, trailing extension bytes after it. Mirrored in `wire.ts` and
  `gawk-rust-core/crates/wire`, byte-identical.
- Not a credential: no rule against logging it. The display rules of the
  server name apply (docs/40 F6, R100 D21): shown with its host, opened in
  the system browser, never in an in-app web view.

### 5.3 What the native apps show

Terms links follow R100 D21 (Community rules in-app, plus the server's
terms). The privacy link:

| Selected server | Settings "Privacy policy" opens |
|---|---|
| The compiled-in default (`api.gawk.ioio.fi:4433`) | The relay's advertised URL, or else the compiled-in `https://gawk.ioio.fi/#/privacy`. The fallback guarantees the link App Review checks. |
| Another server that advertises one | That server's URL, under a line "*host* is run by its own operator, who handles your data." |
| Another server that advertises none | The same line, without a link, and "Ask its operator for their privacy policy." The official policy stays one tap away as "gawk's privacy policy", because the app itself is gawk's. |

The diagnostics switch's footer links to the same document as Settings,
since diagnostics go to the selected server's operator.

## 6. App Store privacy labels and `PrivacyInfo.xcprivacy`

Apple counts data as "collected" when it leaves the device and is kept
longer than needed to serve the request in real time. With OD12:

| Apple data type | Collected | Linked to you | Tracking | Purpose | Why (§3) |
|---|---|---|---|---|---|
| **User ID** (screen name) | Yes | Yes | No | App Functionality | Nickname: kept 72 h in `gawk-admin` activity rows and sent to webhooks |
| **Performance Data** | Yes | No | No | App Functionality | Opt-in broadcaster diagnostics, kept 30 days raw. "Not linked" holds with the recurring broadcast HMAC (§3.3): it groups one broadcast's sessions, but it names no person, account or device, and the Operator does not join it to one |
| **Other Diagnostic Data** | Yes | No | No | App Functionality | Error messages and the encoder name in the same reports |
| Audio Data, Photos or Videos, Other User Content | No | — | — | — | Relayed in real time; in-memory caches only; screening keeps scores, not frames |
| *R100 report notes* | **Open, for the owner at RB6** | | | | From RB6, the iOS app sends a report's free-text note (≤ 280 characters), kept forever with the reporter's nickname. That is likely Other User Content (or Customer Support), collected and linked. OD12 fixed today's list; the label for notes is decided with RB6 and lands in §6, the plist list and the App Store entry together (§11) |
| Crash Data | No | — | — | — | No crash reporter, no MetricKit |
| Contact Info, Location, Device ID, Usage Data, Browsing, Search, Purchases, Financial, Health, Sensitive, Contacts | No | — | — | — | Not handled. IP addresses: no Apple category, no location derived (OD12) |
| Tracking (`NSPrivacyTracking`) | No | | | | No tracking domains, no SDKs |

`PrivacyInfo.xcprivacy` declares the same three
`NSPrivacyCollectedDataTypes` (`NSPrivacyCollectedDataTypeUserID` linked,
`…PerformanceData` and `…OtherDiagnosticData` not linked; each
`NSPrivacyCollectedDataTypePurposeAppFunctionality`, tracking false).
Required-reason APIs such as UserDefaults belong to the sibling PR and
aren't decided here.

The Android app is sideloaded (docs/99 OD7), so there is no Play Data
safety form yet. When the Play milestone comes, its form starts from
this table.

## 7. Terms §7 (OD3)

`BundledTerms.tsx` §7 becomes:

- the recording paragraph: present operation, not a warranty (docs/29
  D3); camera pictures not kept. Its parenthetical that IP addresses "may
  appear transiently in operational logs" goes: the policy states log and
  ban retention, and "transiently" contradicts 30 days and indefinite bans;
- one sentence: "How the Service handles personal data — what it keeps,
  for how long, and your rights — is described in the **Privacy Policy**",
  linking `#/privacy`.

The diagnostics paragraph (with its wrong "14 days") and the updater
paragraph go. They live in the policy now. §13's contact line is
unchanged. `BUNDLED_TERMS_VERSION` is bumped, which re-prompts web
broadcasters once (docs/29 D7), and docs/29 §11 gains the revision row.
The native apps don't gate on these terms; their R100 agreement (docs/103
OD18–OD19) is to the app's community rules and each server's own terms,
and is versioned separately.

## 8. Chunks and acceptance criteria

Each chunk lands test-first (`CODE-REVIEW.md`).

### PY1 — The privacy page in `gawk-app`

| Goal | Verified by |
|---|---|
| `#/privacy` parses and renders `BundledPrivacy` in the terms chrome, with the four placeholders filled | `routing.test.ts`; component test |
| `privacyUrl` override renders sanitized; 404, error or timeout falls back to bundled; never blank; no fetch at boot | `PrivacyPage` test with mocked fetch (ok / 404 / reject); boot test asserts no `/privacy.html` request |
| No client sends a publish secret to a party relay it was switched to, on any route (broadcast, room, call); the policy's section 7 rests on it | a test per client; PY1 does not ship until it passes |
| Every R100-gated piece ships only with its chunk, each marked *[with …]* before the words it gates: the reports paragraph and the participant-ban sentence (section 4, RB4/RB8), the reports legal basis (section 12, RB4) and the blocked-list clause (section 7, RB5). PY1 before them omits all four | content review; a `BundledPrivacy` test keyed to R100's report notice support |
| `logRetention` unset reads "for as long as the Operator's logging system keeps them" | component test |
| Links: landing footer, broadcaster Settings, viewer "⋮" menu (new tab, as terms), and the call lobby's and start card's diagnostics box | component tests per surface |
| Chart: `config.privacyVersion/privacyUrl/privacyHtml/logRetention`, ConfigMap mount over `public/privacy.html`; README lists the defaults the bundled text asserts (§5.1) | `helm lint` and template render; README review |
| The text matches §4 and every clause traces to a §3 row | clause-by-clause review recorded in the PR |

### PY2 — Terms §7 points at the policy

| Goal | Verified by |
|---|---|
| §7 is the recording paragraph plus the policy link; the diagnostics and updater paragraphs are gone | content review; `BundledTerms` test asserts the `#/privacy` link, no "14 days" and no "transiently" |
| `BUNDLED_TERMS_VERSION` bumped; an earlier acceptance re-prompts | existing `acceptance.test.ts` with the new version |
| docs/29 §11 gains the row | doc review |

### PY3 — Relay knob and `RelayIdentity` field (after R100 RB1–RB2)

| Goal | Verified by |
|---|---|
| `-privacy-url` reaches production: flags, `GAWK_*`, Helm, in `registryOptions` for both binaries | options test asserting each source; chart template render |
| Invalid URLs fail startup | config test (http, userinfo, > 200 bytes, non-ASCII) |
| Unset sends R100's bytes exactly | golden vector equals R100's |
| Fields encode and parse as §5.2 in Go, TS and Rust, vectors byte-identical | the three wire suites over shared vectors; `rust-core.yml` runs in the PR |
| A bad URL drops only that URL | parser tests in each copy |
| Web server picker shows the privacy link beside R100's terms link | `gawk-app` picker test |

### PY4 — iOS

| Goal | Verified by |
|---|---|
| Settings → About gains "Privacy policy", resolved per §5.3 for the selected server | `gawk-client` test of the resolution; Swift UI test |
| The "Send diagnostics" footer links to the policy | UI test |
| A link opens in the system browser, never a web view | code review; UI test asserts `openURL` |
| `gawk-ios/` commit in the PR (core-coupling rule, `CONTRIBUTING.md`) | `core-coupling` check |

### PY5 — Android

| Goal | Verified by |
|---|---|
| Settings → About gains "Privacy policy", resolved per §5.3 (its missing terms link comes with R100's RB7) | Compose test; shared `gawk-client` test |
| Settings probes the selected server's `/echo` and keeps its identity URLs; today Android probes only inside the add/edit dialog and keeps a display string. `ServerProbe`/`ProbeResult` carry the URLs | Kotlin test with a fake probe; `gawk-client` probe test |
| The diagnostics footer links to the policy | Compose test |
| `gawk-android/` commit in the PR | `core-coupling` check |

### PY6 — Desktop broadcasters

| Goal | Verified by |
|---|---|
| The Ready-page footer shows "Privacy" beside "Terms", resolved per §5.3 for privacy; terms stay `<app URL>/#/terms` unless R100 changes them | `ui` crate test of the resolver |
| The Diagnostics caption links to the policy | `main.slint` review; manual on Windows (cross-built) |
| One shared `main.slint`, no fork (docs/54 D11) | code review |

### PY7 — Labels and the privacy manifest agree

| Goal | Verified by |
|---|---|
| `PrivacyInfo.xcprivacy` declares exactly §6's types (three today; the report-notes row joins when RB6 ships, as the owner decides it) with §6's linked/tracking/purpose values | `ios.yml` step parsing the plist against a checked-in list derived from §6 |
| §6 is the one source: changing a type means changing §6, the list and the policy text in one PR | PR template line; §9 rule |

### PY8 — The official deployment (owner)

| Goal | Verified by |
|---|---|
| `Tuhis/ioio`: `gawk-app` `operatorName: Tuhis Media`, `operatorContact: info@tuhismedia.fi`, `logRetention: 30 days`; `gawk-server` `privacyUrl`/`termsUrl` set to `https://gawk.ioio.fi/#/privacy` and `#/terms` | page shows them; an iOS probe of the default server shows the advertised links |
| App Store Connect: Privacy Policy URL `https://gawk.ioio.fi/#/privacy`; labels as §6, with the report-notes row decided by the owner before an entry that includes RB6 (R100 RB10) | owner's entry; screenshot in the R101 status |
| Murmur's own data store holds no long-lived per-user IP beyond its logs, and whether murmur's log lines carry user names (which would put nicknames in the 30-day logs; policy section 2 then says so) (unchecked today, §11) | owner reads the murmur DB and a day of its logs once; the result recorded here |

### PY9 — Self-hosting docs

| Goal | Verified by |
|---|---|
| `docs/self-hosting.md` covers the privacy page, its override, the relay URLs, and the defaults the bundled text states | doc review |
| Chart READMEs for `gawk-app` and `gawk-server` document the new values | doc review |

## 9. Keeping the policy true

The policy states facts §3 checked. A PR that changes one of them —
a retention default, a new stored field, a new diagnostics field, a
change to a client's diagnostics default, a new third party — updates
§3, the §4 text, `BundledPrivacy`, §6 and the plist when a label changes,
and adds a §10 row with a new `BUNDLED_PRIVACY_VERSION`. `CODE-REVIEW.md`
gains this as a rule in PY1. Diagnostics are the likeliest to drift:
`gawk-telemetry` keeps unknown fields verbatim (`schema/fields.go`), so a
new stats field reaches storage without the server noticing.

## 10. Revisions of the bundled text

| Version | What changed |
|---|---|
| (PY1's date) | First version, from §4. |

## 11. Open items and non-goals

- **Murmur's own database** — unchecked whether it keeps per-user
  addresses beyond its log for unregistered web users (PY8).
- **Ban IP retention** stays indefinite by owner decision (OD9). If the
  owner revisits it, dropping a ban's IP 30 days after the ban ends is a
  `gawk-admin` migration plus a pruning tick, and a §10 row.
- **Desktop secrets in plain text on macOS and Linux** (§3.2) are stated
  as fact, not fixed here. Moving them to the Keychain or Secret Service
  is a separate desktop change.
- **The web call box still says "Send anonymous diagnostics"**
  (`lobbyCopy.ts`, `DIAGNOSTICS_LABEL`). OD11 kept the label, while the
  policy avoids the word, because the records are pseudonymous. Renaming
  it to "Send diagnostics", as iOS and Android say, is a one-line copy
  change for the owner to decide; the policy quotes whatever the label is.
- **No in-app "forget everything"**. iOS Keychain items and the desktop
  settings file outlive removing the app (policy section 7). An in-app
  action that clears every credential would make deletion one step on
  every client.
- **The App Store label for R100 report notes** (§6) is decided with RB6.
- **R100's reports and blocks** are stated now (§3.1 row, policy
  section 4, section 7) and ship in the policy with RB4, RB5 and RB8.
  If R100's design changes before it is built, §9's rule applies to it.
- **Not in scope**: a cookie banner (no cookies); consent prompts for web
  or desktop diagnostics (OD11); a Finnish translation (OD15); the Play
  Store Data safety form (docs/99 OD7); any change to what is collected or
  kept.
