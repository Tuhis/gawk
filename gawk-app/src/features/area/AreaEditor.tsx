// R102 (docs/105 D5, §5.1): draws the area to share over the live, uncut
// picture of the screen. The broadcast is held while this is open; nothing
// here reaches it until the primary button.
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
  areaFromPixels,
  drawArea,
  moveArea,
  resizeArea,
  targetPixels,
  wideArea,
  type AreaChoice,
  type AreaTarget,
  type Handle,
  type PixelRect,
} from '../../media/area';
import { lastAreaFor } from '../../state/lastArea';
import { Button } from '../../ui/Button';
import { useEscape } from '../../lib/useEscape';
import { useVideoSource } from './useVideoSource';
import {
  DRAW_HINT,
  EDITOR_NEEDED_TITLE,
  EDITOR_TITLE,
  END_LABEL,
  GO_LIVE_LABEL,
  KEYBOARD_HELP,
  LAST_AREA_LABEL,
  SHARE_AREA_LABEL,
  SOUND_NOTE,
  VIEWERS_WAIT_NOTE,
  WHOLE_SCREEN_LABEL,
  WIDE_LABEL,
} from './areaCopy';
import styles from './area.module.css';

// Why the editor is open: before going live, to change a live area, or
// because the screen changed and the old area no longer fits (D4).
export type AreaEditorMode = 'start' | 'change' | 'needed';

const HANDLES: Array<[string, Handle]> = [
  ['nw', { h: -1, v: -1 }],
  ['n', { h: 0, v: -1 }],
  ['ne', { h: 1, v: -1 }],
  ['e', { h: 1, v: 0 }],
  ['se', { h: 1, v: 1 }],
  ['s', { h: 0, v: 1 }],
  ['sw', { h: -1, v: 1 }],
  ['w', { h: -1, v: 0 }],
];

// How near a guide pulls, in pixels on the page.
const SNAP_PX = 8;
const KEY_STEP = 20;
const KEY_STEP_FINE = 2;

type Drag = { kind: 'draw' | 'move' | Handle; x: number; y: number; from: PixelRect | null };

export function AreaEditor({
  stream,
  mode,
  current,
  onConfirm,
  onCancel,
  onEnd,
}: {
  stream: MediaStream;
  mode: AreaEditorMode;
  // What is live now, to start from.
  current: AreaTarget | null;
  onConfirm: (target: AreaTarget) => void;
  onCancel: () => void;
  onEnd: () => void;
}) {
  const { ref: videoRef, size: source } = useVideoSource(stream);
  const [choice, setChoice] = useState<AreaChoice | null>(current === 'whole' ? null : current);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const areaRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const titleId = useId();
  const helpId = useId();

  // The rounded area, exactly what would be sent. Null on a screen of another
  // shape than it was drawn on.
  const px = source && choice ? targetPixels(choice, source) : null;
  const last = source ? lastAreaFor(source) : null;

  // A modal dialog: the page behind it is inert and Tab stays inside.
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (typeof el.showModal === 'function') el.showModal();
    else el.setAttribute('open', '');
    return () => el.close?.();
  }, []);
  useEscape(mode !== 'needed', onCancel);

  const put = (next: PixelRect) => {
    if (source) setChoice({ rect: areaFromPixels(next, source), source });
  };

  // The pointer in source pixels, and what SNAP_PX is there.
  const locate = (e: PointerEvent) => {
    const box = boxRef.current?.getBoundingClientRect();
    if (!box || !source || !(box.width > 0)) return null;
    const scale = source.width / box.width;
    return { x: (e.clientX - box.left) * scale, y: (e.clientY - box.top) * scale, reach: e.altKey ? 0 : SNAP_PX * scale };
  };
  const press = (e: PointerEvent<HTMLElement>, kind: Drag['kind']) => {
    const at = e.button === 0 ? locate(e) : null;
    if (!at) return;
    e.stopPropagation();
    dragRef.current = { kind, x: at.x, y: at.y, from: px };
    boxRef.current?.setPointerCapture?.(e.pointerId);
  };
  const drag = (e: PointerEvent) => {
    const d = dragRef.current;
    const at = d && locate(e);
    if (!d || !at || !source) return;
    const dx = at.x - d.x;
    const dy = at.y - d.y;
    if (d.kind === 'draw') {
      // A click is not a drawing.
      if (Math.hypot(dx, dy) > at.reach / 2) put(drawArea(d, at, source, at.reach));
    } else if (d.from) {
      put(d.kind === 'move' ? moveArea(d.from, dx, dy, source, at.reach) : resizeArea(d.from, d.kind, dx, dy, source, at.reach));
    }
  };
  const release = () => {
    dragRef.current = null;
  };

  const nudge = (e: KeyboardEvent) => {
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!dir || !px || !source) return;
    e.preventDefault();
    const step = e.altKey ? KEY_STEP_FINE : KEY_STEP;
    const [dx, dy] = [dir[0] * step, dir[1] * step];
    put(e.shiftKey ? resizeArea(px, { h: 1, v: 1 }, dx, dy, source) : moveArea(px, dx, dy, source));
  };

  const pick = (next: PixelRect | null) => {
    if (next) put(next);
    // The area takes the keyboard once it exists.
    setTimeout(() => areaRef.current?.focus(), 0);
  };

  const percent = (n: number, of: number) => `${(100 * n) / of}%`;
  const hasSound = (stream.getAudioTracks?.().length ?? 0) > 0;
  const notes = [!px && DRAW_HINT, mode !== 'start' && VIEWERS_WAIT_NOTE, hasSound && SOUND_NOTE].filter(Boolean);

  return (
    <dialog
      ref={dialogRef}
      className={styles.editor}
      aria-labelledby={titleId}
      data-testid="area-editor"
      data-mode={mode}
      // Escape is useEscape's; the page's own hotkeys stay out.
      onCancel={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') e.stopPropagation();
      }}
    >
      <header className={styles.head}>
        <h2 id={titleId} className={styles.title}>
          {mode === 'needed' ? EDITOR_NEEDED_TITLE : EDITOR_TITLE}
        </h2>
        <p className={styles.note}>{notes.join(' ')}</p>
      </header>

      <div className={styles.stage}>
        <div
          ref={boxRef}
          className={styles.box}
          data-testid="area-picture"
          style={
            source
              ? { aspectRatio: `${source.width} / ${source.height}`, width: `min(100cqw, ${(100 * source.width) / source.height}cqh)` }
              : { visibility: 'hidden' }
          }
          onPointerDown={(e) => press(e, 'draw')}
          onPointerMove={drag}
          onPointerUp={release}
          onPointerCancel={release}
        >
          <video ref={videoRef} muted playsInline className={styles.picture} />
          {px && source && (
            <div
              ref={areaRef}
              className={styles.area}
              role="group"
              tabIndex={0}
              aria-label={`Shared area, ${px.width} by ${px.height}`}
              aria-describedby={helpId}
              data-testid="area"
              style={{
                left: percent(px.x, source.width),
                top: percent(px.y, source.height),
                width: percent(px.width, source.width),
                height: percent(px.height, source.height),
              }}
              onPointerDown={(e) => press(e, 'move')}
              onKeyDown={nudge}
            >
              {HANDLES.map(([name, handle]) => (
                <span
                  key={name}
                  className={styles.handle}
                  data-handle={name}
                  aria-hidden="true"
                  onPointerDown={(e) => press(e, handle)}
                />
              ))}
            </div>
          )}
        </div>
      </div>
      <p id={helpId} hidden>
        {KEYBOARD_HELP}
      </p>

      <footer className={styles.foot}>
        <div className={styles.group}>
          <Button variant="ghost" disabled={!source} onClick={() => pick(source && wideArea(source))}>
            {WIDE_LABEL}
          </Button>
          {last && (
            <Button variant="ghost" onClick={() => pick(source && targetPixels(last, source))}>
              {LAST_AREA_LABEL}
            </Button>
          )}
          <span className={styles.size} role="status">
            {px ? `${px.width} × ${px.height}` : ''}
          </span>
        </div>
        <div className={styles.group}>
          {mode === 'needed' ? (
            <>
              <Button variant="ghost" onClick={onEnd}>
                {END_LABEL}
              </Button>
              <Button variant="secondary" onClick={() => onConfirm('whole')}>
                {WHOLE_SCREEN_LABEL}
              </Button>
            </>
          ) : (
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button disabled={!px} onClick={() => px && source && onConfirm({ rect: areaFromPixels(px, source), source })}>
            {mode === 'start' ? GO_LIVE_LABEL : SHARE_AREA_LABEL}
          </Button>
        </div>
      </footer>
    </dialog>
  );
}
