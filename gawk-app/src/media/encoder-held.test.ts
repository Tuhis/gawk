// Encoder.held (docs/93 D31): the frames the codec itself is holding, taken
// off the encode queue and not given back. Firefox's software H.264 holds
// 15–20 while its queue stays short; a slow encoder's frames wait in the
// queue instead and are not counted.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { Encoder } from './encoder';
import { DEFAULT_CAPTURE_CONFIG } from './types';

let output: ((chunk: { timestamp: number }, meta?: unknown) => void) | null = null;
let queue = 0;

function stub(): void {
  vi.stubGlobal(
    'VideoEncoder',
    class {
      static isConfigSupported = async (config: VideoEncoderConfig) => ({ supported: true, config });
      state = 'unconfigured';
      constructor(init: VideoEncoderInit) {
        output = init.output as unknown as typeof output;
      }
      get encodeQueueSize() {
        return queue;
      }
      configure(): void {
        this.state = 'configured';
      }
      encode(): void {}
      close(): void {
        this.state = 'closed';
      }
    },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  output = null;
  queue = 0;
});

const frame = (timestamp: number) => ({ timestamp }) as unknown as VideoFrame;

describe('Encoder.held', () => {
  it('counts frames given to the codec and not given back, less those still queued', async () => {
    stub();
    const enc = new Encoder({ ...DEFAULT_CAPTURE_CONFIG, codecPreferences: ['avc1.4D4034'] }, { onEncoded: () => {}, onError: () => {} });
    await enc.configure();
    for (let i = 0; i < 9; i++) enc.encode(frame(i * 33_333));
    expect(enc.held).toBe(9);
    // Two of them are still waiting in the queue, not in the codec.
    queue = 2;
    expect(enc.held).toBe(7);
    queue = 0;
    output!({ timestamp: 0 });
    output!({ timestamp: 33_333 });
    expect(enc.held).toBe(7);
  });
});
