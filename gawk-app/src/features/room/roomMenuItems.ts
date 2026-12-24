import type { MenuItem } from '../../ui/ContextMenu';
import { PRESETS, presetLabel, type PresetId } from '../viewer/playbackPresets';
import { LEAVE_LABEL, MIC_SETTINGS_MENU_LABEL } from './roomCopy';
import type { BarPopover } from './stage/CallBar';
import { BLOCK_STREAM_LABEL, REPORT_STREAM_LABEL } from '../report/reportCopy';

export function presetMenuItems(preset: PresetId, setPreset: (id: PresetId) => void): MenuItem[] {
  return PRESETS.map((p) => ({
    label: p.label,
    note: p.sub,
    checked: preset === p.id,
    onSelect: () => setPreset(p.id),
  }));
}

// The room's ⋮ (and right-click) menu.
export function roomMenuItems({
  menuTile,
  statsTarget,
  statsTile,
  toggleStats,
  setStatsTile,
  compact,
  preset,
  openPresetFromMenu,
  copyLink,
  dynamic,
  copyCode,
  editName,
  isFullscreen,
  toggleFullscreen,
  creator,
  confirmEnd,
  capable,
  narrow,
  micSettingsOffered,
  setBarPopover,
  menuSheet,
  leaveRoom,
  tileSafety = null,
}: {
  // The remote tile the menu was opened on, if any: it adds its Stats.
  menuTile: string | undefined;
  statsTarget: string | null;
  statsTile: string | null;
  toggleStats: () => void;
  setStatsTile: (update: (t: string | null) => string | null) => void;
  compact: boolean;
  preset: PresetId;
  openPresetFromMenu: () => void;
  copyLink: () => void;
  dynamic: boolean;
  copyCode: () => void;
  editName: () => void;
  isFullscreen: boolean;
  toggleFullscreen: () => void;
  creator: boolean;
  confirmEnd: () => void;
  capable: boolean;
  narrow: boolean;
  micSettingsOffered: boolean;
  setBarPopover: (popover: BarPopover) => void;
  menuSheet: boolean;
  leaveRoom: () => void;
  // R100 (docs/103 §5.4, §5.6): the tile the menu was opened on is someone
  // else's stream: Report stream (only where the relay takes reports, D19)
  // and Block stream.
  tileSafety?: { onReport: (() => void) | null; onBlock: () => void } | null;
}): MenuItem[] {
  return [
    ...(!menuTile && statsTarget !== null
      ? [{ label: statsTile !== null ? 'Hide stats' : 'Stats', onSelect: toggleStats }]
      : []),
    ...(menuTile
      ? [
          {
            label: statsTile === menuTile ? 'Hide stats' : 'Stats',
            onSelect: () => setStatsTile((t) => (t === menuTile ? null : menuTile)),
          },
        ]
      : []),
    ...(menuTile && tileSafety
      ? [
          ...(tileSafety.onReport ? [{ label: REPORT_STREAM_LABEL, onSelect: tileSafety.onReport }] : []),
          { label: BLOCK_STREAM_LABEL, onSelect: tileSafety.onBlock },
        ]
      : []),
    // F16 (UX audit): a phone's footer has no width for the quality pill,
    // so ⋮ opens the same preset menu there, as on the viewer.
    ...(compact ? [{ label: 'Quality…', note: presetLabel(preset), onSelect: openPresetFromMenu }] : []),
    { label: 'Copy link', onSelect: copyLink },
    ...(dynamic ? [{ label: 'Copy room code', onSelect: copyCode }] : []),
    { label: 'Change name…', onSelect: editName },
    { label: isFullscreen ? 'Exit fullscreen' : 'Fullscreen', onSelect: () => toggleFullscreen() },
    // Never ends at once: opens the panel on its confirm (RoomPanel).
    ...(creator && dynamic
      ? [
          {
            label: 'End room…',
            onSelect: confirmEnd,
          },
        ]
      : []),
    {
      label: 'Terms of use',
      onSelect: () => window.open(`${window.location.origin}${window.location.pathname}#/terms`, '_blank', 'noopener'),
    },
    // A phone's call bar has no room for the microphone's caret (docs/95
    // D15: the panel no longer holds those settings either).
    ...(capable && narrow && micSettingsOffered
      ? [{ label: MIC_SETTINGS_MENU_LABEL, onSelect: () => setBarPopover('mic') }]
      : []),
    // The footer's own exit sits right under a touch phone's sheet (F7).
    ...(menuSheet ? [] : [{ label: LEAVE_LABEL, onSelect: leaveRoom }]),
  ];
}
