import { useEffect, useState, type ReactElement } from 'react';
import { parseRoute, type Route } from './routing';
import { LandingPage } from './features/landing/LandingPage';
import { BroadcasterScreen } from './features/broadcaster/BroadcasterScreen';
import { ObsPage } from './features/obs/ObsPage';
import { ObsRoomStarter } from './features/obs/ObsRoomStarter';
import { ViewerScreen } from './features/viewer/ViewerScreen';
import { TermsPage } from './features/terms/TermsPage';
import { BlockedPage } from './features/report/BlockedPage';
import { DebugShell } from './features/debug/DebugShell';
import { DebugIndex } from './features/debug/DebugIndex';
import { CameraProbe } from './features/debug/CameraProbe';
import { MergeProbePage } from './features/debug/MergeProbePage';
import { BroadcastPage } from './features/stream/BroadcastPage';
import { ViewPage } from './features/stream/ViewPage';
import { LoopbackPage } from './features/loopback/LoopbackPage';
import { detectBrowserSupport, readBrowserEnv } from './lib/browserSupport';
import { UnsupportedBrowserModal } from './ui/UnsupportedBrowserModal';
import { applyRouteRelay } from './features/servers/relayOverride';
import { applyRouteGrant } from './features/room/grantHandoff';
import { applyRouteRoom } from './features/room/roomReturn';
import { applyRouteNick } from './features/room/linkNickname';
import { applyRouteDesktop } from './lib/desktopLink';
import { RoomScreen } from './features/room/RoomScreen';
import { JoinResolver } from './features/room/JoinResolver';
import { CallStarter } from './features/room/CallStarter';
import { primeLocalNetworkPermission } from './features/pop/switch';

// Hash-based routing; parseRoute is pure, this shell subscribes and redirects.
//
// The ?relay= override, the room link's ?rt= grant and the broadcast link's
// ?room= are applied while the route resolves, before its screen mounts: the
// screens dial on mount and must never reach the wrong relay first, the grant
// must be stashed (and stripped from the URL, so it never survives into a
// copied link) before the room screen needs it, and the broadcaster reads its
// pending room once, on mount. A `?nick=` prefill and a `?desktop=1` request
// ride the route into the screen as props and leave the URL the same way.
function resolveRoute(hash: string): Route {
  const route = parseRoute(hash);
  applyRouteRelay(route);
  applyRouteGrant(route);
  applyRouteRoom(route);
  applyRouteNick(route);
  applyRouteDesktop(route);
  return route;
}

function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => resolveRoute(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(resolveRoute(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

function renderRoute(route: Route): ReactElement | null {
  switch (route.view) {
    case 'landing':
      return <LandingPage />;
    case 'broadcaster':
      return <BroadcasterScreen linkNickname={route.nick} linkDesktop={route.desktop} />;
    case 'broadcaster-obs':
      return <ObsPage forRoom={route.forRoom} />;
    case 'obs-room':
      return <ObsRoomStarter />;
    case 'viewer':
      return <ViewerScreen key={route.broadcastId} broadcastId={route.broadcastId} />;
    case 'room':
      return <RoomScreen key={route.code} code={route.code} linkNickname={route.nick} />;
    case 'join':
      return <JoinResolver key={route.code} code={route.code} />;
    case 'call':
      return <CallStarter />;
    case 'terms':
      return <TermsPage />;
    case 'blocked':
      return <BlockedPage />;
    case 'debug-index':
      return (
        <DebugShell>
          <DebugIndex />
        </DebugShell>
      );
    case 'debug-broadcast':
      return (
        <DebugShell active="#/debug/broadcast">
          <BroadcastPage />
        </DebugShell>
      );
    case 'debug-view':
      return (
        <DebugShell active="#/debug/view">
          <ViewPage />
        </DebugShell>
      );
    case 'debug-loopback':
      return (
        <DebugShell active="#/debug/loopback">
          <LoopbackPage />
        </DebugShell>
      );
    case 'debug-camera':
      return (
        <DebugShell active="#/debug/camera">
          <CameraProbe />
        </DebugShell>
      );
    case 'debug-merge':
      return (
        <DebugShell active="#/debug/merge">
          <MergeProbePage />
        </DebugShell>
      );
    case 'redirect':
      return null;
  }
}

export default function App() {
  const route = useRoute();

  // Detected once per page load, above the route, so a direct #/view/<id>
  // link (the one a first-time visitor opens) warns like the landing page.
  // The acknowledgment is deliberately not persisted: every page load warns
  // again, hash navigation does not.
  const [support] = useState(() => detectBrowserSupport(readBrowserEnv()));
  const [acknowledged, setAcknowledged] = useState(false);

  // R74 (docs/76 item 43.4): read the local-network permission once, so a
  // tab whose browser denies it never says lr=1 to home.
  useEffect(() => {
    void primeLocalNetworkPermission();
  }, []);

  // #/view with no/invalid id, or any unknown route, bounces to the landing
  // page — which owns code entry.
  useEffect(() => {
    if (route.view === 'redirect') window.location.hash = route.to;
  }, [route]);

  return (
    <>
      {renderRoute(route)}
      {!support.supported && !acknowledged && (
        <UnsupportedBrowserModal support={support} onContinue={() => setAcknowledged(true)} />
      )}
    </>
  );
}
