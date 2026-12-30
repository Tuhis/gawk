import { useState, type ReactNode } from 'react';
import { IconButton } from '../../../ui/IconButton';
import { GearIcon, StatsIcon, StopIcon } from '../../../ui/Icons';
import { useEscape } from '../../../lib/useEscape';
import { STATS_HOTKEY } from '../../../lib/hotkeys';
import { useHotkey } from '../../../lib/useHotkey';
import { BroadcasterStatsOverlay } from '../../broadcaster/BroadcasterStatsOverlay';
import { LiveHints } from '../../broadcaster/PrestartCard';
import { useCaptureGuidance } from '../../broadcaster/useCaptureGuidance';
import { ShareSettings } from './ShareSettings';
import type { RoomScreenShare } from './useRoomScreenShare';

// While a stream started here runs in a room that isn't a call: the footer
// buttons the broadcaster page's own room view has (stats, settings, Stop)
// and what they open. A call has Stop sharing in its call bar instead.
export function useShareControls({
  share,
  capable,
  stopSharing,
}: {
  share: RoomScreenShare;
  capable: boolean;
  stopSharing: () => void;
}): { footerActions: ReactNode; footerExit: ReactNode; overlays: ReactNode } | null {
  const shown = !capable && (share.phase === 'sharing' || share.phase === 'stopping');
  const [settingsWanted, setSettingsOpen] = useState(false);
  const [statsWanted, setShowStats] = useState(false);
  // What was open goes with the stream, and doesn't come back with the next.
  if (!shown && (settingsWanted || statsWanted)) {
    setSettingsOpen(false);
    setShowStats(false);
  }
  useEscape(shown && statsWanted, () => setShowStats(false));
  useHotkey(STATS_HOTKEY, () => {
    if (shown) setShowStats((s) => !s);
  });
  if (!shown) return null;

  return {
    footerActions: (
      <>
        <IconButton label={statsWanted ? 'Hide stats' : 'Show stats'} onClick={() => setShowStats((s) => !s)}>
          <StatsIcon />
        </IconButton>
        <IconButton label="Settings" onClick={() => setSettingsOpen((o) => !o)}>
          <GearIcon />
        </IconButton>
      </>
    ),
    footerExit: (
      <IconButton label="Stop streaming" tone="danger" onClick={stopSharing} disabled={share.phase === 'stopping'}>
        <StopIcon />
      </IconButton>
    ),
    overlays: (
      <ShareOverlays
        share={share}
        stats={statsWanted}
        settings={settingsWanted}
        onCloseStats={() => setShowStats(false)}
        onCloseSettings={() => setSettingsOpen(false)}
      />
    ),
  };
}

// Mounted only while the stream runs: reading what this browser can capture
// touches mediaDevices, which a room nobody streams from never does.
function ShareOverlays({
  share,
  stats,
  settings,
  onCloseStats,
  onCloseSettings,
}: {
  share: RoomScreenShare;
  stats: boolean;
  settings: boolean;
  onCloseStats: () => void;
  onCloseSettings: () => void;
}) {
  const capture = useCaptureGuidance();
  return (
    <>
      <LiveHints sourceStream={share.shared?.preview ?? null} stats={share.stats} capture={capture} />
      {stats && (
        <BroadcasterStatsOverlay
          stats={share.stats}
          audioSupported={capture.audioSupported}
          encoderInfo={share.encoderInfo}
          bitrateBps={share.bitrateBps()}
          onClose={onCloseStats}
          onCopy={share.copyDiagnostics}
          copied={share.statsCopied}
        />
      )}
      {settings && <ShareSettings share={share} capture={capture} onClose={onCloseSettings} />}
    </>
  );
}
