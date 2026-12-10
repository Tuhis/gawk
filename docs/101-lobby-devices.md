# R98 — Your microphone and camera in the lobby

**Status**: implemented 2026-12-09 (LP1–LP4) in one PR. Left: LP5, the
owner's pass on the reference deployment. The owner decisions OD1–OD3
(§2) were taken on 2026-12-09.

**Scope**: the web app's call lobby (`CallLobby`), the start card
(`CallStart`) and the knock's waiting page, plus the two places in the
call that start the microphone and the camera (`useCallVoice`,
`useRoomCameraHost`) and the microphone's capture constraints. No change
to the relay, the wire, the bridge, the camera or voice pipelines, the
iOS app or the desktop broadcasters.

**Revises**: docs/95 CL9's lobby notes ("No microphone and camera
toggles on the lobby's preview, and no camera preview") and §7's
out-of-scope line for them. docs/95 OD4 still holds for the prompt: the
browser is asked only from a tap. The tap can now be in the lobby as
well as in the call.

## 1. Why, and what "done" means

The lobby showed your initial and the line "Your microphone and camera
are off until you turn them on in the call". You could not check that
your camera showed what you meant it to, or that the right microphone
picked you up, before the others saw and heard you. Every mainstream call
app has this check before you join. The owner asked for it on
2026-12-09.

### Milestone acceptance criteria

| Goal | Verified by |
|---|---|
| The lobby and the start card have a microphone and a camera toggle on the preview, each with a device picker once the browser lists devices | `RoomScreen.lobby.test.tsx` "offers both toggles…", "picks a microphone…"; headless Chromium with fake devices (§8) |
| Nothing is asked of the browser without a tap, unless the device was left on in the last call and the Permissions API already says `granted` | `lobbyDevices.test.ts` "arrival (D2)"; `RoomScreen.lobby.test.tsx` "left on but not yet allowed…", "never … asks the browser for a device" |
| The lobby says only what the controls do not: no hint under the preview or the name, no voice notice (§5.2) | `lobbyCopy.test.ts`; `RoomScreen.lobby.test.tsx` "a call gets the lobby…"; `CallStarter.test.tsx` "says what starting does…" |
| The camera's picture and the microphone's level show while each is on | `RoomScreen.lobby.test.tsx` "the camera tap shows your picture…"; §8 (1280×720 frames, meter moving) |
| What was on at Join is on in the call: the microphone joins unmuted, the camera starts (behind the terms the first time) | `RoomScreen.callVoice.test.tsx` "the lobby's microphone on…" for `prompt` and a missing Permissions API; `RoomCamera.test.tsx` "starts the lobby's camera…", "…waits for the terms…" |
| What was off at Join is off in the call, whatever was remembered | `RoomScreen.callVoice.test.tsx` "the lobby's microphone off joins listening…"; `RoomCamera.test.tsx` "the lobby's camera off…" |
| Join, Start call, Ask to join and leaving the page stop every track the lobby opened | `lobbyDevices.test.ts` "Join (D3)"; `RoomScreen.lobby.test.tsx` "Join lets go of both…", "leaving the lobby another way…"; `CallStarter.test.tsx` |
| A picked microphone is the call's microphone | `voiceCapture.test.ts` "opens the microphone picked in the lobby" |

## 2. Owner decisions (2026-12-09)

| # | Question | Decision |
|---|---|---|
| OD1 | What do the toggles do at Join? | **Carry into the call.** The microphone on joins unmuted, the camera on starts at once (after the terms prompt the first time). Off joins listening with the camera off, as before. |
| OD2 | On arrival, if the microphone or camera was on in the last call and the browser already allows it? | **Open them as they were left**, as Meet does. A toggle is never drawn on unless the device really is open. Where the browser would ask, they wait for a tap. |
| OD3 | Device choice in the lobby? | **Toggles and device pickers**: a caret on each toggle lists the microphones or cameras. The pick is remembered and used in the call. |

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **The preview is local only.** The lobby opens a device with `getUserMedia` and draws it (a `<video>` for the camera, an AnalyserNode level for the microphone). Nothing is encoded, published or attached from the lobby, so no terms prompt, ticket or broadcast exists before Join. | A camera is a broadcast once it is sent (docs/93 D26). A preview isn't sent. |
| D2 | **Restoring on arrival never prompts.** A device is opened by itself only when `gawk:call-mic` is `on` (the microphone) or `gawk:camera-on` is `1` (the camera) AND `navigator.permissions.query` answers `granted` for it. Firefox has no `microphone` or `camera` permission name, so there the lobby always waits for the tap. `enumerateDevices` is called only after a device is open. | OD2, and docs/95 OD4's rule that the browser asks only after a tap. |
| D3 | **Join hands over a word, not the tracks.** At Join (Start call, Ask to join) the lobby stops every track, saves the toggles as the call's last state (`gawk:call-mic`, `gawk:camera-on`), and leaves an in-memory intent (`lobbyIntent.ts`) for that room: the lobby's code, or the start card's call, whose `CallStarter` clears it if it goes without joining. Only that room reads it, once, so a word left behind (a cancelled secret prompt, a failed join) never opens a device in another room. The voice join that the first room state decides takes `mic` and, when it is on, unmutes at once without asking the Permissions API (the lobby opened the microphone in this page, so opening it again cannot prompt, even in Firefox). The camera host takes `camera` on the first joined state and calls the call bar's own `turnOn`, so the first camera still waits for the terms. The lobby's word overrides the remembered state, both ways. | Handing the live `MediaStream` into the voice capture and the camera controller would skip a second `getUserMedia`, but both own their capture's life (noise-mode re-opens, device swaps, the 30 s ticket ordering in docs/93 D7). Re-opening is the same path an Unmute and a Camera click take today. The cost is the camera light blinking once at Join. |
| D4 | **The picked microphone is `gawk:mic-device`**, read by every room's microphone capture as an `ideal` deviceId, so a device that is gone falls back to the default instead of failing the join. The camera keeps `gawk:camera-device` (R89), opened `exact` with the existing fall-back-and-forget. The call has no microphone picker yet; the lobby is where it is picked. | Mirrors the camera's existing preference. `ideal` because a microphone that fails to open makes a call listen-only. |
| D5 | **The lobby lists only real devices.** Chromium's `default` and `communications` aliases are left out of the microphone list, and the caret appears only once more than one device is listed. | The aliases name a device already in the list. |
| D6 | **The knock's waiting page holds no devices.** Ask to join lets go of them like Join, and the page says nothing about them (§5.2). A lobby shown again (declined, cancelled) clears the word and starts afresh. | A knock can wait 10 minutes. A camera light on for all of it, with nobody seeing the picture, would read as a leak. |
| D7 | **Toggles are drawn only where the browser could use them in the call**: the microphone where `voiceCaptureSupported()` and the call has voice, the camera where `cameraSendSupported()`. Without either, the preview is the initial and the old line ("…off until you turn them on in the call…"). | A toggle that can't carry into the call would be a promise. |

## 4. Where it plugs in

- `gawk-app/src/features/room/lobby/lobbyDevices.ts`: the DOM-free controller (open, close, swap, restore, hand-off).
- `lobby/useLobbyDevices.ts`: the page's hook, and `handOffLobbyDevices`.
- `lobby/LobbyPreview.tsx`: the preview, toggles, level meter and pickers. `lobby.module.css` has its styles.
- `lobby/lobbyIntent.ts`: the one-shot word to the call.
- `voice/useCallVoice.ts`: reads `mic`. `camera/RoomCamera.tsx` (`useRoomCameraHost`): reads `camera`.
- `voice/voiceCapture.ts` and `voice/voicePrefs.ts`: `gawk:mic-device` (D4).
- `lobby/lobbyCopy.ts`: the new lines.

## 5. Design

### 5.1 The preview

The preview keeps its 16:9 frame and name chip. The camera's picture
replaces the initial while it is on, mirrored as "Mirror my view" says.
Two round toggles sit over the bottom edge, centred. They look like the
call bar's: struck-through and red when off, filled when on. Each has a
caret once there is a choice of device. The microphone's level is five
bars in the top right while it is on. A refusal or a missing device puts
the call bar's own line for it under the preview. Nothing else is
written under it.

### 5.2 The words (owner, 2026-12-09: "Keep it minimal. Let the intuitive
design guide")

The toggles, the preview and the button say what a sentence used to, so
the lobby, the start card and the waiting page lost every line that only
explained them:

| Where | Before | After |
|---|---|---|
| Under the preview | "Check your microphone and camera here. Nothing is sent until you join, …" (docs/95 CL9's "…off until you turn them on in the call…" where there are no toggles) | nothing |
| Name field | "What should we call you?" and a hint ("Shown to the others in the room. Remembered in this browser; …") | "What should we call you?" (kept: it has the voice), placeholder "Guest" ("Needed to ask" in a call that asks), no hint |
| Voice notice | "You hear the call straight away. The others see you as listening until you unmute." and its variants | nothing: the microphone toggle says it |
| Footer | the camera notice (docs/93 D19) and Terms of use, in a box | Terms of use, a plain line |
| Start card's line (docs/97 OD3) | "You get a link to send. The call stays open while someone is in it." | "You get a link to share." |
| Ask box (docs/100 §5.1) | its label and a second line | its label |
| Lobby that asks (docs/100 §5.2) | "Someone in the call lets you in. They see the name you give." and a name hint | "Someone in the call lets you in." |
| Waiting page (docs/100 §5.3) | what comes on when you are let in; "Keep this page open. The request ends after 10 minutes without an answer." | "Keep this page open." (the 10 minutes are on the expiry card), and two accent rings knocking out from the initial while the request is open, so a quiet wait doesn't look frozen (one still ring under reduced motion) |

The camera notice stays in the call bar's camera settings (docs/95
D15); the lobby has no talk-mode line it needed
to be told apart from (docs/93 D19's reason).

## 6. Risks and prohibitions

- A track must never outlive the lobby: every way out (Join, Start
  call, Ask to join, unmount) stops it, and a stream that arrives after
  the toggle went off is stopped as it arrives (`lobbyDevices.test.ts`).
- The lobby never prompts without a tap (D2). Keep the Permissions API
  check in front of every automatic open.

## 7. Out of scope

- A microphone picker in the call (D4).
- Handing the live tracks into the call (D3).
- The iOS app's lobby (docs/98). It keeps the old behaviour until it is
  revised to match.

## 8. Chunks

| Chunk | What | Acceptance |
|---|---|---|
| **LP1** | `lobbyDevices.ts` controller | Done 2026-12-09. `lobbyDevices.test.ts`: restore only when left on and granted, a tap during the permission check wins, open/close stops tracks, a late stream is stopped, typed errors, an ended track turns the toggle off, a pick is saved and swaps (new stream first), a gone camera falls back and is forgotten, the list skips aliases and is read only after an open, hand-off stops everything and counts a pending open as on |
| **LP2** | Preview UI in the lobby and on the start card; the waiting page's line | Done 2026-12-09. `RoomScreen.lobby.test.tsx` (R98 block and the restore cases), `CallStarter.test.tsx`, `lobbyCopy.test.ts`. Headless Chromium 1255 with fake devices against `vite preview`: no `getUserMedia` before a tap; camera frames 1280×720 in the preview; the meter moves; the picker lists both fake microphones; after a reload with both left on and permission granted, both come back by themselves; 390 px wide lays out in one column |
| **LP3** | The call reads the word (voice and camera) | Done 2026-12-09. `RoomScreen.callVoice.test.tsx` (lobby on with `prompt` and with no Permissions API, lobby off overriding a granted `on`, taken once and with the first joined state even when no join follows, failure falls back to listening with the line); `RoomCamera.test.tsx` (starts once, behind the terms, not without the attach grant, not when off) |
| **LP4** | `gawk:mic-device` in the voice capture | Done 2026-12-09. `voiceCapture.test.ts` (constraints with an `ideal` deviceId; the capture opens the picked microphone) |
| **LP5** | Owner's pass | Open: a call on the reference deployment from a desktop Chromium and Firefox, and a phone |
