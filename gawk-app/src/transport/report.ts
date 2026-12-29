// R100 (docs/103 D4): a standalone viewer's report about the stream it
// watches. It rides the viewer's own /subscribe session, on a bidirectional
// stream the viewer opens: one Report out, the write side closed, then one
// ReportAck read to the end. The ack says only "received" (D5).

import { readWholeStream } from './local-relay';
import { REPORT_ACK_SIZE } from './wire';

// Far past an ack's size: a relay that sends more is not answering a report.
const REPORT_REPLY_MAX_BYTES = 64;

// Sends one encoded Report on `wt` and returns the bytes the relay answered
// with, or null when the stream could not be opened, written or read. The
// caller parses the answer (parseReportAck) and owns the timeout.
export async function sendReportOnSession(wt: WebTransport, report: Uint8Array): Promise<Uint8Array | null> {
  try {
    const stream = await wt.createBidirectionalStream();
    const writer = stream.writable.getWriter();
    await writer.write(report);
    await writer.close();
    return await readWholeStream(stream.readable, Math.max(REPORT_REPLY_MAX_BYTES, REPORT_ACK_SIZE));
  } catch {
    return null;
  }
}
