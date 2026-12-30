import type { ComponentProps, ReactNode } from 'react';
import type { RoomAttachment } from '../../transport/wire';
import type { PlaybackConfig } from '../viewer/playbackPresets';
import type { FitResult } from './fitLayout';
import type { RoomMode } from './roomPrefs';
import type { NumberedStream } from './roomVisibility';
import { OwnPreviewTile, RoomTile, type NativeSurface, type TileEdges } from './RoomTile';
import type { PhoneScreens } from './stage/phoneScreens';
import type { CallStage } from './stage/useCallStage';
import type { OwnBroadcast } from './roomViewTypes';

interface Props {
  tilesShown: boolean;
  previewOnly: boolean;
  shown: NumberedStream[];
  attachments: RoomAttachment[];
  effectiveMode: RoomMode;
  focused: RoomAttachment | null;
  // A phone's screens page (one screen at a time), or null.
  phoneScreens: PhoneScreens | null;
  cols: number;
  rows: number;
  fit: FitResult | null;
  fitEdges: (i: number) => TileEdges | undefined;
  own: OwnBroadcast | null;
  ownLabel: string;
  showChrome: boolean;
  capable: boolean;
  call: CallStage;
  faceOn: (broadcastId: string, thumbnail: boolean) => ReactNode;
  focus: (id: string) => void;
  onAspect: (id: string, width: number, height: number) => void;
  mainConfig: PlaybackConfig;
  smallConfig: PlaybackConfig;
  audioOutput: ComponentProps<typeof RoomTile>['audioOutput'];
  roomKey: string | null;
  telemetryAllowed: boolean;
  statsTile: string | null;
  statsHost: HTMLDivElement | null;
  onTileMenu: (tile: string, x: number, y: number) => void;
  onCloseStats: () => void;
  // The stream iPhone native fullscreen would present, or null.
  nativeTarget: string | null;
  onNativeSurface: (broadcastId: string, surface: NativeSurface | null) => void;
  masterVolume: number;
  masterMuted: boolean;
  // iPhone's merged picture of several streams (native/useMergedNative).
  mergeFps: number;
  onMergeFrame: (broadcastId: string, frame: VideoFrame) => void;
  onPreviewVideo: (video: HTMLVideoElement | null) => void;
}

// The stage's tiles: one flat list keyed by broadcast ID, and the
// preview-only own tile.
export function StageTiles({
  tilesShown,
  previewOnly,
  shown,
  attachments,
  effectiveMode,
  focused,
  phoneScreens,
  cols,
  rows,
  fit,
  fitEdges,
  own,
  ownLabel,
  showChrome,
  capable,
  call,
  faceOn,
  focus,
  onAspect,
  mainConfig,
  smallConfig,
  audioOutput,
  roomKey,
  telemetryAllowed,
  statsTile,
  statsHost,
  onTileMenu,
  onCloseStats,
  nativeTarget,
  onNativeSurface,
  masterVolume,
  masterMuted,
  mergeFps,
  onMergeFrame,
  onPreviewVideo,
}: Props) {
  let strip = 0;
  const tiles =
    !tilesShown
      ? null
      : shown.map(({ attachment: a, index }, i) => {
          const isFocused = effectiveMode === 'focus' && focused?.broadcastId === a.broadcastId;
          // CL13: a phone's screens page shows one screen at a time; the
          // others are a tab away and hold no media session meanwhile.
          if (phoneScreens && !isFocused) return null;
          const variant = effectiveMode === 'grid' || effectiveMode === 'fit' ? 'grid' : isFocused ? 'focus' : 'small';
          const stripIndex = variant === 'small' ? strip++ : undefined;
          // Which stage edges this grid tile touches: its label (top) and
          // the streamer's face (bottom) step inside the header / footer bands there,
          // so the video stays edge to edge and nothing sits under the
          // room's own chrome.
          const edges =
            effectiveMode === 'fit'
              ? fitEdges(i)
              : variant === 'grid'
                ? { top: Math.floor(i / cols) === 0, bottom: Math.floor(i / cols) === rows - 1 }
                : undefined;
          const box = effectiveMode === 'fit' ? fit?.rects[i] : phoneScreens ? phoneScreens.screen : undefined;
          if (own && own.preview && a.broadcastId === own.broadcastId) {
            return (
              <OwnPreviewTile
                key={a.broadcastId}
                attachment={a}
                index={index}
                stripIndex={stripIndex}
                variant={variant}
                edges={edges}
                box={box}
                preview={own.preview}
                showChrome={showChrome}
                onFocus={focus}
                onAspect={onAspect}
                face={faceOn(a.broadcastId, variant === 'small')}
                speaking={call.streamSpeaking(a.broadcastId)}
                focusOnClick={capable}
                onPreviewVideo={onPreviewVideo}
              />
            );
          }
          return (
            <RoomTile
              key={a.broadcastId}
              attachment={a}
              index={index}
              stripIndex={stripIndex}
              variant={variant}
              edges={edges}
              config={variant === 'small' ? smallConfig : mainConfig}
              audioOutput={audioOutput}
              suppressed={effectiveMode === 'focus' && !isFocused}
              own={own?.broadcastId === a.broadcastId}
              showChrome={showChrome}
              roomKey={roomKey}
              telemetryAllowed={telemetryAllowed}
              onFocus={focus}
              box={box}
              onAspect={onAspect}
              statsOpen={statsTile === a.broadcastId}
              statsHost={statsHost}
              onTileMenu={onTileMenu}
              onCloseStats={onCloseStats}
              nativeWanted={nativeTarget === a.broadcastId}
              onNativeSurface={onNativeSurface}
              masterVolume={masterVolume}
              masterMuted={masterMuted}
              mergeFps={mergeFps}
              onMergeFrame={onMergeFrame}
              face={faceOn(a.broadcastId, variant === 'small')}
              speaking={call.streamSpeaking(a.broadcastId)}
              focusOnClick={capable}
            />
          );
        });

  // Preview only (broadcaster): the own tile alone, full bleed, in place of
  // the hidden card. The attachment is what the roster says about us, or a
  // stand-in while the relay has not listed us yet.
  const ownAttachment =
    own && (attachments.find((a) => a.broadcastId === own.broadcastId) ?? { broadcastId: own.broadcastId, label: ownLabel, live: true, viewerCount: 0 });
  const previewTile =
    previewOnly && own && own.preview && ownAttachment ? (
      <OwnPreviewTile
        key={own.broadcastId}
        attachment={ownAttachment}
        index={Math.max(1, attachments.findIndex((a) => a.broadcastId === own.broadcastId) + 1)}
        variant="focus"
        preview={own.preview}
        showChrome={showChrome}
        onFocus={focus}
      />
    ) : null;

  return (
    <>
      {tiles}
      {previewTile}
    </>
  );
}
