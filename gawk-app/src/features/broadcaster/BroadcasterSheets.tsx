import type { ComponentProps, RefObject } from 'react';
import styles from './broadcaster.module.css';
import { LadderPicker } from '../stream/LadderPicker';
import { DeliveryPicker } from '../stream/DeliveryPicker';
import { EncoderSettingsPanel } from '../stream/EncoderSettingsPanel';
import { Button } from '../../ui/Button';
import { GlassPanel } from '../../ui/GlassPanel';
import { IconButton } from '../../ui/IconButton';
import { CloseIcon, PeopleIcon } from '../../ui/Icons';
import type { BroadcastSessionLike } from '../../transport/broadcaster';
import { allowCustomRelays } from '../../config';
import { relayHost } from '../../lib/relayUrl';
import { MAX_ROOM_LABEL_LEN } from '../../transport/wire';
import type { parseRoomLink } from '../../lib/roomCode';
import type { RoomGrant } from '../room/grantHandoff';
import { AUDIO_SETTINGS, AUDIO_SETTINGS_TOUCH } from './captureGuidance';
import type { CaptureGuidance } from './useCaptureGuidance';
import type { BroadcastRoomState } from './useBroadcastRoom';

// The settings sheet: stream quality, the encoder, audio's status, and the
// server.
export function SettingsSheet({
  onClose,
  supportMatrix,
  codecMatrices,
  pipelineRef,
  touch,
  guidance,
  resolvedServerUrl,
  running,
  onChangeServer,
}: {
  onClose: () => void;
  supportMatrix: ComponentProps<typeof LadderPicker>['matrix'];
  codecMatrices: ComponentProps<typeof EncoderSettingsPanel>['codecMatrices'];
  pipelineRef: RefObject<BroadcastSessionLike | null>;
  touch: boolean;
  guidance: CaptureGuidance['guidance'];
  resolvedServerUrl: string;
  running: boolean;
  onChangeServer: () => void;
}) {
  return (
    <>
      <div className={styles.scrim} onClick={onClose} />
      <GlassPanel className={styles.settings} role="dialog" aria-label="Settings">
        <div className={styles.settingsHead}>
          <span>Settings</span>
          <IconButton label="Close" onClick={onClose}>
            <CloseIcon />
          </IconButton>
        </div>

        <section className={styles.group}>
          <h3 className={styles.groupTitle}>Stream quality</h3>
          <LadderPicker
            matrix={supportMatrix}
            onChange={(res, fps) => pipelineRef.current?.setLadder(res, fps)}
          />
          <DeliveryPicker onChange={(delivery) => pipelineRef.current?.setDelivery(delivery)} />
        </section>

        <section className={styles.group}>
          <h3 className={styles.groupTitle}>Advanced</h3>
          <EncoderSettingsPanel
            codecMatrices={codecMatrices}
            onChange={(settings) => pipelineRef.current?.setEncoderSettings(settings)}
          />
        </section>

        {/* A read-only echo of the browser-aware audio status: audio is
            always captured, so there is no setting to offer here. */}
        <section className={styles.group}>
          <h3 className={styles.groupTitle}>Audio</h3>
          <p className={styles.settingsAudioNote}>{(touch ? AUDIO_SETTINGS_TOUCH : AUDIO_SETTINGS)[guidance]}</p>
        </section>

        {allowCustomRelays() && (
          <section className={styles.group}>
            <h3 className={styles.groupTitle}>Server</h3>
            <p className={styles.settingsAudioNote}>
              Broadcasting to {relayHost(resolvedServerUrl)}
            </p>
            <Button
              variant="secondary"
              disabled={running}
              onClick={onChangeServer}
            >
              Change server…
            </Button>
          </section>
        )}

        <div className={styles.settingsFoot}>
          <a href="#/terms">Terms of use</a>
        </div>
      </GlassPanel>
    </>
  );
}

// The Room panel, in the server picker's idiom (a topbar IconButton opening
// a glass sheet). One field joins a code or a link, one button creates a
// room; either, used before the stream is live, waits on the card as a
// pending room.
export function RoomSheet({
  room,
  canMint,
  roomDraftParsed,
  roomDraftIsLink,
  roomDraftGrant,
  joinRoomFromDraft,
  newRoom,
}: {
  room: BroadcastRoomState;
  canMint: boolean;
  roomDraftParsed: ReturnType<typeof parseRoomLink>;
  roomDraftIsLink: boolean;
  roomDraftGrant: RoomGrant | null;
  joinRoomFromDraft: () => void;
  newRoom: () => void;
}) {
  const {
    setRoomPanelOpen,
    roomDraft,
    setRoomDraft,
    roomNote,
    setRoomNote,
    roomVoice,
    setRoomVoice,
    nameEditing,
    setNameEditing,
    roomLabel,
    setRoomLabel,
    focusNameRef,
    nameBeforeEditRef,
  } = room;
  return (
    <>
      <div className={styles.scrim} onClick={() => setRoomPanelOpen(false)} />
      <GlassPanel className={styles.settings} role="dialog" aria-label="Room">
        <div className={styles.settingsHead}>
          <span>Room</span>
          <IconButton label="Close" onClick={() => setRoomPanelOpen(false)}>
            <CloseIcon />
          </IconButton>
        </div>

        <section className={styles.group}>
          <h3 className={styles.groupTitle}>Join a room</h3>
          <form
            className={styles.joinRow}
            onSubmit={(e) => {
              e.preventDefault();
              joinRoomFromDraft();
            }}
          >
            <input
              className={styles.modalInput}
              value={roomDraft}
              onChange={(e) => {
                setRoomDraft(e.target.value);
                setRoomNote(null);
              }}
              placeholder="room code or link"
              aria-label="Room code or link"
              autoComplete="off"
              spellCheck={false}
            />
            <Button type="submit" disabled={roomDraft.trim() === ''}>
              Join
            </Button>
          </form>
          {roomDraftIsLink && roomDraftParsed && (
            <p className={styles.settingsAudioNote} data-testid="room-link-read">
              Room <code className={styles.roomCodeRead}>{roomDraftParsed.code}</code>
              {roomDraftGrant ? ' · key included' : ''}
            </p>
          )}
          {roomNote && <p className={styles.note}>{roomNote}</p>}
        </section>

        <div className={styles.orDivider} aria-hidden="true">
          or
        </div>

        <section className={styles.group}>
          <Button variant="secondary" onClick={newRoom}>
            <PeopleIcon /> Create a new room
          </Button>
          {/* F20 (UX audit): the options of Create, left-aligned under it as
              everything else in the sheet is, not centred as in a modal. */}
          <div className={styles.sheetChecks}>
            <label className={styles.sheetCheck}>
              <input type="checkbox" checked={roomVoice} onChange={(e) => setRoomVoice(e.target.checked)} />
              With voice chat, if the server has it
            </label>
          </div>
          {!canMint && <p className={styles.settingsAudioNote}>Made when you go live.</p>}
        </section>

        <section className={styles.nameBlock}>
          {nameEditing ? (
            <>
              {/* Save (or Enter) folds the field; Escape puts the old name
                  back. Focus loss does not: nothing on screen said it
                  would. The name applies as typed, so a join or create
                  made without Save still carries it. */}
              <form
                className={styles.joinRow}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (roomLabel.trim() !== '') setNameEditing(false);
                }}
              >
                <input
                  ref={(el) => {
                    if (el && focusNameRef.current) {
                      focusNameRef.current = false;
                      el.focus();
                    }
                  }}
                  className={styles.modalInput}
                  value={roomLabel}
                  maxLength={MAX_ROOM_LABEL_LEN}
                  onChange={(e) => setRoomLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Escape') return;
                    e.stopPropagation();
                    setRoomLabel(nameBeforeEditRef.current);
                    if (nameBeforeEditRef.current.trim() !== '') setNameEditing(false);
                  }}
                  placeholder="your name"
                  aria-label="Your name"
                  autoComplete="nickname"
                  spellCheck={false}
                />
                <Button type="submit" variant="secondary" aria-label="Save name" disabled={roomLabel.trim() === ''}>
                  Save
                </Button>
              </form>
              <p className={styles.settingsAudioNote}>Shown on your stream and in the room’s people list.</p>
            </>
          ) : (
            <p className={styles.settingsAudioNote}>
              Joining as <strong className={styles.nameStrong}>{roomLabel.trim()}</strong> ·{' '}
              <button
                type="button"
                className={styles.linkBtn}
                aria-label="Change your name"
                onClick={() => {
                  focusNameRef.current = true;
                  nameBeforeEditRef.current = roomLabel;
                  setNameEditing(true);
                }}
              >
                Change
              </button>
            </p>
          )}
        </section>
      </GlassPanel>
    </>
  );
}
