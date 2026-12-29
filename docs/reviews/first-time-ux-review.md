# UX Review — the web app for someone who has never seen it

**Date:** 2026-12-29
**Scope:** `gawk-app` as a first-time visitor meets it, at 1280×760 and
390×844 / 360×640: the start page, joining by code or link, starting a
stream, a room, a call, and what each says when something fails.
**Method:** Chromium driven by Playwright against a local relay, reading
every screen as someone who knows no gawk vocabulary; contrast computed from
the theme's tokens. The screen picker was simulated.

**Not covered:** real first-time users, the native apps, Firefox and Safari.

## Findings and what changed

| # | Finding | Change | Verified by |
|---|---|---|---|
| F1 | The start page never said what gawk is. Its loudest control was a disabled Join; starting a stream or call was a faint link. | The bolt, the name large and one line, "Let your friends gawk at your screen."; "Start a stream" and "Start a call" are buttons, and the bright one is Start a stream until a code is complete, then Join. The "enter the 6-character code" hint is gone: the heading and six boxes say it. | `LandingPage.test.tsx` |
| F2 | The code box truncated: a pasted link joined a wrong code, a leading space cost the last character, and `0 O 1 I L` vanished silently. | `findBroadcastId` reads the code out of pasted text, a pasted link is followed, and an unusable character says why. | `CodeInput.test.tsx`, `LandingPage.test.tsx` |
| F3 | After going live, the code was only a small chip that fades with the controls. | An invite card (code, link, QR code) until someone watches or it is closed. In a room it carries the room's link. | `BroadcasterScreen.test.tsx` |
| F4 | Closing the screen picker read "Couldn't start / Permission denied"; an unreachable server read "Streamer offline". | While the browser asks what to share, the page says to choose there (a dialog in a room, with Cancel); no choice gives "Nothing was shared", why, and what to do, in a room too; a macOS block names the setting; an unanswered `/echo` probe gives "Can't reach the server". | `BroadcasterScreen.test.tsx`, `RoomScreen.call.test.tsx`, `ViewerScreen.test.tsx`, `probe.test.ts` |
| F5 | Nothing said what a room is or that it exists. Later the same day the owner made a room with voice the default for a stream ([docs/44](../44-rooms.md)). | A chip under Start says "Creates a new room", with an X. Settings opens with the choice behind it, "When you go live": create a room, join a friend's or none, each in a sentence (the separate Room sheet is gone), and the sharing tips have a line on it. | `BroadcasterScreen.test.tsx` |
| F6 | A call spoke of streaming: "0 streaming · 2 watching", "Nobody is streaming yet", and a second start button beside the call bar. | "2 in the call", "Nobody is sharing yet", and the card points at the call bar. | `RoomCards.test.tsx`, `RoomScreen.call.test.tsx`, `Chips.test.tsx` |
| F7 | Expert controls competed: encoder settings mid-sheet, two unlabelled codes and two adjacent red exits in a hosted room. | Advanced is folded and last (open when something in it is set); chips read "Stream CODE" and "Room CODE"; only Stop is red. | `BroadcasterScreen.test.tsx`, `BroadcasterScreen.room.test.tsx` |
| F8 | Small text used `--faint` at 3.4:1. | `--faint` is `#868d99`, at least 4.5:1 on every surface. | `styles/faintContrast.test.ts` |
| F9 | On a phone the footer with a contact address ran under the Server chip. | The chip and footer are in the page's flow. | Screenshots at 390×844 and 360×640 |

## Kept on purpose

- The start card's desktop-app link and the OBS line under it:
  [docs/69](../69-desktop-handoff.md) and [docs/83](../83-whip-ingest.md)
  settle their places.
- The failed viewer page keeps its ERROR badge and its controls.
- The invite card covers the middle of the broadcaster's own preview, never
  what viewers see.
