import { useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import styles from './room.module.css';
import voiceStyles from './voice/voice.module.css';
import { YouChip } from '../../ui/Chips';
import { Button } from '../../ui/Button';
import { GlassPanel } from '../../ui/GlassPanel';
import { IconButton } from '../../ui/IconButton';
import { CloseIcon, EditIcon, EyeIcon, MoreIcon, ObsIcon, OpenIcon, ScreenIcon } from '../../ui/Icons';
import { ContextMenu } from '../../ui/ContextMenu';
import type { RoomKnockEntry } from '../../transport/wire';
import { AskSwitch } from './ask/AskSwitch';
import { WaitingSection } from './ask/WaitingSection';
import {
  CANCEL_LABEL,
  REMOVE_CONFIRM_LABEL,
  REMOVE_LABEL,
  REMOVE_LINE,
  START_FROM_OBS_LABEL,
  personMenuLabel,
  removeConfirmTitle,
} from './roomCopy';
import {
  ROOM_CAP_CHAT,
  ROOM_CLIENT_NATIVE,
  ROOM_CLIENT_WEB_BROADCASTER,
  ROOM_PARTICIPANT_FLAG_SPEAKING,
  ROOM_PARTICIPANT_FLAG_STREAMING,
  type RoomParticipant,
  type RoomState,
} from '../../transport/wire';
import { fmtWatching } from '../../lib/format';
import { buildViewLink } from '../../lib/shareLink';
import { isDynamicRoom, isRoomCreator, useRoomStore } from '../../state/roomStore';
import { sanitizeNickname } from './roomPrefs';
import { useSheetDrag } from '../../lib/useSheetDrag';
import { VoicePeople, VoiceSection } from './voice/VoicePanel';
import type { VoiceActions } from './voice/useRoomVoice';

interface Props {
  // A bottom sheet on a narrow screen (mobile review F7): a grabber that
  // drags it closed or to its tall position.
  sheet?: boolean;
  snapshot: RoomState;
  nickname: string;
  onClose: () => void;
  onDetach: (broadcastId: string) => void;
  onSetNickname: (nickname: string) => void;
  onEndRoom: () => void;
  // End room asks first. The state lives with the room view so the More
  // menu's "End room…" can open the panel on the same confirm.
  confirmingEnd: boolean;
  onConfirmingEndChange: (confirming: boolean) => void;
  // The broadcaster's own attached broadcast, if any (its row gets Detach
  // even for a non-creator — the attacher may detach its own).
  ownBroadcastId: string | null;
  // A participant without a broadcast may start one.
  onStartStreaming: (() => void) | null;
  // …or start it in the desktop app (R67, docs/69 D1): the `gawk://` link
  // and the click that launches it and hops to the broadcaster.
  desktopAction: { href: string; onClick: (e: MouseEvent) => void } | null;
  // …or from OBS (R99, docs/102 §5.2): the OBS page, and the click that
  // arms the room view. Null where OBS is not offered.
  obsAction?: { href: string; onClick: (e: MouseEvent) => void } | null;
  // A room with voice (P4, docs/82): the voice section at the top, and the
  // people in voice on their rows of the one list of people. Absent, the
  // panel has no voice at all.
  voice?: {
    actions: VoiceActions;
  };
  // A room with cameras (R91, docs/95 OD9, D15): the call bar covers voice,
  // sharing and leaving, so the panel leaves those parts out. No Voice
  // section (the people in voice are still marked on their rows), no kind
  // line under a name, no "Start streaming here", and the Streaming section
  // only while something is attached. End room stays.
  call?: boolean;
  // R97 (docs/100 §5.4): Ask to join in a call, once the relay said how it
  // stands. The keepers' switch at the top (keeper only), the Waiting
  // section above People, and Remove from call in a person's row menu (a
  // keeper, in a room that asks).
  ask?: PanelAsk;
}

export interface PanelAsk {
  on: boolean;
  keeper: boolean;
  staticRoom: boolean;
  knocks: readonly RoomKnockEntry[];
  knocksAt: number;
  answerLine: string | null;
  onLetIn: (knockId: number) => void;
  onDecline: (knockId: number) => void;
  onLetEveryoneIn: () => void;
  onSetAsk: (on: boolean) => void;
  onRemove: (participantId: number) => void;
}

function kindLabel(kind: number, flags: number): string {
  if ((flags & ROOM_PARTICIPANT_FLAG_STREAMING) !== 0) return 'streaming';
  if (kind === ROOM_CLIENT_NATIVE) return 'native';
  if (kind === ROOM_CLIENT_WEB_BROADCASTER) return 'streamer';
  return 'viewer';
}

// The people-and-chat panel. Streams (label,
// live/away, viewer count, open full-screen, the creator's detach), the
// roster with its reserved speaking slot and the nickname edit, the reserved
// chat area (rendered only when the room advertises the capability), and the
// share actions. Stays open until closed — it does not fade with the
// overlays; a bottom sheet on narrow screens (CSS).
export function RoomPanel({
  snapshot,
  nickname,
  onClose,
  onDetach,
  onSetNickname,
  onEndRoom,
  confirmingEnd,
  onConfirmingEndChange,
  ownBroadcastId,
  onStartStreaming,
  desktopAction,
  obsAction = null,
  voice,
  call = false,
  sheet = false,
  ask,
}: Props) {
  const sheetDrag = useSheetDrag(onClose);
  const creator = isRoomCreator(snapshot);
  const dynamic = isDynamicRoom(snapshot);
  const chat = (snapshot.caps & ROOM_CAP_CHAT) !== 0;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(nickname);
  // How many are in voice, for the People heading; null until known.
  const inVoiceCount = useRoomStore((s) => s.voiceRoster?.length ?? null);
  // R97 (D13, OD4): a person's row menu (Remove from call) and its confirm,
  // by participant ID.
  const canRemove = ask !== undefined && ask.keeper && ask.on;
  const [rowMenu, setRowMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<number | null>(null);
  // A person who leaves (a reload rejoins under a new ID) closes their row
  // menu: left open, its Remove would name someone no longer here.
  if (rowMenu && !snapshot.participants.some((p) => p.id === rowMenu.id)) setRowMenu(null);
  const removing = confirmRemove === null ? null : (snapshot.participants.find((p) => p.id === confirmRemove) ?? null);

  const kindLine = (p: RoomParticipant) =>
    call ? null : (
    <span className={styles.kind} data-streaming={(p.flags & ROOM_PARTICIPANT_FLAG_STREAMING) !== 0 ? 'true' : 'false'}>
      {kindLabel(p.kind, p.flags)}
    </span>
    );
  const ownActions = (p: RoomParticipant) =>
    canRemove && p.id !== snapshot.yourId ? (
      <span className={styles.rowActions}>
        <IconButton
          label={personMenuLabel(p.nickname)}
          aria-haspopup="menu"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setRowMenu({ id: p.id, x: r.right, y: r.bottom + 4 });
          }}
        >
          <MoreIcon />
        </IconButton>
      </span>
    ) : p.id === snapshot.yourId ? (
      <span className={styles.rowActions}>
        <IconButton
          label="Edit name"
          onClick={() => {
            setDraft(nickname);
            setEditing((e) => !e);
          }}
        >
          <EditIcon />
        </IconButton>
      </span>
    ) : null;
  const personRow = (p: RoomParticipant) => (
    <li key={p.id} className={styles.row} data-testid="person-row" data-voice={voice ? 'off' : undefined}>
      {/* In a room with voice, someone not in voice gets a colourless
          avatar (a person in voice gets the voice row, VoicePeople), so the
          one list lines up; elsewhere the reserved speaking slot. */}
      {voice ? (
        <span className={voiceStyles.quietAvatar} aria-hidden="true">
          {Array.from(p.nickname.trim())[0]?.toUpperCase() ?? '?'}
        </span>
      ) : (
        <span
          className={styles.speaking}
          data-on={(p.flags & ROOM_PARTICIPANT_FLAG_SPEAKING) !== 0 ? 'true' : 'false'}
          aria-hidden="true"
        />
      )}
      <span className={styles.rowMain}>
        <span className={styles.rowLabel}>
          {p.nickname}
          {p.id === snapshot.yourId && <> <YouChip /></>}
        </span>
        {kindLine(p)}
      </span>
      {ownActions(p)}
    </li>
  );

  return (
    <GlassPanel
      className={styles.panel}
      role="complementary"
      aria-label="People and chat"
      data-testid="room-panel"
      data-sheet={sheet ? 'true' : undefined}
      data-expanded={sheet ? (sheetDrag.expanded ? 'true' : 'false') : undefined}
      style={sheet && sheetDrag.offset !== 0 ? { transform: `translateY(${sheetDrag.offset}px)`, transition: 'none' } : undefined}
    >
      {sheet && (
        <div
          className={styles.grabber}
          data-testid="sheet-grabber"
          role="button"
          tabIndex={0}
          aria-label={sheetDrag.expanded ? 'Lower the panel' : 'Raise the panel'}
          {...sheetDrag.handlers}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              sheetDrag.toggle();
            }
          }}
        >
          <span aria-hidden="true" />
        </div>
      )}
      <div className={styles.panelHead}>
        <span>{snapshot.displayName || 'People'}</span>
        <span className={styles.panelHeadActions}>
          <IconButton label="Close panel" onClick={onClose}>
            <CloseIcon />
          </IconButton>
        </span>
      </div>

      {ask?.keeper && <AskSwitch on={ask.on} staticRoom={ask.staticRoom} onChange={ask.onSetAsk} />}

      {voice && !call && <VoiceSection actions={voice.actions} />}

      {ask && (
        <WaitingSection
          knocks={ask.knocks}
          knocksAt={ask.knocksAt}
          answerLine={ask.answerLine}
          onLetIn={ask.onLetIn}
          onDecline={ask.onDecline}
          onLetEveryoneIn={ask.onLetEveryoneIn}
        />
      )}

      {(!call || snapshot.attachments.length > 0) && (
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Streaming · {snapshot.attachments.length}</h3>
        {snapshot.attachments.length === 0 ? (
          <p className={styles.note}>Nobody is streaming yet.</p>
        ) : (
          <ul className={styles.list}>
            {snapshot.attachments.map((a, i) => (
              <li key={a.broadcastId} className={styles.row} data-testid="stream-row">
                <span className={a.live ? styles.liveDot : styles.awayDot} aria-hidden="true" />
                <span className={styles.rowMain}>
                  <span className={styles.rowLabel}>
                    {i + 1}. {a.label || a.broadcastId}
                    {a.broadcastId === ownBroadcastId && <> <YouChip /></>}
                  </span>
                  <span className={styles.rowSub}>
                    {a.live ? 'live' : 'away'} · <EyeIcon /> {fmtWatching(a.viewerCount)}
                  </span>
                </span>
                <span className={styles.rowActions}>
                  <a
                    className={styles.openLink}
                    href={buildViewLink(a.broadcastId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Open ${a.label || a.broadcastId} full-screen`}
                    title="Open full-screen"
                  >
                    <OpenIcon />
                  </a>
                  {(creator || a.broadcastId === ownBroadcastId) && (
                    <IconButton label={`Detach ${a.label || a.broadcastId}`} onClick={() => onDetach(a.broadcastId)}>
                      <CloseIcon />
                    </IconButton>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      )}

      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>
          People · {snapshot.participants.length}
          {voice && inVoiceCount !== null && ` · ${inVoiceCount} in voice`}
        </h3>
        {voice ? (
          <VoicePeople
            snapshot={snapshot}
            actions={voice.actions}
            renderPerson={personRow}
            sub={kindLine}
            trailing={ownActions}
          />
        ) : (
          <ul className={styles.list}>{snapshot.participants.map(personRow)}</ul>
        )}
        {canRemove && removing && (
          <div className={styles.endConfirm} role="group" aria-label={REMOVE_LABEL} data-testid="remove-confirm">
            <p className={styles.endConfirmText}>
              <strong>{removeConfirmTitle(removing.nickname)}</strong>
              <span>{REMOVE_LINE}</span>
            </p>
            <div className={styles.endConfirmActions}>
              <Button variant="secondary" onClick={() => setConfirmRemove(null)}>
                {CANCEL_LABEL}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  ask?.onRemove(removing.id);
                  setConfirmRemove(null);
                }}
              >
                {REMOVE_CONFIRM_LABEL}
              </Button>
            </div>
          </div>
        )}
        {/* In the body, not the panel: the panel's glass (backdrop-filter)
            is the containing block of a fixed descendant, so a menu placed
            in the window's coordinates inside it lands off the panel's edge
            and is clipped out of sight. */}
        {canRemove &&
          rowMenu &&
          createPortal(
            <ContextMenu
              items={[
                {
                  label: REMOVE_LABEL,
                  note: REMOVE_LINE,
                  onSelect: () => setConfirmRemove(rowMenu.id),
                },
              ]}
              x={rowMenu.x}
              y={rowMenu.y}
              onClose={() => setRowMenu(null)}
            />,
            document.body,
          )}
        {editing && (
          <form
            className={styles.nickForm}
            onSubmit={(e) => {
              e.preventDefault();
              const clean = sanitizeNickname(draft);
              if (clean !== '') onSetNickname(clean);
              setEditing(false);
            }}
          >
            <input
              className={styles.nickInput}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              aria-label="New name"
              // eslint-disable-next-line jsx-a11y/no-autofocus -- opened by the edit button
              autoFocus
            />
            <Button type="submit" variant="secondary">
              Save
            </Button>
          </form>
        )}
      </section>

      {/* Reserved: the chat slot renders only when the room
          advertises the capability — a v1 relay never does. */}
      {chat && (
        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>Chat</h3>
          <div className={styles.chatArea}>Chat is coming to this room.</div>
          <input className={styles.nickInput} disabled placeholder="Message" aria-label="Chat message" />
        </section>
      )}

      {/* The foot: only what acts on the room (sharing lives on the header's
          code chip and the More menu). End room is a quiet destructive line
          that asks before it ends anything. */}
      {((onStartStreaming && !call) || (creator && dynamic)) && (
      <div className={styles.panelFoot}>
        {onStartStreaming && !call && (
          <Button variant="secondary" onClick={onStartStreaming}>
            Start streaming here
          </Button>
        )}
        {onStartStreaming && !call && desktopAction && (
          <a href={desktopAction.href} className={styles.handoffLink} onClick={desktopAction.onClick}>
            <ScreenIcon /> …or in the desktop app
          </a>
        )}
        {onStartStreaming && !call && obsAction && (
          <a href={obsAction.href} className={styles.handoffLink} data-testid="panel-obs-start" onClick={obsAction.onClick}>
            <ObsIcon /> {START_FROM_OBS_LABEL}
          </a>
        )}
        {creator && dynamic && (
          <div className={styles.endBlock}>
            {confirmingEnd ? (
              <div className={styles.endConfirm} role="group" aria-label="End the room">
                <p className={styles.endConfirmText}>
                  <strong>End the room for everyone?</strong>
                  <span>Everyone leaves and the code stops working. Streams keep running on their own codes.</span>
                </p>
                <div className={styles.endConfirmActions}>
                  <Button variant="secondary" onClick={() => onConfirmingEndChange(false)}>
                    Cancel
                  </Button>
                  <Button variant="danger" onClick={onEndRoom}>
                    End room
                  </Button>
                </div>
              </div>
            ) : (
              <button type="button" className={styles.endLink} onClick={() => onConfirmingEndChange(true)}>
                End room…
              </button>
            )}
          </div>
        )}
      </div>
      )}
    </GlassPanel>
  );
}
