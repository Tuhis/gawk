import { useCallback, useRef } from 'react';
import { DiagnosticsBuffer } from '../../lib/diagnostics';
import { useFlash } from '../../lib/useFlash';
import type { EncoderConfigured } from '../../media/encoder';
import type { BroadcastStats } from '../../transport/broadcaster';
import { useBroadcastSettingsStore } from '../../state/broadcastSettingsStore';

// Rolling stat samples of one broadcast, backing "Copy diagnostics" and the
// sent bitrate. Shared by the broadcaster page and a screen shared from a
// room.
export function useBroadcastDiagnostics(broadcastId: string | null, encoderInfo: EncoderConfigured | null) {
  const diagRef = useRef(new DiagnosticsBuffer<BroadcastStats>());
  const [statsCopied, flashStatsCopied] = useFlash(1800);
  const copyDiagnostics = useCallback(() => {
    const { resolutionSelection, framerateSelection, hwPreference, bitrateOverride, codecOverride } =
      useBroadcastSettingsStore.getState();
    const json = diagRef.current.build({
      surface: 'broadcaster',
      broadcastId,
      encoder: encoderInfo,
      resolutionSelection,
      framerateSelection,
      hwPreference,
      bitrateOverride,
      codecOverride,
    });
    void navigator.clipboard?.writeText(json).then(flashStatsCopied);
  }, [broadcastId, encoderInfo, flashStatsCopied]);
  // The sent bitrate, from the diagnostics window's byte counter.
  const bitrateBps = () => {
    const bytesRate = diagRef.current.rate((s) => s.bytesSent);
    return bytesRate == null ? null : bytesRate * 8;
  };
  return { diagRef, statsCopied, copyDiagnostics, bitrateBps };
}
