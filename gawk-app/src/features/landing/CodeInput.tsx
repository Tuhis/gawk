import { useRef } from 'react';
import styles from './CodeInput.module.css';
import { findBroadcastId, sanitizeBroadcastId } from '../../lib/broadcastId';
import { BROADCAST_ID_LENGTH } from '../../transport/wire';

interface Props {
  value: string;
  onChange: (value: string) => void;
  onComplete?: (value: string) => void;
  onEnter?: () => void;
  // A pasted link, whole: the page decides where it goes.
  onLink?: (text: string) => void;
  // A typed character no code has (0, O, 1, I, L): it is dropped, and the
  // page says why.
  onUnusable?: () => void;
  autoFocus?: boolean;
}

// Segmented code entry. One real, visually-hidden <input> captures
// all typing/paste/backspace; the N boxes are presentational, rendered from the
// value. This makes paste, caret handling, and IME "just work" (the browser
// owns the field) while we still sanitize to the code alphabet on every change.
// The active box is the next empty slot, which reads as auto-advance.
export function CodeInput({
  value,
  onChange,
  onComplete,
  onEnter,
  onLink,
  onUnusable,
  autoFocus,
}: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const activeIndex = Math.min(value.length, BROADCAST_ID_LENGTH - 1);

  // No maxLength on the field: the browser cuts a paste to it before anything
  // here sees the text, which lost the end of " K7QMXR" and of every link.
  const onText = (raw: string) => {
    const inserted = raw.startsWith(value) ? raw.slice(value.length) : raw;
    // More than one character at once is a paste (or a keyboard's clipboard
    // chip, which fires no paste event).
    if (inserted.length > 1) {
      if (inserted.includes('/')) {
        onLink?.(inserted.trim());
        return;
      }
      const code = findBroadcastId(inserted);
      if (code !== null) {
        if (code !== value) onChange(code);
        onComplete?.(code);
        return;
      }
    }
    const clean = sanitizeBroadcastId(raw);
    if (clean === value) {
      if (/[0O1IL]/i.test(inserted)) onUnusable?.();
      return;
    }
    onChange(clean);
    if (clean.length === BROADCAST_ID_LENGTH) onComplete?.(clean);
  };

  return (
    <div className={styles.wrap} onClick={() => inputRef.current?.focus()}>
      <div className={styles.boxes} aria-hidden="true">
        {Array.from({ length: BROADCAST_ID_LENGTH }, (_, i) => (
          <div
            key={i}
            className={[
              styles.box,
              value[i] ? styles.filled : '',
              i === activeIndex ? styles.active : '',
            ]
              .filter(Boolean)
              .join(' ')}
            data-active={i === activeIndex ? 'true' : undefined}
          >
            {value[i] ?? ''}
          </div>
        ))}
      </div>
      <input
        ref={inputRef}
        className={styles.input}
        value={value}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onEnter?.();
        }}
        inputMode="text"
        autoComplete="off"
        enterKeyHint="go"
        autoCapitalize="characters"
        spellCheck={false}
        aria-label="Join code"
        // eslint-disable-next-line jsx-a11y/no-autofocus -- the code field is
        // the sole purpose of the landing page; focusing it is expected.
        autoFocus={autoFocus}
      />
    </div>
  );
}
