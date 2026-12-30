// How Safari treats the page's sound (navigator.audioSession, WebKit only).
//
// Left at 'auto', Web Audio is an "ambient" sound on iOS: the phone's silent
// mode mutes it, and streams play through Web Audio. 'playback' makes it media,
// as a <video> is. But 'playback' has no microphone: by the spec, a live
// microphone track ends under it. So 'playback' is asked for only while
// something is being played and no microphone is open or opening; with one
// open, 'auto' becomes play-and-record, which silent mode does not mute either.

interface AudioSessionLike {
  type: string;
}

let players = 0;
let microphones = 0;

function audioSession(): AudioSessionLike | null {
  if (typeof navigator === 'undefined') return null;
  return (navigator as Navigator & { audioSession?: AudioSessionLike }).audioSession ?? null;
}

function apply(): void {
  const session = audioSession();
  if (!session) return;
  const type = players > 0 && microphones === 0 ? 'playback' : 'auto';
  if (session.type !== type) session.type = type;
}

// Counts one player or microphone; the returned release counts once.
function hold(add: (n: 1 | -1) => void): () => void {
  let held = true;
  add(1);
  apply();
  return () => {
    if (!held) return;
    held = false;
    add(-1);
    apply();
  };
}

// The page is playing sound, until the returned release is called.
export function holdPlayback(): () => void {
  return hold((n) => (players += n));
}

// getUserMedia for a stream with a microphone in it. The session steps back
// before the request and until every microphone track has ended. A track's own
// stop() fires no event, so it is wrapped.
export async function openMicrophone(constraints: MediaStreamConstraints): Promise<MediaStream> {
  if (!audioSession()) return navigator.mediaDevices.getUserMedia(constraints);
  const release = hold((n) => (microphones += n));
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (e) {
    release();
    throw e;
  }
  const live = new Set(stream.getAudioTracks());
  if (live.size === 0) release();
  for (const track of live) {
    const ended = () => {
      live.delete(track);
      if (live.size === 0) release();
    };
    const stop = track.stop.bind(track);
    track.stop = () => {
      stop();
      ended();
    };
    track.addEventListener('ended', ended, { once: true });
  }
  return stream;
}
