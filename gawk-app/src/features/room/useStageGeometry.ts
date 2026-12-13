import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { RoomAttachment } from '../../transport/wire';
import { useElementSize } from '../../lib/useElementSize';
import type { RoomMode } from './roomPrefs';
import type { NumberedStream } from './roomVisibility';
import { DEFAULT_ASPECT, fitLayout, type FitResult } from './fitLayout';
import { gridShape } from './gridShape';
import { voiceFooterFit, type VoiceFooterFit } from './footerFit';
import type { TileEdges } from './RoomTile';
import { labelBox, pictureRect, screenFacesPlan, sharerFaceBox } from './stage/screenFaces';
import {
  COLUMN_BOTTOM_PX,
  COLUMN_GAP_PX,
  COLUMN_TOP_PX,
  GUTTER_PX,
  LIFTED_CHROME_BOTTOM,
  SELF_CHIP_CLEAR_PX,
  SELF_SIDE_PX,
  THUMB_HEIGHT_PX,
  THUMB_WIDTH_PX,
  callBarLifted,
  selfFaceSize,
  tileFacePx,
  type StagePerson,
} from './stage/stagePeople';
import type { CallStage } from './stage/useCallStage';
import { rootFontPx } from './rootFontPx';

// Where everything on the stage goes: the grid's shape, Fit's rectangles
// (docs/87), the call bar's band, your own circle, and the faces beside the
// screens (docs/95).
export function useStageGeometry({
  stageRef,
  effectiveMode,
  tilesShown,
  capable,
  narrow,
  phone,
  shown,
  shapes,
  aboveBox,
  call,
  facesBeside,
  bubblePx,
  selfPerson,
  selfStreamId,
  focused,
}: {
  stageRef: RefObject<HTMLDivElement | null>;
  effectiveMode: RoomMode;
  tilesShown: boolean;
  capable: boolean;
  narrow: boolean;
  phone: boolean;
  shown: NumberedStream[];
  shapes: Record<string, number>;
  // The stack above the call bar, as the bar measured it (null: none).
  aboveBox: { width: number; height: number } | null;
  call: CallStage;
  facesBeside: boolean;
  bubblePx: number;
  selfPerson: StagePerson | null;
  selfStreamId: string | null;
  focused: RoomAttachment | null;
}) {
  // The stage: one flat list keyed by broadcast ID so a mode switch moves
  // tiles instead of remounting their media sessions. Only the shown streams
  // have tiles, so a hidden one has no media session (docs/90 D3).
  const fitOn = effectiveMode === 'fit' && tilesShown;
  const gridOn = effectiveMode === 'grid' && tilesShown;
  // The call bar needs the stage's width too (callBarLifted), and Grid its
  // shape: a portrait stage stacks the streams (gridShape).
  const stageSize = useElementSize(stageRef, fitOn || gridOn || capable);
  const { cols, rows } = gridShape(shown.length, stageSize.width, stageSize.height);
  // R91 (docs/95 D8): with two or more screens on the stage the footer holds
  // the two-way screens switch. The bar is centred on the footer, which is
  // as wide as the stage.
  const screensSwitch = capable && !phone && shown.length >= 2;
  const barLifted = capable && !narrow && callBarLifted(stageSize.width, screensSwitch);
  // The band the faces stay clear of at the bottom: the footer, or the
  // lifted bar's top.
  const bottomBandPx = barLifted ? LIFTED_CHROME_BOTTOM.rem * rootFontPx() + LIFTED_CHROME_BOTTOM.px : COLUMN_BOTTOM_PX;
  // The stack above the bar (a toast, the listening line) is centred on the
  // stage. Where it reaches your circle's corner, a phone or a narrow stage,
  // the circle steps above it instead of standing under it.
  const stackReachesSelf =
    aboveBox !== null &&
    aboveBox.height > 0 &&
    (phone || (stageSize.width > 0 && (stageSize.width + aboveBox.width) / 2 + 8 > stageSize.width - SELF_SIDE_PX - selfFaceSize(false)));
  const selfLiftPx = stackReachesSelf && aboveBox ? Math.ceil(aboveBox.height) + 8 : 0;
  const selfBottomPx = bottomBandPx + SELF_CHIP_CLEAR_PX;

  const aspects = shown.map(({ attachment: a }) => shapes[a.broadcastId] ?? DEFAULT_ASPECT);
  const aspectsKey = aspects.join(',');
  // D5 needs the previous result: kept in state and recomputed during render
  // when its inputs change (React's "information from previous renders").
  const fitKey = fitOn ? `${aspectsKey}|${stageSize.width}|${stageSize.height}` : '';
  const [fitState, setFitState] = useState<{ key: string; result: FitResult | null }>({ key: '', result: null });
  let fit = fitState.result;
  if (fitState.key !== fitKey) {
    fit = fitOn ? fitLayout(aspects, stageSize.width, stageSize.height, { previous: fitState.result }) : null;
    setFitState({ key: fitKey, result: fit });
  }
  // CL13 (docs/95 OD17): where the circles of the people who are not sharing
  // stand beside the screens Fit placed: in a band the screens leave free,
  // else over the video on the Focus column's edge, off the screens' labels
  // and their sharers' own faces. It follows neither the toast's lift, the
  // speaker nor the chrome: nothing moves.
  const chromeBottomPx = barLifted ? LIFTED_CHROME_BOTTOM.rem * rootFontPx() + LIFTED_CHROME_BOTTOM.px : 4 * rootFontPx();
  const facesPlan =
    facesBeside && fit
      ? screenFacesPlan({
          width: stageSize.width,
          height: stageSize.height,
          screens: fit.rects,
          bubble: bubblePx,
          gap: COLUMN_GAP_PX,
          topBand: COLUMN_TOP_PX,
          bottomBand: bottomBandPx,
          side: call.side,
          // The corner is free while your preview is on your own screen.
          self: selfPerson && selfStreamId === null
            ? {
                x: stageSize.width - SELF_SIDE_PX - selfFaceSize(false),
                y: stageSize.height - selfBottomPx - selfFaceSize(false),
                w: selfFaceSize(false),
                h: selfFaceSize(false) + SELF_CHIP_CLEAR_PX,
              }
            : null,
          sharers: fit.rects.flatMap((r, i) =>
            call.placement.onStream.has(shown[i]?.attachment.broadcastId ?? '') || shown[i]?.attachment.broadcastId === selfStreamId
              ? [sharerFaceBox(r, tileFacePx(r.w, r.h), { topBand: COLUMN_TOP_PX })]
              : [],
          ),
          labels: fit.rects.map((r) => labelBox(r, COLUMN_TOP_PX)),
          people: call.placement.column.length,
        })
      : null;
  // OD19: the big screen's own sharer's face (yours included), in the top
  // right of its picture: no dragged circle is placed on it.
  const bigPicture =
    capable && !narrow && call.layout === 'focus' && focused && stageSize.width > 0
      ? pictureRect({ x: 0, y: 0, w: stageSize.width, h: stageSize.height }, shapes[focused.broadcastId] ?? DEFAULT_ASPECT)
      : null;
  const bigFace =
    bigPicture && focused && (call.placement.onStream.has(focused.broadcastId) || selfStreamId === focused.broadcastId)
      ? sharerFaceBox(bigPicture, tileFacePx(bigPicture.w, bigPicture.h), {
          topBand: COLUMN_TOP_PX,
          right: shown.length > 1 && call.side === 'left' ? stageSize.width - rootFontPx() - THUMB_WIDTH_PX - 12 : undefined,
          drop: call.side === 'right',
        })
      : null;
  const fitEdges = (i: number): TileEdges | undefined => {
    const r = fit?.rects[i];
    if (!r) return undefined;
    // docs/87 D10: the chrome bands (--chrome-top 4.5rem, --chrome-bottom
    // 4rem) and the label's own inset (0.6rem), in px at the root font size.
    const rem = rootFontPx();
    const topBand = 4.5 * rem;
    // …and with the call bar lifted onto the band above the footer, the
    // bottom band reaches the bar's top.
    const bottomBand = chromeBottomPx;
    const inset = 0.6 * rem;
    const below = stageSize.height - (r.y + r.h);
    return {
      top: r.y < topBand,
      bottom: below < bottomBand,
      topOffset: Math.max(inset, topBand - r.y),
      bottomOffset: Math.max(inset, bottomBand - below),
    };
  };

  // The sizes §5.5 names, for the stylesheet: the Focus thumbnails and the
  // band a column that floats over no stream stands in. A phone keeps its
  // own, smaller strip.
  const callStyle =
    capable && !narrow
      ? ({
          '--strip-w': `${THUMB_WIDTH_PX}px`,
          '--strip-h': `${THUMB_HEIGHT_PX}px`,
          '--gutter-w': `${GUTTER_PX}px`,
          // A lifted call bar covers the band above the footer: the tile
          // chrome on the stage's bottom edge (a streamer's face, their own
          // bar) clears the bar too. It was drawn under it.
          ...(barLifted ? { '--chrome-bottom': `calc(${LIFTED_CHROME_BOTTOM.rem}rem + ${LIFTED_CHROME_BOTTOM.px}px)` } : {}),
        } as CSSProperties)
      : undefined;

  return {
    stageSize,
    cols,
    rows,
    screensSwitch,
    barLifted,
    bottomBandPx,
    selfLiftPx,
    selfBottomPx,
    fit,
    facesPlan,
    bigFace,
    fitEdges,
    callStyle,
  };
}

// Where the footer row's voice slot sits: centred, between the groups, or
// on its own row above (voiceFooterFit, measured here).
export function useVoiceFooterFit(voiceSlotShown: boolean) {
  const footerRef = useRef<HTMLDivElement | null>(null);
  const footerLeftRef = useRef<HTMLDivElement | null>(null);
  const footerRightRef = useRef<HTMLDivElement | null>(null);
  const footerVoiceRef = useRef<HTMLDivElement | null>(null);
  const [voiceFit, setVoiceFit] = useState<VoiceFooterFit>('centre');
  useLayoutEffect(() => {
    const footer = footerRef.current;
    const left = footerLeftRef.current;
    const right = footerRightRef.current;
    const slot = footerVoiceRef.current;
    if (!voiceSlotShown || !footer || !left || !right || !slot) return;
    const check = () => {
      const cs = getComputedStyle(footer);
      const gap = parseFloat(cs.columnGap) || 0;
      const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const voiceW = slot.scrollWidth;
      setVoiceFit(
        voiceFooterFit({
          left: left.scrollWidth,
          right: right.scrollWidth,
          voice: voiceW,
          room: footer.clientWidth - pad - 2 * gap - voiceW,
        }),
      );
    };
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(check);
    for (const el of [footer, left, right, slot]) ro.observe(el);
    // The slot's own box is out of flow while stacked: watch its children too.
    const mo = new MutationObserver(check);
    mo.observe(slot, { childList: true, subtree: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [voiceSlotShown]);
  return { footerRef, footerLeftRef, footerRightRef, footerVoiceRef, voiceFit };
}
