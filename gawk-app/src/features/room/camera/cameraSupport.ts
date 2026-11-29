// What this browser can do with room cameras (R89, docs/93). Two questions,
// because watching and sending need different APIs: a browser that can show
// a face asks the relay for the camera capability (RoomHello), and only one
// that can also capture and encode gets a Camera button.

// Can show a face: a /subscribe session and a VideoDecoder.
export function roomCamerasSupported(): boolean {
  return typeof WebTransport !== 'undefined' && typeof VideoDecoder !== 'undefined';
}

// Can send one: a camera to open and a VideoEncoder to feed.
export function cameraSendSupported(): boolean {
  return (
    roomCamerasSupported() &&
    typeof VideoEncoder !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  );
}
