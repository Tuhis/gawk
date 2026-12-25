// R102 (docs/105 D5): the page's side of sharing part of a screen, for the
// broadcaster page and for a share inside a call. It opens and closes the
// editor and tells the broadcast to hold, apply or go back.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AreaTarget } from '../../media/area';
import { rememberArea } from '../../state/lastArea';
import type { BroadcastSessionLike } from '../../transport/broadcaster';
import type { AreaEditorMode } from './AreaEditor';

// Runs once the page has painted without the editor. A hidden page paints
// nothing, hence the timer.
const PAINT_TIMEOUT_MS = 300;
export function afterPaint(run: () => void): void {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    run();
  };
  setTimeout(once, PAINT_TIMEOUT_MS);
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(once));
}

export interface ShareArea {
  // This broadcast shares part of a screen (or the whole, once so chosen).
  active: boolean;
  target: AreaTarget | null;
  editor: AreaEditorMode | null;
  begin: (wanted: boolean) => void;
  // The picked screen is here: draw on it.
  picked: () => void;
  open: () => void;
  confirm: (target: AreaTarget) => void;
  cancel: () => void;
  // The broadcast held itself: the area no longer fits the screen.
  needed: () => void;
}

export function useShareArea(sessionRef: { readonly current: BroadcastSessionLike | null }): ShareArea {
  const [active, setActive] = useState(false);
  const [target, setTarget] = useState<AreaTarget | null>(null);
  const [editor, setEditor] = useState<AreaEditorMode | null>(null);
  // Bumped whenever the editor opens or the broadcast changes: an order still
  // waiting for a paint must not reach a broadcast the editor is open over.
  const runRef = useRef(0);
  useEffect(
    () => () => {
      runRef.current++;
    },
    [],
  );

  const begin = useCallback((wanted: boolean) => {
    runRef.current++;
    setActive(wanted);
    setTarget(null);
    setEditor(null);
  }, []);
  const picked = useCallback(() => {
    runRef.current++;
    setEditor('start');
  }, []);
  const open = useCallback(() => {
    runRef.current++;
    // Held first, so no picture of the editor can be on its way.
    sessionRef.current?.setArea({ op: 'hold' });
    setEditor((e) => e ?? 'change');
  }, [sessionRef]);
  const needed = useCallback(() => {
    runRef.current++;
    setEditor('needed');
  }, []);
  const close = useCallback(
    (command: Parameters<BroadcastSessionLike['setArea']>[0]) => {
      const run = ++runRef.current;
      setEditor(null);
      afterPaint(() => {
        if (run === runRef.current) sessionRef.current?.setArea(command);
      });
    },
    [sessionRef],
  );
  const confirm = useCallback(
    (next: AreaTarget) => {
      if (next !== 'whole') rememberArea(next);
      setTarget(next);
      close({ op: 'apply', target: next });
    },
    [close],
  );
  const cancel = useCallback(() => close({ op: 'cancel' }), [close]);

  return { active, target, editor, begin, picked, open, confirm, cancel, needed };
}
