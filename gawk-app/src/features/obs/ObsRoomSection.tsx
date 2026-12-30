// R99 (docs/102 §5.3, canvas board 5): the OBS page's "Show it in a room".
//
// The page never joins a room itself: it hands over to the room view, which
// keeps the OBS stream in the room as this person's (useObsShare). Join arms
// the room's code and opens it (a link's grant goes to the tab's grant
// stash, as a room link's does). Create a new room mints a room from the
// OBS broadcast, which the relay allows only while it is live (docs/44
// §4.4): before that it waits as a chip, and the page creates it on the
// first live poll (ObsKeyFlow, `pendingCreate`).

import { useState } from 'react';
import s from './obs.module.css';
import { Button } from '../../ui/Button';
import { parseRoomLink } from '../../lib/roomCode';
import { relayQuerySuffix } from '../../lib/shareLink';
import { parseGrant, stashGrant } from '../room/grantHandoff';
import { writeObsArmed } from './obsRoom';

export const OBS_ROOM_TITLE = 'Show it in a room';
export const OBS_ROOM_FIELD_LABEL = 'Room code or link';
export const OBS_ROOM_JOIN_LABEL = 'Join';
export const OBS_ROOM_CREATE_LABEL = 'Create a new room';
export const OBS_ROOM_NOTE = 'Opens the room here. Your stream joins it each time OBS goes live, while the room stays open in this browser.';
export const OBS_ROOM_PENDING = 'Creates a room when OBS is live';
export const OBS_ROOM_BAD_CODE = 'That isn’t a room code or a room link.';

// Where Create a new room goes: the room starter (App's `obs-room` route).
export function obsRoomStarterHash(): string {
  return `#/broadcast/obs/room${relayQuerySuffix()}`;
}

// Join: arm the room and open it.
export function joinRoomWithObs(input: string): boolean {
  const parsed = parseRoomLink(input);
  if (parsed === null) return false;
  if (parsed.grant !== null) {
    const grant = parseGrant(parsed.grant);
    if (grant !== null) stashGrant(parsed.code, grant);
  }
  writeObsArmed(parsed.code, true);
  window.location.hash = `#/room/${encodeURIComponent(parsed.code)}${relayQuerySuffix()}`;
  return true;
}

export function ObsRoomSection({
  live,
  pendingCreate,
  onCreate,
  onDismissCreate,
}: {
  live: boolean;
  pendingCreate: boolean;
  onCreate: () => void;
  onDismissCreate: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const echo = draft.trim() !== '' ? parseRoomLink(draft) : null;
  return (
    <section className={s.roomBox} aria-labelledby="obs-room">
      <h2 className={s.boxTitle} id="obs-room">
        {OBS_ROOM_TITLE}
      </h2>
      <form
        className={s.pasteForm}
        onSubmit={(e) => {
          e.preventDefault();
          if (!joinRoomWithObs(draft)) setError(OBS_ROOM_BAD_CODE);
        }}
      >
        <input
          className={s.input}
          aria-label={OBS_ROOM_FIELD_LABEL}
          placeholder={OBS_ROOM_FIELD_LABEL}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          autoComplete="off"
          spellCheck={false}
        />
        <Button type="submit" variant="secondary" disabled={draft.trim() === ''}>
          {OBS_ROOM_JOIN_LABEL}
        </Button>
      </form>
      {echo !== null && (
        <p className={s.roomEcho}>
          Room <code>{echo.code}</code>
          {echo.grant !== null && ' · key included'}
        </p>
      )}
      {error && (
        <p className={s.error} role="alert">
          {error}
        </p>
      )}
      {pendingCreate ? (
        <p className={s.roomPending} role="status" data-testid="obs-room-pending">
          <span className={s.pulse} aria-hidden="true" />
          {OBS_ROOM_PENDING}
          <button type="button" className={s.linkBtn} onClick={onDismissCreate}>
            Cancel
          </button>
        </p>
      ) : (
        <div className={s.roomOr}>
          <span className={s.hint}>or</span>
          <Button variant="secondary" onClick={onCreate} data-testid="obs-room-create">
            {OBS_ROOM_CREATE_LABEL}
          </Button>
          {!live && <span className={s.hint}>Made when OBS is live.</span>}
        </div>
      )}
      <p className={s.roomNote}>{OBS_ROOM_NOTE}</p>
    </section>
  );
}
