// The call at phone width (R89 CM6, docs/93 OD9, OD12, OD23; canvas board
// P3): a phone shows Focus only, as today, laid out as two pages — the stream
// and the people — with a horizontal swipe between them and an indicator that
// can also be tapped or driven from the keyboard.
//
// Only the page that is showing draws its faces, so a face on the other page
// holds no /subscribe session (D20). The people page lies over the stream
// page, which keeps playing underneath: its sound is part of the call.

import type { CSSProperties, KeyboardEvent } from 'react';
import styles from './stage.module.css';
import { ScreenIcon } from '../../../ui/Icons';
import { moreFacesLabel } from '../camera/cameraCopy';
import { PAGES_LABEL, PEOPLE_PAGE_LABEL, STREAM_PAGE_LABEL } from '../roomCopy';
import { Face, type FaceMenuOpener } from './Face';
import type { PhonePage } from './phonePages';
import {
  PHONE_BUBBLE_PX,
  PHONE_TILE_GAP_PX,
  PHONE_TILE_HEIGHT_PX,
  TOUCH_TARGET_PX,
  initialOf,
  type ColumnFace,
  type StagePerson,
} from './stagePeople';

// The page indicator: two dots, each a tab with a thumb-sized target.
export function PageDots({ page, onPage, raised }: { page: PhonePage; onPage: (page: PhonePage) => void; raised: boolean }) {
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next: PhonePage = e.key === 'ArrowRight' ? 'people' : 'stream';
    onPage(next);
    e.currentTarget.querySelector<HTMLElement>(`[data-page="${next}"]`)?.focus();
  };
  return (
    <div
      className={styles.pageDots}
      role="tablist"
      aria-label={PAGES_LABEL}
      data-testid="page-dots"
      data-raised={raised ? 'true' : 'false'}
      style={{ '--touch-target': `${TOUCH_TARGET_PX}px` } as CSSProperties}
      onKeyDown={onKey}
    >
      {(['stream', 'people'] as const).map((p) => (
        <button
          key={p}
          type="button"
          role="tab"
          className={styles.pageTab}
          aria-selected={page === p}
          aria-label={p === 'stream' ? STREAM_PAGE_LABEL : PEOPLE_PAGE_LABEL}
          tabIndex={page === p ? 0 : -1}
          data-page={p}
          onClick={() => onPage(p)}
        >
          <span className={styles.pageDot} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

// The stream page's one floating face: whoever is talking, bottom right of
// the stream, above your own circle (SelfFace.tsx). Nobody talking, nobody
// here: your own circle is what shows you yourself (docs/95 D9). Everyone
// else is one swipe away.
export function PhoneSpeaker({
  face,
  video,
  hasMenu,
  onMenu,
  raised,
  liftPx = 0,
}: {
  face: ColumnFace;
  video: boolean;
  hasMenu: boolean;
  onMenu: FaceMenuOpener;
  raised: boolean;
  // As your own circle under it: up by the stack above the call bar.
  liftPx?: number;
}) {
  return (
    <div
      className={styles.phoneSpeaker}
      data-testid="phone-speaker"
      data-raised={raised ? 'true' : 'false'}
      style={{ '--bubble': `${PHONE_BUBBLE_PX}px`, '--self-lift': `${liftPx}px` } as CSSProperties}
    >
      <Face person={face.person} kind="bubble" speaking screen={face.screen} video={video} onMenu={hasMenu ? onMenu : undefined} />
    </div>
  );
}

interface PeoplePageProps {
  visible: StagePerson[];
  // Behind "+N": their initials, and the People panel one tap away.
  hidden: StagePerson[];
  // Whose camera plays (the face limit, and "Hide camera for you").
  plays: (person: StagePerson) => boolean;
  // The person's stream is on the stream page: a screen icon on their name.
  streams: (person: StagePerson) => boolean;
  isSpeaking: (person: StagePerson) => boolean;
  hasMenu: (person: StagePerson) => boolean;
  onMenu: FaceMenuOpener;
  onMore: () => void;
  // The stream to go back to, when there is one: its label, as a thumbnail's.
  backLabel: string | null;
  onBack: () => void;
  // The bottom sheet is open under it.
  sheet: boolean;
  // The tiles' height (phoneTileHeight).
  tileHeightPx?: number;
}

// The people page: everyone else on the stage as a tile, two to a row.
export function PhonePeoplePage({
  visible,
  hidden,
  plays,
  streams,
  isSpeaking,
  hasMenu,
  onMenu,
  onMore,
  backLabel,
  onBack,
  sheet,
  tileHeightPx = PHONE_TILE_HEIGHT_PX,
}: PeoplePageProps) {
  return (
    <div
      className={styles.phonePeople}
      role="group"
      aria-label={PEOPLE_PAGE_LABEL}
      data-testid="phone-people"
      data-sheet={sheet ? 'true' : 'false'}
      style={
        {
          '--phone-tile': `${tileHeightPx}px`,
          '--phone-gap': `${PHONE_TILE_GAP_PX}px`,
          '--touch-target': `${TOUCH_TARGET_PX}px`,
        } as CSSProperties
      }
    >
      <div className={styles.phoneGrid}>
        {visible.map((person) => (
          <Face
            key={person.key}
            person={person}
            kind="tile"
            speaking={isSpeaking(person)}
            screen={streams(person)}
            video={plays(person)}
            onMenu={hasMenu(person) ? onMenu : undefined}
          />
        ))}
        {hidden.length > 0 && (
          <button
            type="button"
            className={[styles.more, styles.phoneMore].join(' ')}
            data-testid="face-more"
            data-kind="tile"
            aria-label={moreFacesLabel(hidden.length)}
            onClick={onMore}
          >
            <span className={styles.moreInitials} aria-hidden="true">
              {hidden.slice(0, 3).map((p) => (
                <span key={p.key} className={styles.moreInitial}>
                  {initialOf(p.name)}
                </span>
              ))}
            </span>
            +{hidden.length}
          </button>
        )}
      </div>
      {backLabel !== null && (
        <button type="button" className={styles.phoneBack} onClick={onBack}>
          <ScreenIcon /> <span className={styles.nameText}>Back to {backLabel}</span>
        </button>
      )}
    </div>
  );
}
