// R100 (docs/103 D3): with -reports or -terms-url, the relay sends its
// RelayIdentity on its own server uni stream at the start of every /subscribe
// and room control session. Before R100 a viewer cancelled it as an unknown
// stream kind and counted it malformed; these pin that it reaches its own
// callback, never the media path, and that a session without the callback
// reads it quietly.

import { describe, expect, it } from 'vitest';

import { newCarrierCounters, readServerStreams } from './connection';
import { readLocalRelayStreams } from './local-relay';
import {
  RELAY_NOTICE_REPORTS,
  encodeLocalRelayInfo,
  encodeRelayIdentity,
  relayTakesReports,
  type RelayIdentityMessage,
} from './wire';

const IDENTITY: RelayIdentityMessage = {
  serverVersion: '1.80.0',
  name: 'Tuhis Media',
  notices: RELAY_NOTICE_REPORTS,
  termsUrl: 'https://gawk.ioio.fi/#/terms',
};

function wtWithStreams(streams: Uint8Array[][]): WebTransport {
  const incoming = new ReadableStream<ReadableStream<Uint8Array>>({
    start(controller) {
      for (const chunks of streams) {
        controller.enqueue(
          new ReadableStream<Uint8Array>({
            start(inner) {
              for (const c of chunks) inner.enqueue(c);
              inner.close();
            },
          }),
        );
      }
      controller.close();
    },
  });
  return { incomingUnidirectionalStreams: incoming } as unknown as WebTransport;
}

const noMedia = {
  onKeyframe: () => {
    throw new Error('not a keyframe');
  },
  onCarrierRecord: () => {
    throw new Error('not a carrier record');
  },
};

describe('readServerStreams — RelayIdentity on /subscribe (R100)', () => {
  it('hands it to onRelayIdentity, split across reads, and counts nothing malformed', async () => {
    const id = encodeRelayIdentity(IDENTITY);
    const wt = wtWithStreams([[id.subarray(0, 1), id.subarray(1, 9), id.subarray(9)]]);
    const seen: RelayIdentityMessage[] = [];
    const counters = newCarrierCounters();
    await readServerStreams(wt, { ...noMedia, onRelayIdentity: (i) => seen.push(i) }, counters);
    expect(seen).toEqual([IDENTITY]);
    expect(relayTakesReports(seen[0])).toBe(true);
    expect(counters.malformed).toBe(0);
  });

  it('reads it quietly when the consumer does not want it', async () => {
    const wt = wtWithStreams([[encodeRelayIdentity(IDENTITY)]]);
    const counters = newCarrierCounters();
    await readServerStreams(wt, noMedia, counters);
    expect(counters.malformed).toBe(0);
  });

  it('an identity without the bit says no reports', async () => {
    const wt = wtWithStreams([[encodeRelayIdentity({ serverVersion: '1.0.0', name: '' })]]);
    const seen: RelayIdentityMessage[] = [];
    await readServerStreams(wt, { ...noMedia, onRelayIdentity: (i) => seen.push(i) }, newCarrierCounters());
    expect(seen).toHaveLength(1);
    expect(relayTakesReports(seen[0])).toBe(false);
  });
});

describe('readLocalRelayStreams — RelayIdentity on the room control session (R100)', () => {
  it('dispatches the identity and the local relay messages each to its own callback', async () => {
    const wt = wtWithStreams([
      [encodeRelayIdentity(IDENTITY)],
      [
        encodeLocalRelayInfo({
          linked: true,
          onWall: false,
          name: 'PoP',
          homeOrigin: 'https://gawk.ioio.fi',
          wallCode: '',
        }),
      ],
    ]);
    const ids: RelayIdentityMessage[] = [];
    const kinds: string[] = [];
    await readLocalRelayStreams(wt, (ev) => kinds.push(ev.kind), undefined, (i) => ids.push(i));
    expect(ids).toEqual([IDENTITY]);
    expect(kinds).toEqual(['info']);
  });

  it('reads the identity with no local relay consumer', async () => {
    const ids: RelayIdentityMessage[] = [];
    await readLocalRelayStreams(wtWithStreams([[encodeRelayIdentity(IDENTITY)]]), null, undefined, (i) => ids.push(i));
    expect(ids).toHaveLength(1);
  });
});
