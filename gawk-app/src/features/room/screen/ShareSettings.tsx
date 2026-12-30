import { useEscape } from '../../../lib/useEscape';
import { useTouch } from '../../../lib/touch';
import { useTransportStore } from '../../../state/transportStore';
import { SettingsSheet } from '../../broadcaster/BroadcasterSheets';
import type { CaptureGuidance } from '../../broadcaster/useCaptureGuidance';
import { useCodecMatrices, useSupportMatrix } from '../../stream/useSupportMatrix';
import type { RoomScreenShare } from './useRoomScreenShare';

// The broadcaster page's Settings over the room, before a stream or during
// one. Mounted only while open: the codec probes are the expensive part.
export function ShareSettings({
  share,
  capture,
  onClose,
}: {
  share: RoomScreenShare;
  capture: CaptureGuidance;
  onClose: () => void;
}) {
  const supportMatrix = useSupportMatrix();
  const codecMatrices = useCodecMatrices(true);
  const touch = useTouch();
  const serverUrl = useTransportStore((s) => s.serverUrl);
  useEscape(true, onClose);
  return (
    <SettingsSheet
      onClose={onClose}
      room={null}
      supportMatrix={supportMatrix}
      codecMatrices={codecMatrices}
      pipelineRef={share.pipelineRef}
      touch={touch}
      guidance={capture.guidance}
      resolvedServerUrl={serverUrl}
      running={share.phase !== 'idle'}
    />
  );
}
