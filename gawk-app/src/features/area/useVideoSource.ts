import { useEffect, useRef, useState } from 'react';
import type { Size } from '../../media/area';

// The size of what a <video> plays, kept current; null before it is known.
export function useVideoSource(stream: MediaStream | null) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const { videoWidth: width, videoHeight: height } = el;
      if (width > 0 && height > 0) setSize((s) => (s && s.width === width && s.height === height ? s : { width, height }));
    };
    el.addEventListener('loadedmetadata', read);
    el.addEventListener('resize', read);
    el.srcObject = stream;
    void el.play?.()?.catch?.(() => {
      /* autoplay races on mount */
    });
    read();
    return () => {
      el.removeEventListener('loadedmetadata', read);
      el.removeEventListener('resize', read);
      el.srcObject = null;
    };
  }, [stream]);
  return { ref, size };
}
