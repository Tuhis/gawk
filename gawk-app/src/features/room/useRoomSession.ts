// The React glue between RoomSession (transport) and the room store.
// One session per mount, keyed on the target; every callback lands in the
// store, and the hook hands back the commands. The session dials on mount
// (an explicit event — CODE-REVIEW's effect rule), never on re-render: the
// nickname is read at mount through a ref and a later change travels as a
// command (setNickname), while the target and the grant are dial inputs — a
// change of either is a deliberate re-dial, keyed on content below.

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { RoomSession, type RoomSessionGrant, type RoomTarget, type SecretAnswer } from '../../transport/room-session';
import {
  CLOSE_CODE_SERVER_DRAINING,
  ROOM_COMMAND_CAMERA_ATTACH,
  ROOM_COMMAND_CAMERA_START,
  ROOM_COMMAND_CAMERA_STOP,
  ROOM_COMMAND_CAMERA_WATCH,
  ROOM_COMMAND_VOICE_JOIN,
  ROOM_COMMAND_ADMIT,
  ROOM_COMMAND_CLAIM_SHARE,
  ROOM_COMMAND_DECLINE,
  ROOM_COMMAND_REMOVE,
  ROOM_COMMAND_REPORT,
  ROOM_COMMAND_SET_ASK_TO_JOIN,
  ROOM_COMMAND_SHARE_HANDOFF,
  ROOM_EVENT_COMMAND_REJECTED,
  type ReportTarget,
  type TelemetryHelloMessage,
} from '../../transport/wire';
import { voicePlaybackSupported } from './voice/voicePlayback';
import { roomCamerasSupported } from './camera/cameraSupport';
import { selectCertHashList, useTransportStore } from '../../state/transportStore';
import { useRoomStore } from '../../state/roomStore';
import { bytesToHex } from '../../transport/connection';
import { log } from '../../lib/logger';
import { DRAINING_NOTE, RECONNECTING_NOTE } from './roomCopy';
import { leaveUnreachableLocalRelay, noteLocalRelay, willFollowOffers } from '../pop/switch';

// R74 (docs/76 item 43.5): a PoP a followed offer chose that cannot serve
// the room (unreachable, refused, lost, or not holding it) sends the tab
// back home; the store change redials there. A full room or a refused key
// is the room's answer, the same from home.
function leaveLocalRelayAfter(kind: string): void {
  if (kind === 'full' || kind === 'forbidden') return;
  if (useTransportStore.getState().resolvedSource === 'pop') leaveUnreachableLocalRelay();
}

// The target as dialed now. A call's publish secret is the one the store
// holds for the server being dialed, never the one the target was built with:
// the server may have changed since, and a PoP has none (docs/76 §8).
function targetToDial(target: RoomTarget): RoomTarget {
  if (target.kind !== 'call') return target;
  const publishSecret = useTransportStore.getState().publishSecret;
  const { kind, createSecret, ask } = target;
  return {
    kind,
    ...(publishSecret !== '' ? { publishSecret } : {}),
    ...(createSecret ? { createSecret } : {}),
    ...(ask ? { ask } : {}),
  };
}

export interface RoomCommands {
  attach: (broadcastId: string, resumeTokenHex: string, label: string) => void;
  detach: (broadcastId: string) => void;
  setNickname: (nickname: string) => void;
  endRoom: () => void;
  // Presents the room's attach secret in the session there is, so nothing is
  // re-dialed (docs/44 §4.8).
  presentSecret: (secret: string) => Promise<SecretAnswer>;
  // R79: asks for a voice ticket; false when no session can carry it now.
  voiceJoin: () => boolean;
  // R89 (docs/93 §5.1): the camera commands. Each is false when no joined
  // session can carry it now; none is re-sent after a reconnect.
  cameraStart: () => boolean;
  cameraAttach: (broadcastId: string, resumeTokenHex: string, nonce: Uint8Array) => boolean;
  cameraStop: () => boolean;
  cameraWatch: () => boolean;
  // R97 (docs/100 D12): Ask to join. Each is false when no joined session can
  // carry it now; none is re-sent after a reconnect.
  admit: (knockId: number) => boolean;
  decline: (knockId: number) => boolean;
  setAskToJoin: (on: boolean) => boolean;
  remove: (participantId: number) => boolean;
  // R97 (docs/100 D18, D23): the desktop share.
  shareHandoff: () => boolean;
  claimShare: (claimKey: Uint8Array) => boolean;
  // R100 (docs/103 D4): a report; true once the relay acked it, false when
  // it was refused, could not be sent, or no ack came in REPORT_ACK_TIMEOUT_MS.
  report: (category: number, target: ReportTarget, note: string) => Promise<boolean>;
}

// R100 (docs/103 §5.4): how long a report waits for its ack before the sheet
// says it couldn't be sent.
export const REPORT_ACK_TIMEOUT_MS = 10_000;

// R97: where the room session hands the admission and desktop-share code its
// answers. Read through a ref, as RoomVoiceEvents is.
export interface RoomAskEvents {
  // This participant's pass (a credential: stash it, never log it).
  onPass: (pass: Uint8Array) => void;
  // The desktop share ticket (for the gawk:// link only) and the claim key.
  onShareHandoff: (ticket: Uint8Array, claimKey: Uint8Array) => void;
  // A CommandRejected for one of the six R97 commands: Gone is quiet, the
  // rest the room's to say.
  onRejected: (command: number, reason: number, message: string) => void;
}

export function isAskCommand(command: number): boolean {
  return (
    command === ROOM_COMMAND_ADMIT ||
    command === ROOM_COMMAND_DECLINE ||
    command === ROOM_COMMAND_SET_ASK_TO_JOIN ||
    command === ROOM_COMMAND_REMOVE ||
    command === ROOM_COMMAND_SHARE_HANDOFF ||
    command === ROOM_COMMAND_CLAIM_SHARE
  );
}

// R89: where the room session hands the camera code its answers. Read through
// a ref, as RoomVoiceEvents is.
export interface RoomCameraEvents {
  // The answer to cameraStart: the publish ticket and its nonce.
  onTicket: (nonce: Uint8Array, ticket: Uint8Array) => void;
  // The answer to cameraWatch: the room's view ticket and its lifetime.
  onViewTicket: (ttlMillis: number, ticket: Uint8Array) => void;
  // A CommandRejected for one of the four camera commands (ROOM_COMMAND_*):
  // the camera code's to explain, not the room's generic rejection toast.
  onRejected: (command: number, reason: number, message: string) => void;
}

function isCameraCommand(command: number): boolean {
  return (
    command === ROOM_COMMAND_CAMERA_START ||
    command === ROOM_COMMAND_CAMERA_ATTACH ||
    command === ROOM_COMMAND_CAMERA_STOP ||
    command === ROOM_COMMAND_CAMERA_WATCH
  );
}

// R79: where the room session hands the voice client its answers. Read
// through a ref, so a re-created object never re-dials.
export interface RoomVoiceEvents {
  onTicket: (url: string, ticket: Uint8Array) => void;
  // A CommandRejected for VoiceJoin — the voice panel's to explain, not the
  // room's generic rejection toast.
  onRejected: (reason: number, message: string) => void;
}

// R93 (docs/97 D8, D9): where the room session hands its telemetry hello, the
// call session's identity (useCallTelemetry.ts). The token is a bearer
// credential: it goes from here to a collector, never into the room store.
export interface RoomTelemetryEvents {
  onHello: (hello: TelemetryHelloMessage, url: string) => void;
}

export interface UseRoomSessionArgs {
  target: RoomTarget | null; // null ⇒ no session (e.g. waiting for a nickname)
  nickname: string;
  clientKind: number;
  grant: RoomSessionGrant | null;
  // Bump to force a re-dial with an unchanged target and grant — the "try
  // that key again" case. Any change re-dials; the value itself
  // means nothing.
  dialNonce?: number;
  voiceEvents?: RoomVoiceEvents | null;
  cameraEvents?: RoomCameraEvents | null;
  telemetryEvents?: RoomTelemetryEvents | null;
  askEvents?: RoomAskEvents | null;
  // The relay took a secret presented inside the room.
  onSecretAccepted?: (secret: string) => void;
}

export function useRoomSession({
  target,
  nickname,
  clientKind,
  grant,
  dialNonce = 0,
  voiceEvents = null,
  cameraEvents = null,
  telemetryEvents = null,
  askEvents = null,
  onSecretAccepted,
}: UseRoomSessionArgs): RoomCommands {
  // Same subscription discipline as useViewerConnection: a server change is
  // a deliberate re-dial, and the room's tiles re-dial with it.
  const serverUrl = useTransportStore((s) => s.serverUrl);
  const certHashHex = useTransportStore(selectCertHashList);
  const sessionRef = useRef<RoomSession | null>(null);
  const nicknameRef = useRef(nickname);
  nicknameRef.current = nickname;
  const grantRef = useRef(grant);
  grantRef.current = grant;
  const clientKindRef = useRef(clientKind);
  clientKindRef.current = clientKind;
  const voiceEventsRef = useRef(voiceEvents);
  voiceEventsRef.current = voiceEvents;
  const cameraEventsRef = useRef(cameraEvents);
  cameraEventsRef.current = cameraEvents;
  const telemetryEventsRef = useRef(telemetryEvents);
  telemetryEventsRef.current = telemetryEvents;
  const askEventsRef = useRef(askEvents);
  askEventsRef.current = askEvents;
  const onSecretAcceptedRef = useRef(onSecretAccepted);
  onSecretAcceptedRef.current = onSecretAccepted;
  // R100: reports waiting for their ack, by the report ID they were sent
  // with. A rejection carries no ID, so it answers every one waiting.
  const reportsRef = useRef(new Map<number, (acked: boolean) => void>());
  const nextReportRef = useRef(1);

  // A stable identity for the target so a re-created object with the same
  // content does not re-dial.
  const targetKey = target === null ? '' : JSON.stringify(target);
  const targetRef = useRef(target);
  targetRef.current = target;

  // The room a mint or call target became, by that target's key. RoomSession
  // turns its own mint into a join, but a re-dial (a server change) is a new
  // session: it must join the room that exists, as its creator, not present
  // the mint's credentials again and start a second room.
  const mintedRef = useRef<{ key: string; code: string; grant: RoomSessionGrant | null } | null>(null);

  // The grant is the same kind of thing: content identity, and a CHANGE is a
  // deliberate re-dial (a server change already is one).
  const grantKey = grant === null ? '' : JSON.stringify(grant);

  // A secret the relay took inside the room (presentSecret) is the grant of
  // any later dial, until a grant or a retry asked for outside replaces it.
  const dialKey = JSON.stringify([targetKey, grantKey, dialNonce]);
  const dialKeyRef = useRef(dialKey);
  dialKeyRef.current = dialKey;
  const presentedRef = useRef<{ key: string; grant: RoomSessionGrant } | null>(null);

  useEffect(() => {
    const store = useRoomStore.getState();
    store.reset();
    const t = targetRef.current;
    if (t === null) return;
    const minted = mintedRef.current?.key === targetKey ? mintedRef.current : null;
    store.setStatus('connecting');
    // Dial a macrotask later: StrictMode's development mount → cleanup →
    // mount would otherwise reach the relay twice, and a room mint that
    // arrives twice is refused the second time.
    let session: RoomSession | null = null;
    const dial = setTimeout(() => {
      const s = new RoomSession(
        {
          serverUrl,
          certHashHex,
          target: minted ? { kind: 'join', code: minted.code } : targetToDial(t),
          nickname: nicknameRef.current,
          clientKind: clientKindRef.current,
          grant:
            minted?.grant ??
            (presentedRef.current?.key === dialKeyRef.current ? presentedRef.current.grant : grantRef.current),
          // R74 (docs/76 item 43.7): lr=1 while this tab would follow an offer.
          followOffers: willFollowOffers(),
          // R79 (docs/80 §11.1 C2): ask for the voice roster where this
          // browser could play voice at all.
          wantVoice: voicePlaybackSupported(),
          // R89 (docs/93 D3): ask for the camera roster where this browser
          // could show a face at all. The session leaves the bit out on a
          // relay this page saw refuse it.
          wantCamera: roomCamerasSupported(),
          // R97 (docs/100 D11): Ask to join lives in a call, so it is asked
          // for where the call's UI is drawn at all.
          wantAsk: roomCamerasSupported(),
        },
        {
          onConnected: () => useRoomStore.getState().noteConnected(),
          onLocalRelay: (ev) => noteLocalRelay(ev, 'room'),
          onState: (state) => {
            if (t.kind !== 'join') {
              // The token arrives only in the mint's own snapshot; a later
              // one keeps what that one gave.
              const known = mintedRef.current?.key === targetKey ? mintedRef.current.grant : null;
              mintedRef.current = {
                key: targetKey,
                code: state.code,
                grant:
                  state.creatorToken.length > 0
                    ? { kind: 'creator', tokenHex: bytesToHex(state.creatorToken) }
                    : known,
              };
            }
            useRoomStore.getState().replaceState(state);
          },
          onSecretAccepted: (secret) => {
            presentedRef.current = { key: dialKeyRef.current, grant: { kind: 'attach', secret } };
            onSecretAcceptedRef.current?.(secret);
          },
          onRelayIdentity: (identity) => useRoomStore.getState().setRelayIdentity(identity),
          onReportAck: (reportId) => {
            const done = reportsRef.current.get(reportId);
            reportsRef.current.delete(reportId);
            done?.(true);
          },
          onEvent: (ev) => {
            if (ev.kind === ROOM_EVENT_COMMAND_REJECTED && ev.command === ROOM_COMMAND_REPORT) {
              const waiting = [...reportsRef.current.values()];
              reportsRef.current.clear();
              for (const done of waiting) done(false);
              return;
            }
            if (ev.kind === ROOM_EVENT_COMMAND_REJECTED && ev.command === ROOM_COMMAND_VOICE_JOIN) {
              voiceEventsRef.current?.onRejected(ev.reason, ev.message);
              return;
            }
            if (ev.kind === ROOM_EVENT_COMMAND_REJECTED && isCameraCommand(ev.command)) {
              cameraEventsRef.current?.onRejected(ev.command, ev.reason, ev.message);
              return;
            }
            if (ev.kind === ROOM_EVENT_COMMAND_REJECTED && isAskCommand(ev.command) && askEventsRef.current) {
              askEventsRef.current.onRejected(ev.command, ev.reason, ev.message);
              return;
            }
            useRoomStore.getState().applyEvent(ev);
          },
          onVoiceTicket: (url, ticket) => voiceEventsRef.current?.onTicket(url, ticket),
          onCameraTicket: (nonce, ticket) => cameraEventsRef.current?.onTicket(nonce, ticket),
          onCameraViewTicket: (ttl, ticket) => cameraEventsRef.current?.onViewTicket(ttl, ticket),
          onTelemetryHello: (hello, url) => telemetryEventsRef.current?.onHello(hello, url),
          onPass: (pass) => askEventsRef.current?.onPass(pass),
          onShareHandoff: (ticket, claimKey) => askEventsRef.current?.onShareHandoff(ticket, claimKey),
          onRemoved: () => useRoomStore.getState().setRemoved(),
          onReconnecting: (info) => {
            log.info('room reconnecting:', info.reason);
            useRoomStore
              .getState()
              .setStatus(
                'reconnecting',
                info.closeCode === CLOSE_CODE_SERVER_DRAINING ? DRAINING_NOTE : RECONNECTING_NOTE,
              );
          },
          onEnded: (reason) => useRoomStore.getState().setEnded(reason),
          onError: (err) => {
            log.error(`room session failed (${err.kind}):`, err.message);
            useRoomStore.getState().setError(err.kind, err.message);
            leaveLocalRelayAfter(err.kind);
          },
        },
      );
      session = s;
      sessionRef.current = s;
      s.start().catch((err) => {
        if (sessionRef.current !== s) return;
        log.error(`room session failed (${err.kind}):`, err.message);
        useRoomStore.getState().setError(err.kind, err.message);
        leaveLocalRelayAfter(err.kind);
      });
    }, 0);
    return () => {
      clearTimeout(dial);
      if (session !== null) {
        if (sessionRef.current === session) sessionRef.current = null;
        session.stop();
      }
      // The store outlives this screen; a later room view must not render
      // (and dial the tiles of) this room before its own session resets it.
      useRoomStore.getState().reset();
    };
    // targetKey / grantKey stand in for `target` and `grant` (content
    // identity, see above).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, grantKey, dialNonce, serverUrl, certHashHex]);

  const attach = useCallback((id: string, token: string, label: string) => {
    sessionRef.current?.attach(id, token, label);
  }, []);
  const detach = useCallback((id: string) => sessionRef.current?.detach(id), []);
  const setNickname = useCallback((n: string) => sessionRef.current?.setNickname(n), []);
  const endRoom = useCallback(() => sessionRef.current?.endRoom(), []);
  const presentSecret = useCallback(
    async (secret: string): Promise<SecretAnswer> =>
      (await sessionRef.current?.presentSecret(secret)) ?? 'unavailable',
    [],
  );
  const voiceJoin = useCallback(() => sessionRef.current?.sendVoiceJoin() ?? false, []);

  const cameraStart = useCallback(() => sessionRef.current?.sendCameraStart() ?? false, []);
  const cameraAttach = useCallback(
    (id: string, token: string, nonce: Uint8Array) => sessionRef.current?.sendCameraAttach(id, token, nonce) ?? false,
    [],
  );
  const cameraStop = useCallback(() => sessionRef.current?.sendCameraStop() ?? false, []);
  const cameraWatch = useCallback(() => sessionRef.current?.sendCameraWatch() ?? false, []);
  const admit = useCallback((id: number) => sessionRef.current?.sendAdmit(id) ?? false, []);
  const decline = useCallback((id: number) => sessionRef.current?.sendDecline(id) ?? false, []);
  const setAskToJoin = useCallback((on: boolean) => sessionRef.current?.sendSetAskToJoin(on) ?? false, []);
  const remove = useCallback((pid: number) => sessionRef.current?.sendRemove(pid) ?? false, []);
  const shareHandoff = useCallback(() => sessionRef.current?.sendShareHandoff() ?? false, []);
  const claimShare = useCallback((key: Uint8Array) => sessionRef.current?.sendClaimShare(key) ?? false, []);
  const report = useCallback((category: number, target: ReportTarget, note: string): Promise<boolean> => {
    const id = nextReportRef.current;
    nextReportRef.current = id >= 0xffff ? 1 : id + 1;
    return new Promise<boolean>((resolve) => {
      let sent = false;
      try {
        sent = sessionRef.current?.sendReport(id, category, target, note) ?? false;
      } catch (e) {
        log.warn('report not sent:', e);
      }
      if (!sent) {
        resolve(false);
        return;
      }
      const timer = setTimeout(() => {
        reportsRef.current.delete(id);
        resolve(false);
      }, REPORT_ACK_TIMEOUT_MS);
      reportsRef.current.set(id, (acked) => {
        clearTimeout(timer);
        resolve(acked);
      });
    });
  }, []);

  // One stable object: the room screen's attach effect depends on it.
  return useMemo(
    () => ({
      attach,
      detach,
      setNickname,
      endRoom,
      presentSecret,
      voiceJoin,
      cameraStart,
      cameraAttach,
      cameraStop,
      cameraWatch,
      admit,
      decline,
      setAskToJoin,
      remove,
      shareHandoff,
      claimShare,
      report,
    }),
    [
      attach,
      detach,
      setNickname,
      endRoom,
      presentSecret,
      voiceJoin,
      cameraStart,
      cameraAttach,
      cameraStop,
      cameraWatch,
      admit,
      decline,
      setAskToJoin,
      remove,
      shareHandoff,
      claimShare,
      report,
    ],
  );
}
