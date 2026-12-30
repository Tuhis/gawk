import { Fragment, useCallback, useEffect, useState } from 'react';

import { useApi } from '../auth/AuthContext.tsx';
import { ApiError } from '../api/client.ts';
import type { Room, RoomMumble, RoomParticipant, RoomScreening, RoomWithSecret } from '../api/types.ts';
import { AuthRedirect } from '@gawk/oidc-session';
import { Dialog } from '../components/Dialog.tsx';
import { formatInstant } from '../lib/format.ts';
import { useLoader } from '../lib/useLoader.ts';
import ui from '../styles/ui.module.css';

const REFRESH_MS = 5_000;

/**
 * Room management (R42, docs/44 D20): static rooms are created, gated with a
 * one-time attach secret and deleted here; dynamic rooms are listed and can be
 * ended, which deletes their CR and every relay pod's informer sees it.
 *
 * Raw room codes are on screen, as broadcast IDs are (docs/42 D8, docs/44
 * D16). `?key=` on the route is how a webhook naming a room's HMAC'd key lands
 * on the right row.
 *
 * Since R49 (docs/50 D10) each row shows who is there — counts and a live
 * mark from the room's home relay pod — and expands into the roster and the
 * attachments, fetched from the same `GET /api/v1/rooms/{name}` a bot reads.
 *
 * The attach secret is shown EXACTLY ONCE, in the reveal panel after a create
 * or a rotation. The API has no route that returns it again; an operator who
 * loses it rotates.
 *
 * With R40's screening on, a static room with an attach secret can be exempted
 * from content screening (docs/71 D11): the secret is the trust boundary that
 * makes "my friends' room" a closed lane. Open and dynamic rooms are never
 * offered the toggle, and the server refuses them anyway.
 *
 * Since R79 (docs/80 D13, D14) a static room can have voice on an existing
 * Mumble channel, set on create or later from the row. A dynamic room's
 * voice is the temporary channel its creator asked for: shown, never edited.
 *
 * Since R89 (docs/93 D25) a room has cameras or not. A static room's setting
 * is a checkbox on create and a switch in the same dialog as its voice; a
 * dynamic room's was its creator's choice and is shown, never edited.
 *
 * Since R103 (docs/106 OD4) the list and the expanded roster refresh
 * themselves, as Broadcasts does. A refresh changes only what was loaded: an
 * open dialog, the filter and the one-time secret are this view's own state.
 */
export function RoomsView({
  initialFilter = '',
  screening = false,
  // 0 switches the poll off, as on the broadcasts view.
  refreshMs = REFRESH_MS,
}: {
  initialFilter?: string;
  /** R40: show the screening column and the exemption toggle. */
  screening?: boolean;
  refreshMs?: number;
}) {
  const api = useApi();
  const load = useCallback(() => api.rooms(), [api]);
  const { data, error, loading, reload } = useLoader<Room[]>(load, refreshMs);
  const rooms = data ?? [];

  const [filter, setFilter] = useState(initialFilter);
  // The route key re-asserts itself when it changes to a value, as on the
  // broadcasts view: a second webhook push while the tab is already here.
  useEffect(() => {
    if (initialFilter) setFilter(initialFilter);
  }, [initialFilter]);

  const [creating, setCreating] = useState(false);
  const [reveal, setReveal] = useState<RoomWithSecret | null>(null);
  const [rotating, setRotating] = useState<Room | null>(null);
  const [ending, setEnding] = useState<Room | null>(null);
  const [exempting, setExempting] = useState<{ room: Room; to: RoomScreening } | null>(null);
  const [voicing, setVoicing] = useState<Room | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const needle = filter.trim().toLowerCase();
  const shown = needle
    ? rooms.filter(
        (r) =>
          r.name.toLowerCase().includes(needle) ||
          r.code.toLowerCase().includes(needle) ||
          (r.key ?? '').toLowerCase().includes(needle) ||
          (r.displayName ?? '').toLowerCase().includes(needle),
      )
    : rooms;

  // A 404 from the list is the deployment saying rooms are OFF (the route is
  // not registered without `-rooms`), not an empty list — and a deep link
  // from an old webhook should say so rather than show a blank table.
  const disabled = error !== null && /HTTP 404|no such endpoint/i.test(error);

  async function rotate(room: Room) {
    setBusy(true);
    setActionError(null);
    try {
      const result = await api.rotateRoomSecret(room.name);
      setRotating(null);
      setReveal(result);
      reload();
    } catch (err) {
      if (err instanceof AuthRedirect) return;
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function setScreening(room: Room, to: RoomScreening) {
    setBusy(true);
    setActionError(null);
    try {
      await api.setRoomScreening(room.name, to);
      setExempting(null);
      reload();
    } catch (err) {
      if (err instanceof AuthRedirect) return;
      if (err instanceof ApiError && err.code === 'screening_not_allowed') {
        setActionError('Only a static room with an attach secret can be exempt from screening.');
        return;
      }
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function end(room: Room) {
    setBusy(true);
    setActionError(null);
    try {
      if (room.kind === 'dynamic') await api.endRoom(room.name);
      else await api.deleteRoom(room.name);
      setEnding(null);
      reload();
    } catch (err) {
      if (err instanceof AuthRedirect) return;
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <div className={ui.head}>
        <h1>Rooms</h1>
        <span className={ui.sub}>{rooms.length} in the cluster</span>
        <span className={ui.spacer} />
        <input
          aria-label="Filter rooms"
          placeholder="filter by code, name or key"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          disabled={disabled}
        />
        <button
          type="button"
          className={ui.primary}
          disabled={disabled}
          onClick={() => {
            setActionError(null);
            setCreating(true);
          }}
        >
          Create static room
        </button>
      </div>

      {disabled ? (
        <p className={ui.warning} role="status">
          Rooms are not enabled on this deployment: the chart’s <code>rooms.enabled</code> is
          off, so there is nothing to manage here (docs/44).
        </p>
      ) : error ? (
        <p className={ui.error}>{error}</p>
      ) : null}
      {actionError && !rotating && !ending && !creating && !exempting ? (
        <p className={ui.error} role="alert">
          {actionError}
        </p>
      ) : null}

      {reveal ? <SecretReveal result={reveal} onDone={() => setReveal(null)} /> : null}

      {!disabled ? (
        <div className={ui.tableCard}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>Code</th>
                <th>Kind</th>
                <th>Name</th>
                <th>People</th>
                <th>Broadcasts</th>
                <th>Home</th>
                <th>Key</th>
                <th>Gate</th>
                <th>Voice</th>
                <th>Cameras</th>
                {screening ? <th>Screening</th> : null}
                <th>Created</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <Fragment key={r.name}>
                  <tr>
                    <td className={ui.mono}>
                      <button
                        type="button"
                        aria-expanded={expanded === r.name}
                        aria-label={`${expanded === r.name ? 'Hide' : 'Show'} who is in ${r.code}`}
                        onClick={() => setExpanded(expanded === r.name ? null : r.name)}
                      >
                        {expanded === r.name ? '▾' : '▸'}
                      </button>{' '}
                      <strong>{r.code}</strong>
                      {!r.managed && r.kind === 'static' ? (
                        <span
                          className={ui.badgeWarn}
                          title="Applied with kubectl, not created here; the portal deletes it only on your explicit request and leaves its Secret alone"
                        >
                          kubectl
                        </span>
                      ) : null}
                    </td>
                    <td>
                      <span className={r.kind === 'static' ? ui.badgeOk : ui.badge}>
                        {r.kind || 'unreadable'}
                      </span>
                    </td>
                    <td>{r.displayName ?? ''}</td>
                    <td>
                      {r.live ? (
                        <>
                          <span className={ui.badgeOk}>live</span> {r.counts.participants}
                          {r.counts.streaming ? (
                            <span className={ui.dim}> ({r.counts.streaming} streaming)</span>
                          ) : null}
                        </>
                      ) : (
                        <span
                          className={ui.dim}
                          title="No reachable relay pod is home for this room, so who is in it is unknown"
                        >
                          not live
                        </span>
                      )}
                    </td>
                    <td>
                      {r.counts.attachments}
                      {r.maxBroadcasts ? <span className={ui.dim}> / {r.maxBroadcasts}</span> : null}
                    </td>
                    <td className={ui.mono}>
                      {r.homeHolder ?? <span className={ui.dim}>not homed</span>}
                      {r.emptySince ? (
                        <span className={ui.dim} title={`empty since ${formatInstant(r.emptySince)}`}>
                          {' '}
                          (empty)
                        </span>
                      ) : null}
                    </td>
                    <td className={ui.mono}>{r.key ?? ''}</td>
                    <td>
                      {r.kind === 'dynamic' ? (
                        <span className={ui.dim}>creator token</span>
                      ) : r.hasAttachSecret ? (
                        <span className={ui.badgeOk}>attach secret</span>
                      ) : (
                        <span className={ui.badge}>open</span>
                      )}
                    </td>
                    <td>
                      <VoiceCell mumble={r.mumble} />
                    </td>
                    <td>
                      {r.cameras ? <span className={ui.badgeOk}>on</span> : <span className={ui.dim}>off</span>}
                      {r.askToJoin ? (
                        <>
                          {' '}
                          <span className={ui.badge} title="People ask before they join; someone in the room lets them in">
                            asks
                          </span>
                          {r.counts.knocks ? <span className={ui.dim}> · {r.counts.knocks} waiting</span> : null}
                        </>
                      ) : null}
                    </td>
                    {screening ? (
                      <td>
                        <ScreeningCell
                          room={r}
                          busy={busy}
                          onChange={(to) => {
                            setActionError(null);
                            setExempting({ room: r, to });
                          }}
                        />
                      </td>
                    ) : null}
                    <td className={ui.nowrap}>{r.createdAt ? formatInstant(r.createdAt) : ''}</td>
                    <td>
                      <div className={ui.actions}>
                        {r.kind === 'static' ? (
                          <button
                            type="button"
                            disabled={busy}
                            title={
                              r.hasAttachSecret
                                ? 'Mint a new attach secret; the old one stops working immediately'
                                : 'Add an attach secret to this open room'
                            }
                            onClick={() => {
                              setActionError(null);
                              setRotating(r);
                            }}
                          >
                            {r.hasAttachSecret ? 'Rotate secret' : 'Add secret'}
                          </button>
                        ) : null}
                        {r.kind === 'static' ? (
                          <button
                            type="button"
                            disabled={busy}
                            title="Map this room onto a Mumble channel or turn its voice off, and switch its cameras on or off"
                            onClick={() => {
                              setActionError(null);
                              setVoicing(r);
                            }}
                          >
                            Voice and cameras…
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className={ui.danger}
                          disabled={busy}
                          onClick={() => {
                            setActionError(null);
                            setEnding(r);
                          }}
                        >
                          {r.kind === 'dynamic' ? 'End room' : 'Delete'}
                        </button>
                      </div>
                    </td>
                  </tr>
                  {expanded === r.name ? (
                    <tr className={ui.recessed}>
                      <td colSpan={screening ? 13 : 12}>
                        <RoomDetail name={r.name} refreshMs={refreshMs} />
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {!loading && !error && rooms.length === 0 ? (
        <p className={ui.dim}>
          No rooms. Static rooms are created here; dynamic ones appear when a broadcaster mints
          one.
        </p>
      ) : null}
      {!loading && !error && rooms.length > 0 && shown.length === 0 ? (
        <p className={ui.dim}>No room matches the filter.</p>
      ) : null}

      {creating ? (
        <CreateRoomForm
          onCancel={() => setCreating(false)}
          onCreated={(result) => {
            setCreating(false);
            setReveal(result);
            reload();
          }}
        />
      ) : null}

      {voicing ? (
        <VoiceDialog
          room={voicing}
          onCancel={() => setVoicing(null)}
          onSaved={() => {
            setVoicing(null);
            reload();
          }}
        />
      ) : null}

      {rotating ? (
        <Dialog
          title={`${rotating.hasAttachSecret ? 'Rotate' : 'Add'} attach secret for ${rotating.code}`}
          busy={busy}
          onCancel={() => setRotating(null)}
        >
          <p className={ui.sub}>
            {rotating.hasAttachSecret
              ? 'Every broadcaster holding the current secret is refused at its next attach. '
              : 'From now on attaching to this room needs the secret. '}
            The new secret is shown once, right after this — copy it somewhere before closing.
          </p>
          {actionError ? (
            <p className={ui.error} role="alert">
              {actionError}
            </p>
          ) : null}
          <div className={ui.actions}>
            <button type="button" className={ui.primary} disabled={busy} onClick={() => void rotate(rotating)}>
              {rotating.hasAttachSecret ? 'Rotate' : 'Add secret'}
            </button>
            <button type="button" disabled={busy} onClick={() => setRotating(null)}>
              Cancel
            </button>
          </div>
        </Dialog>
      ) : null}

      {exempting ? (
        <Dialog
          title={
            exempting.to === 'exempt'
              ? `Exempt ${exempting.room.code} from screening`
              : `Screen ${exempting.room.code} again`
          }
          busy={busy}
          onCancel={() => setExempting(null)}
        >
          <p className={ui.sub}>
            {exempting.to === 'exempt'
              ? 'The sampler stops screening every broadcast while it is attached to this room. Whoever holds the attach secret can then stream unscreened — rotate it if it leaks. The change is recorded as room.screening_changed.'
              : 'Broadcasts attached to this room are screened again from the sampler’s next target refresh. The change is recorded as room.screening_changed.'}
          </p>
          {actionError ? (
            <p className={ui.error} role="alert">
              {actionError}
            </p>
          ) : null}
          <div className={ui.actions}>
            <button
              type="button"
              className={ui.primary}
              disabled={busy}
              onClick={() => void setScreening(exempting.room, exempting.to)}
            >
              {exempting.to === 'exempt' ? 'Exempt' : 'Screen again'}
            </button>
            <button type="button" disabled={busy} onClick={() => setExempting(null)}>
              Cancel
            </button>
          </div>
        </Dialog>
      ) : null}

      {ending ? (
        <Dialog
          title={ending.kind === 'dynamic' ? `End room ${ending.code}` : `Delete room ${ending.code}`}
          busy={busy}
          onCancel={() => setEnding(null)}
        >
          <p className={ui.sub}>
            {ending.kind === 'dynamic'
              ? 'Every participant is disconnected with “room ended” (close code 4007) and the code stops resolving. The attached broadcasts keep streaming to anyone watching them directly.'
              : 'The room and its portal-created attach secret are removed; the link stops working for everyone. Attached broadcasts are not touched.'}
          </p>
          {actionError ? (
            <p className={ui.error} role="alert">
              {actionError}
            </p>
          ) : null}
          <div className={ui.actions}>
            <button type="button" className={ui.danger} disabled={busy} onClick={() => void end(ending)}>
              {ending.kind === 'dynamic' ? 'End room' : 'Delete'}
            </button>
            <button type="button" disabled={busy} onClick={() => setEnding(null)}>
              Cancel
            </button>
          </div>
        </Dialog>
      ) : null}
    </section>
  );
}

/**
 * A room's screening state and, where it is allowed, the toggle. Only a static
 * room with an attach secret may be exempt (docs/71 D11); every other room is
 * screened and says why it cannot be otherwise.
 */
function ScreeningCell({
  room,
  busy,
  onChange,
}: {
  room: Room;
  busy: boolean;
  onChange: (to: RoomScreening) => void;
}) {
  const exempt = room.screening === 'exempt';
  const eligible = room.kind === 'static' && room.hasAttachSecret;
  if (exempt) {
    return (
      <div className={ui.actions}>
        <span className={ui.badgeWarn} title="The sampler skips broadcasts attached to this room">
          exempt
        </span>
        <button type="button" disabled={busy} onClick={() => onChange('')}>
          Screen again
        </button>
      </div>
    );
  }
  if (!eligible) {
    return (
      <span
        className={ui.dim}
        title="Only a static room with an attach secret can be exempt: an open or dynamic room would be an unscreened lane for anyone with the link"
      >
        screened
      </span>
    );
  }
  return (
    <div className={ui.actions}>
      <span className={ui.dim}>screened</span>
      <button type="button" disabled={busy} onClick={() => onChange('exempt')}>
        Exempt…
      </button>
    </div>
  );
}

/**
 * A room's voice mapping (docs/80 D13): off, the dynamic room's temporary
 * channel, or a static room's channel path.
 */
function VoiceCell({ mumble }: { mumble?: RoomMumble }) {
  if (!mumble) return <span className={ui.dim}>off</span>;
  if (mumble.temporary) {
    return (
      <span className={ui.badge} title="A channel the voice bridge creates and Mumble removes when it empties">
        temporary channel
      </span>
    );
  }
  if (!mumble.channel) return <span className={ui.badgeOk}>root channel</span>;
  return <span className={`${ui.mono} ${ui.breakable}`}>{mumble.channel}</span>;
}

/**
 * The form's voice mapping: `null` without voice, else the channel path
 * (`{}` is the root channel). A static room never asks for a temporary one.
 */
function voiceMapping(enabled: boolean, channel: string): RoomMumble | null {
  if (!enabled) return null;
  const path = channel.trim();
  return path ? { channel: path } : {};
}

/** The voice checkbox and channel path, shared by the create form and the dialog. */
function VoiceFields({
  id,
  enabled,
  channel,
  onEnabled,
  onChannel,
}: {
  id: string;
  enabled: boolean;
  channel: string;
  onEnabled: (on: boolean) => void;
  onChannel: (path: string) => void;
}) {
  return (
    <>
      <label className={ui.row}>
        <input type="checkbox" checked={enabled} onChange={(e) => onEnabled(e.target.checked)} />
        Voice (Mumble channel)
      </label>
      {enabled ? (
        <div className={ui.field}>
          <label htmlFor={id}>Channel path (“/”-separated, empty = root)</label>
          <input
            id={id}
            className={ui.mono}
            placeholder="Friends/Gaming"
            maxLength={256}
            value={channel}
            onChange={(e) => onChannel(e.target.value)}
          />
        </div>
      ) : null}
    </>
  );
}

/** The cameras checkbox, shared by the create form and the dialog. */
function CamerasField({ enabled, onEnabled }: { enabled: boolean; onEnabled: (on: boolean) => void }) {
  return (
    <label className={ui.row}>
      <input type="checkbox" checked={enabled} onChange={(e) => onEnabled(e.target.checked)} />
      Cameras
    </label>
  );
}

/**
 * Sets a static room's voice channel and its camera setting (docs/80 D14,
 * docs/93 D25). Each is its own request, sent only when it changed: the voice
 * PUT replaces the whole mapping, the cameras PUT is one boolean. A relay
 * with no voice bridge, or without room cameras, ignores its half, so saving
 * is harmless before either exists.
 */
function VoiceDialog({
  room,
  onCancel,
  onSaved,
}: {
  room: Room;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const api = useApi();
  const [enabled, setEnabled] = useState(room.mumble !== undefined);
  const [channel, setChannel] = useState(room.mumble?.channel ?? '');
  const hadCameras = room.cameras === true;
  const [cameras, setCameras] = useState(hadCameras);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const mumble = voiceMapping(enabled, channel);
      const before = room.mumble ?? null;
      const voiceChanged =
        (mumble === null) !== (before === null) ||
        (mumble?.channel ?? '') !== (before?.channel ?? '');
      if (voiceChanged) await api.setRoomVoice(room.name, mumble);
      if (cameras !== hadCameras) await api.setRoomCameras(room.name, cameras);
      onSaved();
    } catch (err) {
      if (err instanceof AuthRedirect) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={`Voice and cameras for ${room.code}`} busy={busy} onCancel={onCancel}>
      <p className={ui.sub}>
        People in the room talk with the users of an existing channel on the deployment’s Mumble
        server, through the voice bridge (docs/80).
      </p>
      <VoiceFields
        id="room-voice-channel-edit"
        enabled={enabled}
        channel={channel}
        onEnabled={setEnabled}
        onChannel={setChannel}
      />
      <p className={ui.sub}>
        With cameras, people in the room can turn a camera on for the others in it (docs/93).
        Cameras are screened like streams.
      </p>
      <CamerasField enabled={cameras} onEnabled={setCameras} />
      {hadCameras && !cameras ? (
        <p className={ui.warning} role="alert">
          Saving ends every camera that is on in this room now.
        </p>
      ) : null}
      {error ? (
        <p className={ui.error} role="alert">
          {error}
        </p>
      ) : null}
      <div className={ui.actions}>
        <button type="button" className={ui.primary} disabled={busy} onClick={() => void save()}>
          Save
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

const KIND_LABEL: Record<RoomParticipant['clientKind'], string> = {
  'web-viewer': 'web viewer',
  'web-broadcaster': 'web broadcaster',
  native: 'native app',
};

/**
 * One room's roster and attachments, loaded when its row is expanded. A room
 * that is not live has an empty roster because it is UNKNOWN, and says so
 * rather than claiming nobody is there.
 */
function RoomDetail({ name, refreshMs }: { name: string; refreshMs: number }) {
  const api = useApi();
  const load = useCallback(() => api.room(name), [api, name]);
  const { data, error, loading } = useLoader<Room>(load, refreshMs);
  if (!data && error) return <p className={ui.error}>{error}</p>;
  if (!data) return loading ? <p className={ui.dim}>Loading…</p> : null;
  const participants = data.participants ?? [];
  const attachments = data.attachments ?? [];
  return (
    <div className={ui.grid2}>
      {/* A refresh that failed: the roster below is the last one read. */}
      {error ? <p className={ui.error}>{error}</p> : null}
      <div>
        <h3>People</h3>
        {!data.live ? (
          <p className={ui.dim}>
            Not live: no reachable relay pod is home for this room, so who is in it is unknown.
          </p>
        ) : participants.length === 0 ? (
          <p className={ui.dim}>Nobody is in the room.</p>
        ) : (
          <table className={ui.table}>
            <thead>
              <tr>
                <th>Nickname</th>
                <th>Client</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {participants.map((p) => (
                <tr key={p.id}>
                  <td className={ui.breakable}>{p.nickname}</td>
                  <td>{KIND_LABEL[p.clientKind] ?? p.clientKind}</td>
                  <td>
                    {p.streaming ? <span className={ui.badgeOk}>streaming</span> : 'watching'}
                    {p.speaking ? <span className={ui.badge}>speaking</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data.links?.join ? (
          <p>
            <a href={data.links.join} target="_blank" rel="noreferrer">
              Join link
            </a>
          </p>
        ) : null}
      </div>
      <div>
        <h3>Broadcasts</h3>
        {attachments.length === 0 ? (
          <p className={ui.dim}>Nothing is attached.</p>
        ) : (
          <table className={ui.table}>
            <thead>
              <tr>
                <th>Label</th>
                <th>Broadcast</th>
                <th>State</th>
                <th>Viewers</th>
              </tr>
            </thead>
            <tbody>
              {attachments.map((a) => (
                <tr key={a.broadcastId}>
                  <td className={ui.breakable}>{a.label ?? ''}</td>
                  <td className={ui.mono}>
                    {a.links?.watch ? (
                      <a href={a.links.watch} target="_blank" rel="noreferrer">
                        {a.broadcastId}
                      </a>
                    ) : (
                      a.broadcastId
                    )}
                  </td>
                  <td>
                    {a.live === undefined ? (
                      <span className={ui.dim}>unknown</span>
                    ) : a.live ? (
                      <span className={ui.badgeOk}>live</span>
                    ) : (
                      <span className={ui.badgeWarn}>away</span>
                    )}
                  </td>
                  <td>{a.viewers ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/**
 * The one-time reveal. The value is rendered in a read-only input so it can
 * be selected and copied on a phone; there is deliberately no clipboard API
 * call — it is unavailable in insecure contexts and in tests, and a "Copy"
 * button that silently did nothing would lose the secret for good.
 */
function SecretReveal({ result, onDone }: { result: RoomWithSecret; onDone: () => void }) {
  if (!result.attachSecret) return null;
  return (
    <div className={ui.panel} role="status">
      <h2>Attach secret for {result.room.code}</h2>
      <p className={ui.warning}>
        Shown once. The portal cannot show it again — copy it now, or rotate later.
      </p>
      <div className={ui.field}>
        <label htmlFor="room-secret">Attach secret</label>
        <input
          id="room-secret"
          className={ui.mono}
          readOnly
          value={result.attachSecret}
          onFocus={(e) => e.currentTarget.select()}
        />
      </div>
      <p className={ui.dim}>
        Broadcasters pass it as <code className={ui.mono}>?attach=</code> on the room link, or in
        the native profile’s room field (docs/44 §4.8).
      </p>
      <div className={ui.actions}>
        <button type="button" onClick={onDone}>
          I have copied it
        </button>
      </div>
    </div>
  );
}

function CreateRoomForm({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (result: RoomWithSecret) => void;
}) {
  const api = useApi();
  const [code, setCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [maxBroadcasts, setMaxBroadcasts] = useState('');
  const [withSecret, setWithSecret] = useState(true);
  const [voice, setVoice] = useState(false);
  const [channel, setChannel] = useState('');
  const [cameras, setCameras] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Mirrors the server's refusal so the operator learns it before a round
  // trip; the server is still the authority (docs/44 D2, §4.2).
  const trimmed = code.trim();
  const looksDynamic = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/i.test(trimmed);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const max = maxBroadcasts.trim() === '' ? 0 : Number(maxBroadcasts);
      const mumble = voiceMapping(voice, channel);
      const result = await api.createRoom({
        code: trimmed,
        ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
        ...(max > 0 ? { maxBroadcasts: max } : {}),
        withAttachSecret: withSecret,
        ...(mumble ? { mumble } : {}),
        ...(cameras ? { cameras: true } : {}),
      });
      onCreated(result);
    } catch (err) {
      if (err instanceof AuthRedirect) return;
      if (err instanceof ApiError && err.code === 'room_exists') {
        setError('A room with that code already exists.');
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={ui.panel}>
      <h2>Create static room</h2>
      <div className={ui.field}>
        <label htmlFor="room-code">Code (3–32 characters of A–Z, 0–9 and “-”; reached by link)</label>
        <input id="room-code" value={code} onChange={(e) => setCode(e.target.value)} />
        {looksDynamic ? (
          <p className={ui.warning} role="alert">
            Six characters of the broadcast alphabet look like a dynamic room code and would be
            typeable into the join box; static rooms are link-only (docs/44 D2). Add a character.
          </p>
        ) : null}
      </div>
      <div className={ui.field}>
        <label htmlFor="room-name">Display name (optional)</label>
        <input id="room-name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
      </div>
      <div className={ui.field}>
        <label htmlFor="room-max">Max broadcasts (blank = fleet default)</label>
        <input
          id="room-max"
          type="number"
          min={1}
          max={64}
          value={maxBroadcasts}
          onChange={(e) => setMaxBroadcasts(e.target.value)}
        />
      </div>
      <label className={ui.row}>
        <input type="checkbox" checked={withSecret} onChange={(e) => setWithSecret(e.target.checked)} />
        Require an attach secret to stream into this room
      </label>
      <VoiceFields
        id="room-voice-channel"
        enabled={voice}
        channel={channel}
        onEnabled={setVoice}
        onChannel={setChannel}
      />
      <CamerasField enabled={cameras} onEnabled={setCameras} />
      {error ? (
        <p className={ui.error} role="alert">
          {error}
        </p>
      ) : null}
      <div className={ui.actions}>
        <button
          type="button"
          className={ui.primary}
          disabled={busy || trimmed.length < 3 || looksDynamic}
          onClick={() => void save()}
        >
          Create
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
