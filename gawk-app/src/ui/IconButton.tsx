import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import styles from './IconButton.module.css';

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  // Required: icon-only buttons must carry an accessible name.
  label: string;
  children: ReactNode;
  // 'danger' is for the exits (Leave stream, Leave room, Stop broadcast): red
  // at rest and on hover. Use it rather than a screen-level colour override,
  // which ties `.iconBtn` on specificity and loses to stylesheet order (F6).
  tone?: 'danger';
  // React 19 passes refs as ordinary props; declared so callers that need the
  // element (menu anchoring) can reach it.
  ref?: Ref<HTMLButtonElement>;
}

export function IconButton({ label, tone, className, children, type = 'button', ...rest }: Props) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={[styles.iconBtn, tone === 'danger' && styles.danger, className].filter(Boolean).join(' ')}
      {...rest}
    >
      {children}
    </button>
  );
}
