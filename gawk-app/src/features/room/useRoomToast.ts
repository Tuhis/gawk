import { useCallback, useEffect, useRef, useState } from 'react';

const TOAST_MS = 4000;

// The room's one toast, and the room chip's "Copied" flash.
export function useRoomToast() {
  // `note` is an optional second, quieter line (the copied-link note).
  const [toast, setToast] = useState<{ text: string; note?: string } | null>(null);
  // The room chip's "Copied" flash, like the stream code chip's.
  const [linkCopied, setLinkCopied] = useState(false);
  const linkCopiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (linkCopiedTimer.current !== null) clearTimeout(linkCopiedTimer.current);
  }, []);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback((text: string, note?: string) => {
    setToast({ text, note });
    if (toastTimer.current !== null) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);
  const clearToast = useCallback(() => setToast(null), []);
  useEffect(() => () => {
    if (toastTimer.current !== null) clearTimeout(toastTimer.current);
  }, []);
  const flashLinkCopied = useCallback(() => {
    setLinkCopied(true);
    if (linkCopiedTimer.current !== null) clearTimeout(linkCopiedTimer.current);
    linkCopiedTimer.current = setTimeout(() => setLinkCopied(false), 1800);
  }, []);

  return { toast, showToast, clearToast, linkCopied, flashLinkCopied };
}
