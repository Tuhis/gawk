// R100 (docs/103 D4): a standalone viewer's report rides a bidirectional
// stream it opens on its own /subscribe session: one Report, the write side
// closed, then the relay's ReportAck read to the end.

import { describe, expect, it } from 'vitest';
import { sendReportOnSession } from './report';
import { REPORT_CATEGORY_HARASSMENT, encodeReport, encodeReportAck, parseReport, parseReportAck } from './wire';

function fakeSession(answer: (written: Uint8Array) => Uint8Array | null) {
  const writes: Uint8Array[] = [];
  let closed = false;
  const wt = {
    async createBidirectionalStream() {
      let reply!: ReadableStreamDefaultController<Uint8Array>;
      const readable = new ReadableStream<Uint8Array>({
        start(c) {
          reply = c;
        },
      });
      const writable = new WritableStream<Uint8Array>({
        write(chunk) {
          writes.push(chunk);
        },
        close() {
          closed = true;
          const out = answer(writes[0]);
          if (out) reply.enqueue(out);
          reply.close();
        },
      });
      return { readable, writable };
    },
  } as unknown as WebTransport;
  return { wt, writes, closed: () => closed };
}

describe('sendReportOnSession', () => {
  it('writes one Report, closes its side, and returns the ack', async () => {
    const s = fakeSession(() => encodeReportAck());
    const reply = await sendReportOnSession(s.wt, encodeReport({ category: REPORT_CATEGORY_HARASSMENT, note: 'n' }));
    expect(s.writes).toHaveLength(1);
    expect(parseReport(s.writes[0])).toEqual({ category: REPORT_CATEGORY_HARASSMENT, note: 'n' });
    expect(s.closed()).toBe(true);
    expect(reply).not.toBeNull();
    expect(() => parseReportAck(reply!)).not.toThrow();
  });

  it('returns null when the stream cannot be opened', async () => {
    const wt = {
      createBidirectionalStream: () => Promise.reject(new Error('session gone')),
    } as unknown as WebTransport;
    expect(await sendReportOnSession(wt, encodeReport({ category: 1, note: '' }))).toBeNull();
  });

  it('returns null for an answer far past an ack', async () => {
    const s = fakeSession(() => new Uint8Array(512));
    expect(await sendReportOnSession(s.wt, encodeReport({ category: 1, note: '' }))).toBeNull();
  });
});
