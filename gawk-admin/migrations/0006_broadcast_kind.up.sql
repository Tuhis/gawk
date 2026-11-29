-- R89 CM7 (docs/93 D23): what a screened broadcast is, when it is not a
-- stream. `camera` for a room camera; '' for a stream, for every row written
-- before this migration and for every row a sampler older than R89 reports.
--
-- Expand-only: two new columns with a default, nothing the previous release
-- reads or writes differently, so rolling back is redeploying the older image.
-- Forward-only, and immutable once merged (docs/42 §4.15).

-- A flag says it is a camera's, so the portal can label it and a list can be
-- read by kind. The same value is in `body` (the sampler's POST); the column
-- is what a query filters on.
ALTER TABLE content_flags
  ADD COLUMN kind text NOT NULL DEFAULT '';

-- A session says it is a camera's, so a replay can report cameras apart from
-- streams: that comparison is how cameras are calibrated (docs/93 §11).
ALTER TABLE screening_sessions
  ADD COLUMN kind text NOT NULL DEFAULT '';

-- The flag list by kind, newest first.
CREATE INDEX content_flags_kind ON content_flags (kind, id DESC) WHERE kind <> '';
