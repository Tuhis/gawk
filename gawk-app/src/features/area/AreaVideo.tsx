// R102 (docs/105 §5.1): the broadcaster's own picture of a stream that shares
// part of a screen, cut to that part. The <video> plays the whole capture, so
// the cut is CSS; until its size is known, nothing shows.
import { useEffect } from 'react';
import { targetPixels, type AreaTarget } from '../../media/area';
import { useVideoSource } from './useVideoSource';
import styles from './area.module.css';

export function AreaVideo({
  stream,
  target,
  onSize,
  testId,
}: {
  stream: MediaStream;
  // Null: nothing has been chosen, so nothing shows.
  target: AreaTarget | null;
  // The shown part's size in source pixels.
  onSize?: (width: number, height: number) => void;
  testId?: string;
}) {
  const { ref, size } = useVideoSource(stream);
  const px = size && target ? targetPixels(target, size) : null;
  const width = px?.width ?? 0;
  const height = px?.height ?? 0;
  useEffect(() => {
    if (width > 0 && height > 0) onSize?.(width, height);
  }, [width, height, onSize]);
  return (
    <div className={styles.fit}>
      <div
        className={styles.crop}
        data-testid={testId && `${testId}-crop`}
        style={px ? { aspectRatio: `${width} / ${height}`, width: `min(100cqw, ${(100 * width) / height}cqh)` } : { visibility: 'hidden' }}
      >
        <video
          ref={ref}
          muted
          playsInline
          data-testid={testId}
          style={
            px && size
              ? {
                  width: `${(100 * size.width) / width}%`,
                  height: `${(100 * size.height) / height}%`,
                  left: `${(-100 * px.x) / width}%`,
                  top: `${(-100 * px.y) / height}%`,
                }
              : undefined
          }
        />
      </div>
    </div>
  );
}
