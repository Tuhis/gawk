// Touch gestures on a video stage (mobile review F2): a double tap toggles
// fullscreen, as in YouTube's player, and two fingers pinch the picture up to
// 4× and drag it around, so a game's minimap or chat can be read on a phone.
// While zoomed, a double tap goes back to 1× instead.
//
// The geometry is pure (zoomFor, clampPan) so it is tested without a DOM; the
// hook only feeds it pointer events and writes a transform.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

import { DOUBLE_TAP_MS, DOUBLE_TAP_SLOP_PX, TAP_SLOP_PX, ownsGesture } from './gestureTargets';

export { DOUBLE_TAP_MS, DOUBLE_TAP_SLOP_PX };
export const MAX_ZOOM = 4;

export interface Zoom {
  scale: number;
  // The picture's offset from centred, in CSS pixels of the stage.
  x: number;
  y: number;
}

export const NO_ZOOM: Zoom = { scale: 1, x: 0, y: 0 };

// A pan keeps the scaled picture covering the stage: at scale s the picture
// is s times the stage, so it may move at most (s − 1) / 2 of the stage's
// size either way.
export function clampPan(z: Zoom, width: number, height: number): Zoom {
  const mx = ((z.scale - 1) * width) / 2;
  const my = ((z.scale - 1) * height) / 2;
  return { scale: z.scale, x: Math.max(-mx, Math.min(mx, z.x)), y: Math.max(-my, Math.min(my, z.y)) };
}

// One step of a pinch: the distance between the fingers went from d0 to d1
// and their midpoint moved by (dx, dy). The scale follows the distance; the
// pan follows the midpoint. Under 1.05× snaps back to no zoom.
export function zoomFor(start: Zoom, d0: number, d1: number, dx: number, dy: number, width: number, height: number): Zoom {
  if (d0 <= 0) return start;
  const scale = Math.max(1, Math.min(MAX_ZOOM, start.scale * (d1 / d0)));
  if (scale < 1.05) return NO_ZOOM;
  return clampPan({ scale, x: start.x + dx, y: start.y + dy }, width, height);
}

interface Point {
  x: number;
  y: number;
}

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export interface StageGestures {
  handlers: {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
  };
  zoom: Zoom;
  resetZoom: () => void;
}

export function useStageGestures(opts: {
  onDoubleTap: () => void;
  // The stage, whose size bounds the pan.
  stageRef: RefObject<HTMLElement | null>;
  // Pinch zoom on or off (off on a desktop pointer, and while a card or
  // overlay owns the stage).
  zoomable: boolean;
}): StageGestures {
  const onDoubleTapRef = useRef(opts.onDoubleTap);
  useEffect(() => {
    onDoubleTapRef.current = opts.onDoubleTap;
  });
  const [zoom, setZoomState] = useState<Zoom>(NO_ZOOM);
  const zoomRef = useRef(zoom);
  // The ref follows every write, so a handler reads the zoom it just set.
  const setZoom = useCallback((z: Zoom) => {
    zoomRef.current = z;
    setZoomState(z);
  }, []);

  const pointers = useRef(new Map<number, Point>());
  // Where each pointer went down: a release far from it is a drag.
  const downAt = useRef(new Map<number, Point>());
  // The gesture in progress: a pinch (two fingers) or a pan (one, zoomed).
  const gesture = useRef<{ kind: 'pinch' | 'pan'; start: Zoom; d0: number; m0: Point } | null>(null);
  const lastTap = useRef<{ t: number; p: Point } | null>(null);
  // A finger that pinched or panned does not also count as a tap.
  const moved = useRef(false);

  const size = () => {
    const r = opts.stageRef.current?.getBoundingClientRect();
    return { w: r?.width ?? 0, h: r?.height ?? 0 };
  };

  const begin = () => {
    const pts = [...pointers.current.values()];
    if (pts.length >= 2 && opts.zoomable) {
      gesture.current = { kind: 'pinch', start: zoomRef.current, d0: dist(pts[0], pts[1]), m0: mid(pts[0], pts[1]) };
    } else if (pts.length === 1 && opts.zoomable && zoomRef.current.scale > 1) {
      gesture.current = { kind: 'pan', start: zoomRef.current, d0: 0, m0: pts[0] };
    } else {
      gesture.current = null;
    }
  };

  const resetZoom = useCallback(() => setZoom(NO_ZOOM), [setZoom]);

  // The zoom never outlives a zoomable stage (the stream ended, a card is
  // up) or a resize of it (rotation, fullscreen), which would leave the pan
  // off its new bounds.
  const [wasZoomable, setWasZoomable] = useState(opts.zoomable);
  if (wasZoomable !== opts.zoomable) {
    setWasZoomable(opts.zoomable);
    if (!opts.zoomable) setZoomState(NO_ZOOM);
  }
  // The handlers read the zoom through the ref; a reset above lands here
  // before the browser can deliver the next pointer event.
  useLayoutEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);
  useEffect(() => {
    const reset = () => setZoom(NO_ZOOM);
    window.addEventListener('resize', reset);
    document.addEventListener('fullscreenchange', reset);
    return () => {
      window.removeEventListener('resize', reset);
      document.removeEventListener('fullscreenchange', reset);
    };
  }, [setZoom]);

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    // A secondary mouse button opens a menu; it is never a tap.
    if (e.button !== 0) return;
    if (ownsGesture(e.target)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    downAt.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) moved.current = false;
    else moved.current = true;
    begin();
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    // A pinch or pan in progress ends with the stage's zoomability (round
    // 2, #924): no move zooms a stage that a card or an ended stream owns.
    if (!opts.zoomable) {
      gesture.current = null;
      return;
    }
    const pts = [...pointers.current.values()];
    const { w, h } = size();
    if (g.kind === 'pinch' && pts.length >= 2) {
      const m = mid(pts[0], pts[1]);
      moved.current = true;
      setZoom(zoomFor(g.start, g.d0, dist(pts[0], pts[1]), m.x - g.m0.x, m.y - g.m0.y, w, h));
    } else if (g.kind === 'pan' && pts.length === 1) {
      const dx = pts[0].x - g.m0.x;
      const dy = pts[0].y - g.m0.y;
      if (Math.hypot(dx, dy) > DOUBLE_TAP_SLOP_PX / 3) moved.current = true;
      setZoom(clampPan({ scale: g.start.scale, x: g.start.x + dx, y: g.start.y + dy }, w, h));
    }
  };

  const end = (e: ReactPointerEvent<HTMLElement>, cancelled: boolean) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    const from = downAt.current.get(e.pointerId);
    downAt.current.delete(e.pointerId);
    begin();
    const dragged = !from || Math.hypot(e.clientX - from.x, e.clientY - from.y) > TAP_SLOP_PX;
    if (cancelled || moved.current || dragged || pointers.current.size > 0) {
      if (pointers.current.size === 0) lastTap.current = null;
      return;
    }
    const p = { x: e.clientX, y: e.clientY };
    const prev = lastTap.current;
    const now = performance.now();
    if (prev && now - prev.t <= DOUBLE_TAP_MS && dist(prev.p, p) <= DOUBLE_TAP_SLOP_PX) {
      lastTap.current = null;
      if (zoomRef.current.scale > 1) setZoom(NO_ZOOM);
      else onDoubleTapRef.current();
      return;
    }
    lastTap.current = { t: now, p };
  };

  return {
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (e) => end(e, false),
      onPointerCancel: (e) => end(e, true),
    },
    zoom,
    resetZoom,
  };
}

// The transform for a zoomed picture.
export function zoomTransform(z: Zoom): string | undefined {
  if (z.scale === 1) return undefined;
  return `translate(${z.x}px, ${z.y}px) scale(${z.scale})`;
}
