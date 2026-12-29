import { useState, type MouseEvent } from 'react';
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
import type { VoiceRosterRow } from './voice/voiceRoster';
import type { RoomAttachment } from '../../transport/wire';
import type { MenuItem } from '../../ui/ContextMenu';
import reportStyles from '../report/report.module.css';
import {
  BLOCKED_PERSON,
  BLOCK_PERSON_LABEL,
  BLOCK_STREAM_LABEL,
  REPORT_PERSON_LABEL,
  REPORT_STREAM_LABEL,
  UNBLOCK_LABEL,
  streamName,
} from '../report/reportCopy';
import type { VoiceUserRef } from './useRoomSafety';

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
  // R100 (docs/103 §5.4, §5.6, D18): Report and Block on a person's row, a
  // stream's row and a native Mumble user's voice row, and a blocked
  // person's one collapsed row with Unblock.
  safety?: PanelSafety;
}

export interface PanelSafety {
  // D19: Report is offered at all.
  reports: boolean;
  personBlocked: (participantId: number) => boolean;
  streamBlocked: (broadcastId: string) => boolean;
  voiceBlocked: (v: { session: number; participantId: number; name: string }) => boolean;
  onReportPerson: (p: RoomParticipant) => void;
  onBlockPerson: (p: RoomParticipant) => void;
  onUnblock: (who: { participantId?: number; voiceSession?: number }) => void;
  onReportStream: (a: RoomAttachment) => void;
  onBlockStream: (a: RoomAttachment) => void;
  onReportVoiceUser: (u: VoiceUserRef) => void;
  onBlockVoiceUser: (u: VoiceUserRef) => void;
}

// D18: one collapsed row instead of a blocked person, without their name.
export function BlockedPersonRow({ onUnblock }: { onUnblock: () => void }) {
  return (
    <li className={reportStyles.blockedRow} data-testid="blocked-person-row">
      <span>{BLOCKED_PERSON}</span>
      <button type="button" className={reportStyles.unblock} onClick={onUnblock}>
        {UNBLOCK_LABEL}
      </button>
    </li>
  );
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
  safety,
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
  // R100: a stream row's menu (by broadcast ID) and a native Mumble user's
  // voice row menu (by session).
  const [streamMenu, setStreamMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [voiceMenu, setVoiceMenu] = useState<{ row: VoiceRosterRow; x: number; y: number } | null>(null);
  if (streamMenu && !snapshot.attachments.some((a) => a.broadcastId === streamMenu.id)) setStreamMenu(null);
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
  const hasPersonMenu = canRemove || safety !== undefined;
  const ownActions = (p: RoomParticipant) =>
    hasPersonMenu && p.id !== snapshot.yourId ? (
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
  const personRow = (p: RoomParticipant) =>
    safety && p.id !== snapshot.yourId && safety.personBlocked(p.id) ? (
      <BlockedPersonRow key={p.id} onUnblock={() => safety.onUnblock({ participantId: p.id })} />
    ) : (
    <li key={p.id} className={styles.row} data-testid="person-row" data-voice={voice ? 'off' : undefined}>
      {/* In a room with voice, someone not in voice gets a colourless
          avatar (a person in voice gets the voice row, VoicePeople), so the
          one list lines up; elsewhere an empty circle holds the slot. */}
      {voice ? (
        <span className={voiceStyles.quietAvatar} aria-hidden="true">
          {Array.from(p.nickname.trim())[0]?.toUpperCase() ?? '?'}
        </span>
      ) : (
        <span className={styles.speaking} aria-hidden="true" />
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

  // A person's row menu (R97's Remove, R100's Report and Block).
  const personMenuItems = (id: number): MenuItem[] => {
    const p = snapshot.participants.find((x) => x.id === id);
    if (!p) return [];
    return [
      ...(safety?.reports ? [{ label: REPORT_PERSON_LABEL, onSelect: () => safety.onReportPerson(p) }] : []),
      ...(safety ? [{ label: BLOCK_PERSON_LABEL, onSelect: () => safety.onBlockPerson(p) }] : []),
      ...(canRemove ? [{ label: REMOVE_LABEL, note: REMOVE_LINE, onSelect: () => setConfirmRemove(id) }] : []),
    ];
  };
  // A native Mumble user's voice row: Report (by name) and Block.
  const voiceUserActions = (row: VoiceRosterRow) =>
    safety && row.mumble && !row.you ? (
      <span className={styles.rowActions}>
        <IconButton
          label={personMenuLabel(row.label)}
          aria-haspopup="menu"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setVoiceMenu({ row, x: r.right, y: r.bottom + 4 });
          }}
        >
          <MoreIcon />
        </IconButton>
      </span>
    ) : null;
  const blockedVoiceUser = (row: VoiceRosterRow) =>
    safety && row.participantId === null && !row.you && safety.voiceBlocked({ session: row.session, participantId: 0, name: row.mumbleName }) ? (
      <BlockedPersonRow key={`v${row.session}`} onUnblock={() => safety.onUnblock({ voiceSession: row.session })} />
    ) : null;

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
            {snapshot.attachments.map((a, i) => {
              // What the row shows, and so what its buttons are named: a
              // blocked stream's label is read out nowhere (R100 D18).
              const name = safety?.streamBlocked(a.broadcastId) ? streamName(a.broadcastId) : a.label || a.broadcastId;
              return (
                <li key={a.broadcastId} className={styles.row} data-testid="stream-row">
                  <span className={a.live ? styles.liveDot : styles.awayDot} aria-hidden="true" />
                  <span className={styles.rowMain}>
                    <span className={styles.rowLabel}>
                      {i + 1}. {name}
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
                      aria-label={`Open ${name} full-screen`}
                      title="Open full-screen"
                    >
                      <OpenIcon />
                    </a>
                    {(creator || a.broadcastId === ownBroadcastId) && (
                      <IconButton label={`Detach ${name}`} onClick={() => onDetach(a.broadcastId)}>
                        <CloseIcon />
                      </IconButton>
                    )}
                    {safety && a.broadcastId !== ownBroadcastId && (
                      <IconButton
                        label={`More for stream ${name}`}
                        aria-haspopup="menu"
                        onClick={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          setStreamMenu({ id: a.broadcastId, x: r.right, y: r.bottom + 4 });
                        }}
                      >
                        <MoreIcon />
                      </IconButton>
                    )}
                  </span>
                </li>
              );
            })}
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
            personBlocked={safety ? (p) => p.id !== snapshot.yourId && safety.personBlocked(p.id) : undefined}
            outsideTrailing={voiceUserActions}
            outsideBlocked={blockedVoiceUser}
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
        {hasPersonMenu && rowMenu && (
          <ContextMenu
            items={personMenuItems(rowMenu.id)}
            x={rowMenu.x}
            y={rowMenu.y}
            onClose={() => setRowMenu(null)}
          />
        )}
        {safety && voiceMenu && (
          <ContextMenu
            items={[
              ...(safety.reports
                ? [
                    {
                      label: REPORT_PERSON_LABEL,
                      onSelect: () => safety.onReportVoiceUser({ session: voiceMenu.row.session, name: voiceMenu.row.mumbleName }),
                    },
                  ]
                : []),
              {
                label: BLOCK_PERSON_LABEL,
                onSelect: () => safety.onBlockVoiceUser({ session: voiceMenu.row.session, name: voiceMenu.row.mumbleName }),
              },
            ]}
            x={voiceMenu.x}
            y={voiceMenu.y}
            onClose={() => setVoiceMenu(null)}
          />
        )}
        {safety && streamMenu && (() => {
          const a = snapshot.attachments.find((x) => x.broadcastId === streamMenu.id);
          if (!a) return null;
          return (
            <ContextMenu
              items={[
                ...(safety.reports ? [{ label: REPORT_STREAM_LABEL, onSelect: () => safety.onReportStream(a) }] : []),
                { label: BLOCK_STREAM_LABEL, onSelect: () => safety.onBlockStream(a) },
              ]}
              x={streamMenu.x}
              y={streamMenu.y}
              onClose={() => setStreamMenu(null)}
            />
          );
        })()}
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
