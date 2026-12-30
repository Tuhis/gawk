# R103 — Broadcasts by room

**Status**: designed and approved 2026-12-30 with the owner (OD1–OD5);
BG1–BG5 implemented the same day. BG6, the owner's pass, is open.

**Scope**: `gawk-admin` only: `GET /api/v1/broadcasts`, the Broadcasts and
Rooms views, and the event-bus consumer. No change to the relay, the wire,
the bus, any other client, or the database schema.

**Closes**: docs/51 D7's open question, the page a bus-fed live view was
kept for. The answer is that it needs no live view (§3 D7).

**Mockups**: the "Chosen" row of
[the design canvas](https://claude.ai/artifact/1p5JXRNuRMMfWMgq9K2B2W)
(private to the owner). The four directions not taken are on it too (§8).

## 1. Why, and what "done" means

R50 kept the latest viewer count and room update in `gawk-admin`'s memory so
that a later milestone could show the fleet live. Working out that page with
the owner (2026-12-30) showed three things:

- Broadcasts already refreshes every 5 s from the relay scan, and the relays
  send viewer counts on the bus at most every 5 s. A bus-fed page would be
  no fresher.
- What an operator can't see today is **which streams belong together and who
  is there**. Broadcasts is a flat table; the people are on Rooms, one
  expanded row at a time, and Rooms doesn't refresh.
- The fleet is small: a 30-day peak of about 12 broadcasts, 48 viewers and 7
  rooms on the reference deployment (Prometheus, 2026-12-30). It fits one
  page.

So the page to improve is the one the operator already lands on.

### Milestone acceptance criteria

| Goal | Verified by |
|---|---|
| Broadcasts groups streams by room by default, with the room's name, kind and people | BG3 view tests; BG6 |
| Every action, link, filter and dialog on Broadcasts works in both layouts | The existing `BroadcastsView.test.tsx` and `BroadcastsView.flags.test.tsx` cases run in both |
| A flagged stream is above every group, and no filter or layout hides it | BG3 view test |
| A stream is never shown as "outside rooms" when the portal doesn't know | BG2 API tests, BG3 view test |
| Missing events are named on the page, on either replica, in the cases D6 lists | BG4 API tests with two consumers on one stream |
| With the bus off, no "Just now" line and no warning | BG4 API and view tests |
| `gawk-admin` holds no bus-fed live view | BG1: `grep` finds no `LiveEntry`; ingest tests unchanged |
| Rooms refreshes itself without disturbing an open dialog or the one-time secret | BG5 view tests |

## 2. Owner decisions (2026-12-30)

| # | Question | Decision |
|---|---|---|
| OD1 | A new live page, or a better Broadcasts page? | **A better Broadcasts page**, picked from five drawn directions as the most useful. |
| OD2 | Is grouping by room the default? | **Yes**, and the browser remembers the last choice. |
| OD3 | Keep the in-memory live view (kept on 2026-12-29 for this page)? | **Delete it.** The relays keep publishing the two update types. |
| OD4 | Should Rooms and Events refresh themselves? | **Rooms yes, Events no**: new rows would move the list under someone reading it. |
| OD5 | Rooms with no streams? | They stay on the Rooms page only. |

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **The relay scan stays the source of truth**, as docs/51 D7 has it. The room grouping comes from the same `relayscan` snapshot as the rows. | One snapshot already holds broadcasts and rooms with attachments and participants. Joining them in one response means a stream can't jump groups because two requests saw two moments. |
| D2 | **The server does the join.** Each broadcast row gains `room` (a room's name) and the page gains `rooms`, one entry per room that has a row, plus `roomsKnown`. All additive (§4). | The precedence rules in D3 belong in one tested place, and any API client gets them. |
| D3 | **Which room a stream is in**, in order: a camera's `cameraRoom`; the scan's room attachments; the `Room` CR's `status.attachments`. The CRs are listed **only** when some pod's rooms didn't answer, or a broadcast is attached to two rooms. A broadcast may be on its PoP's party wall *and* in one ordinary room (docs/76 OD17): the ordinary room wins, told apart by the CR's `spec.pop`. A stream only on its wall groups under the wall. | The CR still names the room when its home pod is down, so the group keeps its title and only its people are unknown. Listing CRs on every 5 s poll would cost a Kubernetes API call for a healthy fleet that doesn't need it. |
| D4 | **Unknown is said, never guessed.** A room known only from its CR shows "people unknown". `roomsKnown` is false when a pod's rooms didn't answer (or the enumeration was partial) **and** the CRs can't be read either, because the list failed, a CR in it was unreadable, or the portal's rooms feature is off; then a stream without a room goes under **Room unknown**, not **Outside rooms**. | The view's standing rule: absence of knowledge must not read as knowledge of absence. A rooms-file room has no CR, so if its home pod is down its streams read as outside rooms while the "pods answered" warning shows. Accepted: rooms-file rooms are a relay without Kubernetes, which has no second pod. |
| D5 | **"Just now" reads stored activity**, through the existing `GET /api/v1/events` with `category=activity` and `type` filters: broadcast started and ended, room opened, participant joined and left. The newest five from the last 15 minutes, with their stored `summary`. | The rows are in Postgres, so both replicas answer the same. Participant updates (a nickname, a microphone) are too frequent to be news. |
| D6 | **Feed health is worked out per request, by any replica**, from two checks (§5): the durable consumer's backlog, and streams in the scan that have no stored start event. It never uses the leader's memory. | `Consumer.Health()` is only filled in on the leader, and the chart runs two replicas, so half of all requests would read "stream not created yet". |
| D7 | **The live view is deleted** (OD3): `LiveEntry`, `Live()`, `remember`, `forgetEnded`, the sweep. The two update types are still acked, still count for `note()` (last seen, gaps) and still use the outcome label `live`. | Nothing reads it, and D1–D6 don't need it. Keeping the label keeps existing metrics continuous. |
| D8 | **"New" means started in the last 10 minutes**, from the row's `startedAt` against the fetch time. | It needs no per-browser memory of what was seen. A stream only an edge pod answered for is never marked, because its age is the edge's. `startedAt` is when the origin pod registered the broadcast, so a relay restart can mark old streams new for 10 minutes. Accepted. |
| D9 | **The layout choice is per browser** (`localStorage`), failing open to "By room". | It is a display preference, not deployment state. |

## 4. API

`GET /api/v1/broadcasts`, all additive:

```jsonc
{
  "broadcasts": [
    { "id": "B4WZKE", "room": "friday", /* …unchanged… */ }   // absent: in no known room
  ],
  "rooms": [                       // only rooms named by a row above
    {
      "name": "friday",            // the normalized code, as on /rooms
      "code": "FRIDAY",
      "displayName": "Friday squad",
      "kind": "static",
      "key": "3f9a1c4e7b2d",
      "live": true,                // false: from the CR, people unknown
      "participants": [ /* the /rooms/{name} shape; absent when not live */ ]
    }
  ],
  "roomsKnown": true,              // false: a row with no room may be in one
  "activity": { "state": "ok" },   // absent: the bus is off
  "podsResolved": 3,
  "podsAnswered": 3
}
```

`activity.state` is `ok`, `behind` or `unknown` (§5). Room codes and
nicknames are already on this portal's authenticated API
(`GET /api/v1/rooms/{name}`), so this exposes nothing new. Nothing here is
logged or put on the bus.

`openapi.yaml` describes the new fields in the same PR.

## 5. When events stop

The stream list never depends on events. Only "Just now" does.

| State | When | "Just now" says |
|---|---|---|
| absent | `-eventbus-url` is empty | No line at all |
| `ok` | Neither check below fires | The events, or "Nothing in the last 15 minutes." |
| `behind` | The durable consumer has messages waiting, has either acknowledged none for over 60 s or had to redeliver one, and is at the same position when this replica looks again; or a stream whose origin answered the scan started 1–10 minutes ago and has no stored `broadcast.started` since its `startedAt` | "Recent events may be missing." and then the events it has |
| `unknown` | This replica can't reach NATS or read the consumer, or Postgres is unreachable | The same line |

- The backlog check catches a `gawk-admin` that isn't consuming. The
  missing-start check catches a relay that isn't publishing, and a stream
  whose event was dropped.
- `broadcast.started` is published on every publisher claim, including a
  reclaim after a relay restart, so a restart doesn't trip the second check.
  BG4 proves this against a real relay before the check ships.
- The check runs alongside the relay scan, and the `Room` CR list (D3) gets
  one second, so an outage that takes a relay pod, NATS and the API server
  together still answers inside the page's 5 s poll.
- The result is cached for 5 s per replica, so open tabs don't multiply calls
  to NATS.
- The backlog check needs two looks at the same acknowledgement position,
  because after a quiet minute the first message of the next burst looks like
  a stall. So the warning appears 5–10 s after the page is opened on a stalled
  bus, and it can show briefly while a restarted leader catches up.
- **What it can't see**: a relay that stops publishing while no stream starts.
  A join lost then is not noticed until the next stream. The bus has no
  heartbeat, and adding one is a relay change this milestone doesn't make.

## 6. The page

From the top:

1. The head as today, with a **By room | One list** control. It is hidden
   when no stream is in a room and `roomsKnown` is true.
2. The warnings of today, unchanged, including "2 of 3 relay pods answered".
3. **Just now**, with a link to Events.
4. Flags whose broadcast the scan missed, then flagged streams with their flag
   strip, exactly as pinned today. A flagged stream in a room says "in room
   Friday squad" and is not repeated in its group.
5. **Room unknown**, when `roomsKnown` is false and it has rows.
6. **Outside rooms**, when it has rows.
7. One group per room, in the Rooms page's order (static first, then newest).
   The heading has the name (or the code), the kind, the people (eight names,
   then "and 4 more") and a link to the room on the Rooms page.

It is one table, with a heading row per group, so the columns line up from
group to group (the mockup drew a table per group). It has today's columns. The filter keeps its meaning (ID, key, IP,
PoP) and hides groups with no match; `?key=` links land as they do now. "One
list" is today's table with an "in room" line on streams that have one, as
cameras have now. The shared-IP check in the ban dialog still gets the whole
fleet.

**Rooms** refreshes every 5 s, the expanded roster with it. A refresh never
closes a dialog, resets a typed filter or removes the one-time secret panel.

## 7. Chunks

| Chunk | Contents | Acceptance |
|---|---|---|
| **BG1** | Delete the live view (D7); the comments in `eventbus.go`, `activity.go` and the metric's help text; docs/51 D7's note marked done | `grep -rn "LiveEntry\|forgetEnded" gawk-admin` is empty. A test publishes both update types: they are acked, not stored, counted as `live`, and move the pod's last-seen time and sequence. The other `eventbus` tests pass unedited, apart from those that tested the live view itself |
| **BG2** | The room join (D2–D4) in `internal/api`, `openapi.yaml`, the UI's types | API tests: a stream in a room; outside; a camera; on a wall only; on a wall and in a room; home pod down with the CR readable (`live: false`, no participants); home pod down with the CR list failing (`roomsKnown: false`); rooms feature off. A healthy fleet makes **zero** CR list calls, asserted with a counting fake. The OpenAPI contract tests pass |
| **BG3** | The grouped layout, the control, the "new" badge (§6, D8, D9) | View tests: group order; empty groups hidden; a flagged stream is first, once, and survives a filter that doesn't match it; "Room unknown" and "Outside rooms" are never confused; "people unknown"; nine or more names are cut; the choice survives a reload and a blocked `localStorage`; the existing Broadcasts tests pass in both layouts. Usable at 390 px wide |
| **BG4** | "Just now" and feed health (D5, D6, §5) | API tests against the embedded NATS server and Postgres: `ok`; `behind` from a stalled consumer; `behind` from a missing start event; `unknown` with NATS down; absent with the bus off; a **non-leader** consumer gives the same answer as the leader. A relay restart with a reclaim doesn't give `behind` (compose stack). It works with the reference deployment's NATS permissions (`manageStream: false`), or the extra grant is documented in docs/self-hosting |
| **BG5** | Rooms refreshes itself (OD4) | View tests with a short interval: an open create, voice, rotate or end dialog, a typed filter, an expanded row and the secret panel all survive three refreshes |
| **BG6** | Owner's pass on the reference deployment | The owner opens the page with a room and a loose stream live, joins and leaves, switches layouts, and restarts one relay pod while watching. `gawk-admin/README.md` and ROADMAP updated |

Order: BG1 stands alone; BG2, then BG3; BG4 after BG3; BG5 stands alone.

## 8. Considered and not taken

- **A bus-fed live page.** No fresher than the scan, empty on the replica
  that isn't the leader, holds only one stream per room, and looks quiet when
  it is broken.
- **A read-only "Live" page** with totals, rooms and activity. It repeats
  Broadcasts without its actions.
- **A picture wall.** Screening frames are never exposed (docs/71 D8), and
  showing them would be a privacy decision of its own.
- **A timeline** of streams, joins and gaps over the last hours. The strongest
  of the others: nothing shows it today, and the stored events would feed it.
  Not part of this milestone.
- **A relay-by-stream view.** Little to see with three pods and about a dozen
  streams.
- **Pushing updates** (SSE or WebSocket). Nothing on this page needs to be
  fresher than 5 s.
