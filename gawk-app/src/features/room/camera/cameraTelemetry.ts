// The camera's telemetry (R93, docs/97 D6, §5.4): each publisher session
// reports as a broadcaster with `media: "camera"`, behind the room view's
// gate. A publisher is one session (camera-publisher.ts), so the controller's
// publisher factory is wrapped: every publisher it builds gets a reporter of
// its own, begun on that session's hello and ended with it, however it ends
// (the relay closed it, the encoder failed, the owner closed it).

import type {
  CameraPublisherCallbacks,
  CameraPublisherLike,
  CameraStats,
} from '../../../transport/camera-publisher';
import { CallReporter, type CallReporterDeps } from '../callReporter';

export type CameraPublisherFactory = (ticketHex: string, cb: CameraPublisherCallbacks) => CameraPublisherLike;

export function reportingCameraPublishers(
  create: CameraPublisherFactory,
  deps: CallReporterDeps<CameraStats> = {},
): CameraPublisherFactory {
  return (ticketHex, cb) => {
    const reporter = new CallReporter<CameraStats>('broadcaster', 'camera', deps);
    const inner = create(ticketHex, {
      ...cb,
      onTelemetryHello: (hello) => {
        reporter.hello(hello);
        cb.onTelemetryHello?.(hello);
      },
      onTelemetryEndpoint: (url) => {
        reporter.endpoint(url);
        cb.onTelemetryEndpoint?.(url);
      },
      onStats: (stats) => {
        reporter.sample(stats);
        cb.onStats?.(stats);
      },
      onCodecSwap: (from, to) => {
        reporter.event('camera-codec-swap', `${from}->${to}`);
        cb.onCodecSwap?.(from, to);
      },
      onGone: (gone) => {
        reporter.end(gone.kind === 'encoder' ? 'encoder' : `${gone.cause} ${gone.closeCode ?? 'none'}`);
        cb.onGone(gone);
      },
    });
    return {
      start: async () => {
        try {
          await inner.start();
        } catch (e) {
          reporter.end();
          throw e;
        }
      },
      pushFrame: (frame) => inner.pushFrame(frame),
      trackChanged: () => inner.trackChanged(),
      close: (end) => {
        inner.close(end);
        reporter.end(end ? 'off' : undefined);
      },
    };
  };
}
