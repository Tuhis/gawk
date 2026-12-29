-- R100 (docs/103 D8–D12, §5.5): viewers' reports, folded into incidents.
--
-- Expand-only, like every migration here: three new tables and nothing the
-- previous release reads, so a rollback is redeploying the older image and
-- nothing else. Forward-only, and immutable once merged (docs/42 §4.15).
--
-- Everything is kept (OD27): incident rows, every report, its note, the
-- reporter's nickname and keyed hash. No table here holds an address. The
-- reporter's address is hashed and dropped on ingest (D10); a participant's
-- address, read for Remove and ban (D15), goes into the `bans` row as every
-- IP ban does, and nowhere else.

-- report_incidents: one row per incident (D11). `keys` is the incident's key
-- set — `b:<broadcastId>`, `p:<room>:<epoch>:<participantId>` and
-- `v:<room>:<mumble name>` — and a report joins the oldest unresolved
-- incident sharing any of its keys.
CREATE TABLE report_incidents (
  id                bigserial PRIMARY KEY,
  keys              text[] NOT NULL,
  state             text NOT NULL CHECK (state IN ('open','acknowledged','resolved')),
  resolution        text CHECK (resolution IN ('dismissed','killed','banned','removed','removed_banned')),
  resolution_reason text,
  target_kind       text NOT NULL CHECK (target_kind IN ('stream','person','voiceUser')),
  broadcast_ids     text[] NOT NULL DEFAULT '{}', -- raw; portal-only and the event's data (docs/52 D9)
  room_code         text NOT NULL DEFAULT '',     -- raw, normalized; '' for a standalone stream
  room_epoch        bigint NOT NULL DEFAULT 0,
  participant_id    int,
  voice_name        text NOT NULL DEFAULT '',
  target_nickname   text NOT NULL DEFAULT '',
  categories        text[] NOT NULL,
  note              text NOT NULL DEFAULT '',     -- the newest non-empty note
  report_count      int NOT NULL,
  reporters         int NOT NULL,
  first_report_at   timestamptz NOT NULL,
  last_report_at    timestamptz NOT NULL,
  acknowledged_at   timestamptz,
  acknowledged_by   text,
  resolved_at       timestamptz,
  resolved_by       text,
  reminders         int NOT NULL DEFAULT 0,
  last_paged_at     timestamptz NOT NULL,
  -- The leader's last verdict on whether the target is still live (D12):
  -- re-paging stops while it is false, and the portal says so.
  target_live       boolean NOT NULL DEFAULT true,
  live_checked_at   timestamptz
);
CREATE INDEX report_incidents_unresolved_keys
  ON report_incidents USING gin (keys) WHERE state <> 'resolved';
CREATE INDEX report_incidents_state ON report_incidents (state, id DESC);

-- reports: every report an incident absorbed. (pod, boot, seq) is the
-- record's identity on the relay that queued it, so a page read twice across
-- a leader handover is stored once (D9).
CREATE TABLE reports (
  id                bigserial PRIMARY KEY,
  incident_id       bigint NOT NULL REFERENCES report_incidents (id),
  category          text NOT NULL CHECK (category IN ('sexual','violence','harassment','spam','illegal','other')),
  note              text NOT NULL DEFAULT '',
  target_kind       text NOT NULL CHECK (target_kind IN ('stream','person','voiceUser')),
  broadcast_ids     text[] NOT NULL DEFAULT '{}',
  participant_id    int,
  voice_name        text NOT NULL DEFAULT '',
  target_nickname   text NOT NULL DEFAULT '',
  voice_live        boolean NOT NULL DEFAULT false,
  reporter_hash     text NOT NULL DEFAULT '',     -- HMAC-SHA256(-report-hash-key, address), 16 hex; never the address
  reporter_nickname text NOT NULL DEFAULT '',
  pod               text NOT NULL,
  boot              text NOT NULL,
  seq               bigint NOT NULL,
  received_at       timestamptz NOT NULL,
  UNIQUE (pod, boot, seq)
);
CREATE INDEX reports_incident ON reports (incident_id, id);

-- report_scan_cursor: the leader's place in each relay pod's queue (D9). A
-- new boot ID restarts the pod's sequence from 0.
CREATE TABLE report_scan_cursor (
  pod        text PRIMARY KEY,
  boot       text NOT NULL,
  seq        bigint NOT NULL,
  updated_at timestamptz NOT NULL
);
