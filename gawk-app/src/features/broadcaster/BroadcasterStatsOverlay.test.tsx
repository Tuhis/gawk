// @vitest-environment jsdom
//
// The broadcaster overlay renders the encode funnel and this leg's
// connection health, degrading to "—" wherever data is unavailable.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BroadcasterStatsOverlay } from './BroadcasterStatsOverlay';
import type { BroadcastStats } from '../../transport/broadcaster';
import type { EncoderConfigured } from '../../media/encoder';

afterEach(cleanup);

function fullStats(): BroadcastStats {
  return {
    encodedFrames: 900,
    keyframes: 30,
    droppedFrames: 2,
    fpsGateDropped: 450,
    datagramsSent: 2500,
    bytesSent: 9_000_000,
    configsSent: 30,
    keyframeStreamsSent: 30,
    keyframeStreamsFailed: 1,
    keyframeBytesSent: 3_000_000,
    encoderQueueDepth: 1,
    encoderFps: 30.1,
    lastEncodeLatencyMs: 4.2,
    captureFps: 60.3,
    sentFps: 30.0,
    connection: {
      rttMs: 18.4,
      rttVarMs: 2.2,
      packetsSent: 5000,
      packetsReceived: 300,
      packetsLost: 12,
      bytesSent: 9_100_000,
      bytesReceived: 20_000,
      estimatedSendRateBps: 25_000_000,
      atSendCapacity: false,
      datagramsExpiredOutgoing: 8,
      datagramsLostOutgoing: 15,
      datagramsDroppedIncoming: null,
    },
    timeSyncRttMs: 6.2,
    autoRung: null,
    autoAtFloor: false,
    autoStepDowns: 0,
    autoStepUps: 0,
    encoderPressure: false,
    autoCeiling: null,
    autoFps: null,
    pipelineContext: 'worker',
    pipelineFallbackReason: null,
    viewerCount: 4,
    areaUsed: false,
    audioState: 'active',
    audioEncodedPackets: 1500,
    audioPacketsSent: 1498,
    audioBytesSent: 500_000,
    audioConfigsSent: 30,
    audioEncodedPerSec: 50.1,
    audioSentPerSec: 49.9,
    audioSampleRate: 48000,
    audioChannels: 2,
    audioCodec: 'opus',
    audioBitrateBps: 128_000,
    audioEncodeLagMs: 21.5,
    audioAnchorReanchors: 0,
    targetWidth: 1920,
    targetHeight: 1080,
    targetFps: 60,
    targetBitrateBps: 8_000_000,
    codec: 'avc1.640028',
    acceleration: 'prefer-hardware',
    parityLevel: 2,
    parityChunksSent: 60,
    parityBytesSent: 48000,
    staleFramesDropped: 41,
    staleAudioDropped: 7,
    keyframeStreamsSuperseded: 3,
    uplinkModeRequested: 'reliable',
    uplinkMode: 'carrier',
    uplinkCarriersOpened: 12,
    uplinkCarriersExpired: 1,
    uplinkRecordsShed: 37,
    uplinkWarning: true,
  };
}

const encoderInfo: EncoderConfigured = {
  codec: 'avc1.42E01F',
  variantLabel: 'hw-realtime',
  acceleration: 'hardware',
  width: 1920,
  height: 1080,
  framerate: 60,
  bitrate: 8_000_000,
} as EncoderConfigured;

describe('BroadcasterStatsOverlay', () => {
  it('renders the encode funnel and network health', () => {
    render(
      <BroadcasterStatsOverlay
        stats={fullStats()}
        encoderInfo={encoderInfo}
        bitrateBps={12_000_000}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.getByText('Pipeline').nextSibling?.textContent).toBe('Worker');
    expect(screen.getByText('Capture fps').nextSibling?.textContent).toBe('60.3');
    expect(screen.getByText('Encoder fps').nextSibling?.textContent).toBe('30.1');
    expect(screen.getByText('Sent fps').nextSibling?.textContent).toBe('30.0');
    expect(screen.getByText('RTT').nextSibling?.textContent).toBe('18.4 ms');
    expect(screen.getByText('RTT (time-sync)').nextSibling?.textContent).toBe('6.2 ms');
    expect(screen.getByText('Send rate (est.)').nextSibling?.textContent).toBe('25.0 Mbps');
    expect(screen.getByText('At capacity').nextSibling?.textContent).toBe('no');
    expect(screen.getByText('Dgrams lost (out)').nextSibling?.textContent).toBe('15');
    expect(screen.getByText('Video bitrate (sent)').nextSibling?.textContent).toBe('12.0 Mbps');
    expect(screen.getByText('Encode mode').nextSibling?.textContent).toBe('hardware');
    // The relay's live audience push.
    expect(screen.getByText('Watching').nextSibling?.textContent).toBe('4');
  });

  // docs/88 §7: the delivery asked for and the one in use, carriers opened
  // and aborted, records shed — exempt from principle 3, as natively.
  it('shows the Delivery rows (R84)', () => {
    const { rerender } = render(
      <BroadcasterStatsOverlay
        stats={fullStats()}
        encoderInfo={encoderInfo}
        bitrateBps={null}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.getByText('Delivery (requested)').nextSibling?.textContent).toBe('Reliable');
    expect(screen.getByText('Delivery (in use)').nextSibling?.textContent).toBe('Reliable (carrier)');
    expect(screen.getByText('Carriers opened').nextSibling?.textContent).toBe('12');
    expect(screen.getByText('Carriers aborted').nextSibling?.textContent).toBe('1');
    expect(screen.getByText('Records shed').nextSibling?.textContent).toBe('37');
    // Reliable asked, a relay without carriers: datagrams in use.
    rerender(
      <BroadcasterStatsOverlay
        stats={{ ...fullStats(), uplinkMode: 'datagram' }}
        encoderInfo={encoderInfo}
        bitrateBps={null}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.getByText('Delivery (in use)').nextSibling?.textContent).toBe('Lowest latency (datagrams)');
  });

  // docs/16 Decision 1: a main-thread pipeline
  // says which worker gate rejected, so the overlay is the diagnosis.
  it('shows why the pipeline fell back to the main thread', () => {
    render(
      <BroadcasterStatsOverlay
        stats={{
          ...fullStats(),
          pipelineContext: 'main-thread',
          pipelineFallbackReason: 'MediaStreamTrackProcessor unavailable in worker scope',
        }}
        encoderInfo={encoderInfo}
        bitrateBps={null}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.getByText('Pipeline').nextSibling?.textContent).toBe(
      'Main thread — MediaStreamTrackProcessor unavailable in worker scope',
    );
  });

  it('reads a plain "Main thread" when no fallback reason was recorded', () => {
    render(
      <BroadcasterStatsOverlay
        stats={{ ...fullStats(), pipelineContext: 'main-thread', pipelineFallbackReason: null }}
        encoderInfo={encoderInfo}
        bitrateBps={null}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.getByText('Pipeline').nextSibling?.textContent).toBe('Main thread');
  });

  // docs/75 RU9: a too-slow uplink (stale drops, superseded keyframes) is
  // counted apart from a dead session (droppedFrames).
  it('shows the stale-drop and superseded-keyframe counters apart from droppedFrames', () => {
    render(
      <BroadcasterStatsOverlay
        stats={fullStats()}
        encoderInfo={encoderInfo}
        bitrateBps={null}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.getByText('Dropped (encoder)').nextSibling?.textContent).toBe('2');
    expect(screen.getByText('Stale frames dropped').nextSibling?.textContent).toBe('41');
    expect(screen.getByText('Stale audio dropped').nextSibling?.textContent).toBe('7');
    expect(screen.getByText('Keyframes superseded').nextSibling?.textContent).toBe('3');
  });

  it('renders the R13 auto ceiling + auto fps rows when in auto mode', () => {
    render(
      <BroadcasterStatsOverlay
        stats={{ ...fullStats(), autoCeiling: 1080, autoFps: 60 }}
        encoderInfo={encoderInfo}
        bitrateBps={null}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.getByText('Auto ceiling').nextSibling?.textContent).toBe('1080p');
    expect(screen.getByText('Auto fps').nextSibling?.textContent).toBe('60');
  });

  it('renders — for the auto rows on explicit selections', () => {
    render(
      <BroadcasterStatsOverlay
        stats={fullStats()}
        encoderInfo={encoderInfo}
        bitrateBps={null}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.getByText('Auto ceiling').nextSibling?.textContent).toBe('—');
    expect(screen.getByText('Auto fps').nextSibling?.textContent).toBe('—');
  });

  it('renders — before stats exist and without connection support', () => {
    render(
      <BroadcasterStatsOverlay
        stats={null}
        encoderInfo={null}
        bitrateBps={null}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.getByText('Codec').nextSibling?.textContent).toBe('—');
    expect(screen.getByText('Pipeline').nextSibling?.textContent).toBe('—');
    expect(screen.getByText('Capture fps').nextSibling?.textContent).toBe('—');
    expect(screen.getByText('RTT').nextSibling?.textContent).toBe('—');
    expect(screen.getByText('At capacity').nextSibling?.textContent).toBe('—');
  });

  // The Feature Gates section is reported-gates-only and the broadcaster
  // reports none — its overlay must stay unchanged.
  it('has no Feature Gates section', () => {
    render(
      <BroadcasterStatsOverlay
        stats={fullStats()}
        encoderInfo={encoderInfo}
        bitrateBps={null}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.queryByText('Feature Gates')).toBeNull();
  });

  it('fires onCopy and closes via the close button', () => {
    const onCopy = vi.fn();
    const onClose = vi.fn();
    render(
      <BroadcasterStatsOverlay
        stats={fullStats()}
        encoderInfo={encoderInfo}
        bitrateBps={null}
        onClose={onClose}
        onCopy={onCopy}
        copied={false}
      />,
    );
    fireEvent.click(screen.getByText('Copy diagnostics'));
    expect(onCopy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByLabelText('Close stats'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// The broadcaster Audio section appears only when audio was requested.
describe('BroadcasterStatsOverlay audio section (R15)', () => {
  it('renders no Audio section when the toggle is off', () => {
    render(
      <BroadcasterStatsOverlay
        stats={{ ...fullStats(), audioState: 'off' }}
        encoderInfo={encoderInfo}
        bitrateBps={null}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.queryByText('Audio')).toBeNull();
  });

  it('shows the graceful no-audio-shared state', () => {
    render(
      <BroadcasterStatsOverlay
        stats={{ ...fullStats(), audioState: 'no-track', audioCodec: null }}
        encoderInfo={encoderInfo}
        bitrateBps={null}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.getByText('Audio')).toBeTruthy();
    expect(screen.getByText('No audio shared')).toBeTruthy();
  });

  it('shows format and rates while active', () => {
    render(
      <BroadcasterStatsOverlay
        stats={fullStats()}
        encoderInfo={encoderInfo}
        bitrateBps={null}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.getByText('Audio')).toBeTruthy();
    expect(screen.getByText(/opus · 48000 Hz · 2ch/)).toBeTruthy();
    // The encoder delay is measured and shown beside the anchor re-pins that
    // would step the timeline.
    expect(screen.getByText('Encode lag').nextSibling?.textContent).toBe('21.5 ms');
  });

  it('annotates encode lag with anchor re-pins, which step the audio timeline', () => {
    render(
      <BroadcasterStatsOverlay
        stats={{ ...fullStats(), audioEncodeLagMs: 44, audioAnchorReanchors: 2 }}
        encoderInfo={encoderInfo}
        bitrateBps={null}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.getByText('Encode lag').nextSibling?.textContent).toBe('44.0 ms · 2 re-anchors');
  });

  // A browser that can't do audio reads the honest "Not supported here" even
  // though the raw audioState is 'no-track' (Firefox's actual landing spot),
  // where the default would misleadingly say "No audio shared" — as if a
  // picker checkbox would fix it.
  it('reads "Not supported here" when audio is unsupported, whatever the raw state', () => {
    render(
      <BroadcasterStatsOverlay
        stats={{ ...fullStats(), audioState: 'no-track', audioCodec: null }}
        encoderInfo={encoderInfo}
        bitrateBps={null}
        audioSupported={false}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.getByText('State').nextSibling?.textContent).toBe('Not supported here');
    expect(screen.queryByText('No audio shared')).toBeNull();
  });

  it('keeps "No audio shared" when audio is supported but unshared', () => {
    render(
      <BroadcasterStatsOverlay
        stats={{ ...fullStats(), audioState: 'no-track', audioCodec: null }}
        encoderInfo={encoderInfo}
        bitrateBps={null}
        audioSupported={true}
        onClose={() => {}}
        onCopy={() => {}}
        copied={false}
      />,
    );
    expect(screen.getByText('State').nextSibling?.textContent).toBe('No audio shared');
  });
});
