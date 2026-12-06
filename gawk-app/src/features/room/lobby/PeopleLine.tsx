import styles from './lobby.module.css';
import { initialOf } from '../stage/stagePeople';

const HUES = 6;

// The voice panel's hash (VoicePanel.tsx hueOf): a name keeps its colour.
function hueOf(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return h % HUES;
}

// How many faces stand for the room; the line beside them counts the rest.
export const PEOPLE_LINE_FACES = 3;

// Up to three people's initials and one line of text: who is in a room, as
// the lobby and the after-call screen show it. `dot` draws the green mark
// before the text (the after-call screen's "still there").
export function PeopleLine({ names, text, dot = false }: { names: readonly string[]; text: string; dot?: boolean }) {
  const faces = names.filter((n) => n !== '').slice(0, PEOPLE_LINE_FACES);
  return (
    <div className={styles.people} data-testid="people-line">
      {faces.length > 0 && (
        <span className={styles.avatars} aria-hidden="true">
          {faces.map((name, i) => (
            // The position is part of the key: two people may share a name.
            <span key={`${i}:${name}`} className={styles.avatar} data-hue={hueOf(name)}>
              {initialOf(name)}
            </span>
          ))}
        </span>
      )}
      <span className={styles.peopleText} role="status">
        {dot ? (
          <span className={styles.endedStatus}>
            <span className={styles.dot} aria-hidden="true" />
            {text}
          </span>
        ) : (
          text
        )}
      </span>
    </div>
  );
}
