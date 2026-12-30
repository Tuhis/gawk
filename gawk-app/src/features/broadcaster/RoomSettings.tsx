import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import styles from './broadcaster.module.css';
import { Button } from '../../ui/Button';
import { PeopleIcon } from '../../ui/Icons';
import { MAX_ROOM_LABEL_LEN, type RoomPeek } from '../../transport/wire';
import { whoIsHere } from '../room/lobby/lobbyCopy';
import { peekSupported, useRoomPeek } from '../room/lobby/useRoomPeek';
import type { BroadcastRoomActions, BroadcastRoomState, RoomChoice } from './useBroadcastRoom';

// A typed code is looked up once the typing pauses: every look is a
// connection the relay counts.
const LOOK_AFTER_MS = 500;

const CHOICES: { id: RoomChoice; title: string; line: string }[] = [
  { id: 'new', title: 'Create a new room', line: 'One link for everyone: friends watch and can add their own streams.' },
  { id: 'join', title: 'Join a friend’s room', line: 'Your stream shows up beside theirs.' },
  { id: 'none', title: 'No room', line: 'Just your stream. People with its link can only watch.' },
];

// The first part of Settings. Before the stream is live it is a choice, what
// happens when it goes live, and nothing in it acts at once. While it is live
// outside a room its two buttons act at once, and say "now".
export function RoomSettings({
  room,
  actions,
  live,
  locked = false,
}: {
  room: BroadcastRoomState;
  actions: BroadcastRoomActions;
  live: boolean;
  // The start under way can only go to the chosen room.
  locked?: boolean;
}) {
  const titleId = useId();
  const codeRef = useRef<HTMLInputElement | null>(null);
  const { roomChoice, setRoomChoice, roomNote } = room;

  // A Start without the code, which opened the sheet to ask for it.
  useEffect(() => {
    if (roomNote) codeRef.current?.focus({ preventScroll: true });
  }, [roomNote]);

  const voice = (
    <label className={styles.optionSwitch}>
      <span>
        Voice chat <span className={styles.optionLine}>if this server has it</span>
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label="Voice chat"
        checked={room.roomVoice}
        onChange={(e) => room.setRoomVoice(e.target.checked)}
      />
    </label>
  );
  const name = <NameField room={room} />;

  if (live) {
    return (
      <section className={styles.group}>
        <h3 className={styles.groupTitle}>Room</h3>
        <p className={styles.settingsAudioNote}>Your stream isn’t in a room. In one, friends can add their streams beside yours.</p>
        <div className={styles.option}>
          {voice}
          <Button variant="secondary" onClick={actions.newRoom}>
            <PeopleIcon /> Create a room now
          </Button>
        </div>
        <form
          className={styles.option}
          onSubmit={(e) => {
            e.preventDefault();
            actions.joinRoomFromDraft();
          }}
        >
          <CodeField room={room} actions={actions} inputRef={codeRef} />
          <Button type="submit" variant="secondary" disabled={room.roomDraft.trim() === ''}>
            Join now
          </Button>
        </form>
        {name}
      </section>
    );
  }

  const inside: Record<RoomChoice, ReactNode> = {
    new: (
      <>
        {voice}
        {name}
      </>
    ),
    join: (
      <>
        <CodeField room={room} actions={actions} inputRef={codeRef} disabled={locked} />
        {name}
      </>
    ),
    none: null,
  };
  return (
    <section className={styles.group} role="radiogroup" aria-labelledby={titleId}>
      <h3 id={titleId} className={styles.groupTitle}>
        When you go live
      </h3>
      {CHOICES.map((c) => {
        const on = roomChoice === c.id;
        return (
          <div key={c.id} className={styles.option} data-on={on}>
            <label className={styles.optionHead}>
              <input
                type="radio"
                name={titleId}
                aria-label={c.title}
                checked={on}
                disabled={locked}
                onChange={() => setRoomChoice(c.id)}
              />
              <span>
                <span className={styles.optionTitle}>{c.title}</span>
                <span className={styles.optionLine}>{c.line}</span>
              </span>
            </label>
            {on && inside[c.id]}
          </div>
        );
      })}
    </section>
  );
}

// One field for a code or a link, and what the server says about it.
function CodeField({
  room,
  actions,
  inputRef,
  disabled = false,
}: {
  room: BroadcastRoomState;
  actions: BroadcastRoomActions;
  inputRef: React.RefObject<HTMLInputElement | null>;
  disabled?: boolean;
}) {
  const { roomDraftParsed, roomDraftIsLink, roomDraftGrant } = actions;
  return (
    <div className={styles.optionField}>
      <input
        ref={inputRef}
        className={styles.modalInput}
        value={room.roomDraft}
        disabled={disabled}
        onChange={(e) => actions.typeRoomDraft(e.target.value)}
        placeholder="Room code or link"
        aria-label="Room code or link"
        autoComplete="off"
        spellCheck={false}
      />
      {roomDraftIsLink && roomDraftParsed && (
        <p className={styles.optionLine} data-testid="room-link-read">
          Room <code className={styles.roomCodeRead}>{roomDraftParsed.code}</code>
          {roomDraftGrant ? ' · key included' : ''}
        </p>
      )}
      {room.roomNote ? (
        <p className={styles.note} role="alert">
          {room.roomNote}
        </p>
      ) : (
        roomDraftParsed && peekSupported() && <RoomLook code={roomDraftParsed.code} />
      )}
    </div>
  );
}

function foundLine(peek: RoomPeek): string {
  // A room that asks before people join gives a count and no names.
  const who = whoIsHere(peek.asks ? { count: peek.count, names: [] } : peek);
  return `Found it. ${who.endsWith('.') ? who : `${who}.`}`;
}

// Whether the room is there, and who is in it. The answer never holds a join
// back: an older server, or a limit reached, cannot tell.
function RoomLook({ code }: { code: string }) {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setSettled(code), LOOK_AFTER_MS);
    return () => clearTimeout(t);
  }, [code]);
  const view = useRoomPeek(settled === code ? code : null, {}, true);
  const looking = settled !== code || view.status === 'looking';
  return (
    <p className={styles.optionLine} role="status" data-testid="room-look" data-found={!looking && view.status === 'live'}>
      {looking
        ? 'Looking for the room…'
        : view.status === 'live'
          ? foundLine(view.peek)
          : view.status === 'ended'
            ? 'This room has closed.'
            : 'Can’t find this room right now. Check the code with your friend.'}
    </p>
  );
}

function NameField({ room }: { room: BroadcastRoomState }) {
  return (
    <label className={styles.optionField}>
      <span className={styles.optionLine}>Your name in the room</span>
      <input
        className={styles.modalInput}
        value={room.roomLabel}
        maxLength={MAX_ROOM_LABEL_LEN}
        onChange={(e) => room.typeName(e.target.value)}
        placeholder="Guest"
        aria-label="Your name"
        autoComplete="nickname"
        spellCheck={false}
      />
    </label>
  );
}
