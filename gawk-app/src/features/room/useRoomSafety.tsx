// R100 (docs/103 §5.4, §5.6, D18, D19): Report and Block in a room. Which
// streams and people are blocked here, what each menu offers, the one sheet
// open at a time, and the room report sent on the control session.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { relayTakesReports, REPORT_TARGET_PERSON, REPORT_TARGET_STREAM, REPORT_TARGET_VOICE_USER } from '../../transport/wire';
import type { RoomAttachment, RoomParticipant, RoomState, ReportTarget } from '../../transport/wire';
import { cameraOf, useRoomStore } from '../../state/roomStore';
import { SafetySheet, type SafetySheetMode, type SafetyTarget } from '../report/SafetySheet';
import { renamedBlocks, seenNickname, useBlockStore } from '../report/blockStore';
import { useBlockMatcher, type BlockMatcher } from '../report/useBlockMatcher';
import { streamName } from '../report/reportCopy';
import type { RoomCommands } from './useRoomSession';

// A native Mumble user as the voice roster names them.
export interface VoiceUserRef {
  session: number;
  name: string;
}

export interface RoomSafety {
  // D19: this room's control session's identity has the reports bit.
  reports: boolean;
  blocks: BlockMatcher;
  // The room's streams not to subscribe: a blocked broadcast ID, or a
  // stream whose owner is a blocked participant (D18).
  blockedStreams: ReadonlySet<string>;
  reportStream: (a: RoomAttachment) => void;
  blockStream: (a: RoomAttachment) => void;
  reportPerson: (p: RoomParticipant) => void;
  blockPerson: (p: RoomParticipant) => void;
  reportVoiceUser: (u: VoiceUserRef) => void;
  blockVoiceUser: (u: VoiceUserRef) => void;
  // The open sheet, or null.
  sheet: ReactNode;
}

const NONE: ReadonlySet<string> = new Set();

export function useRoomSafety({
  code,
  snapshot,
  commands,
}: {
  code: string;
  snapshot: RoomState | null;
  commands: RoomCommands;
}): RoomSafety {
  const identity = useRoomStore((s) => s.relayIdentity);
  const owners = useRoomStore((s) => s.streamOwners);
  const cameraRoster = useRoomStore((s) => s.cameraRoster);
  const voiceRoster = useRoomStore((s) => s.voiceRoster);
  const reports = relayTakesReports(identity);
  const blocks = useBlockMatcher(code === '' ? null : code);
  // The open sheet. `n` tells one opening from the next, so a rename that
  // changes the target's name keeps the sheet (and its form) mounted.
  // `states` is the RoomState count it opened under (see send).
  const [open, setOpen] = useState<{ mode: SafetySheetMode; target: SafetyTarget; n: number; states: number } | null>(
    null,
  );
  const opened = useRef(0);
  // A blocked person who renames in this snapshot stays blocked: the block
  // takes the new name. `states` counts RoomStates, so a rename across one
  // (where the ID may now be someone else's) is not followed.
  const server = blocks.server;
  useEffect(() => {
    if (code === '') return;
    const room = code.toLowerCase();
    return useRoomStore.subscribe((st, prev) => {
      const next = st.snapshot;
      const was = prev.snapshot;
      if (!next || !was || next === was || st.states !== prev.states || next.code.toLowerCase() !== room) return;
      const store = useBlockStore.getState();
      for (const [id, nickname] of renamedBlocks(store.entries, server, room, was.participants, next.participants)) {
        store.rename(id, nickname);
      }
      // The open sheet's person too, or its Block saves the old name.
      setOpen((o) => {
        const pid = o?.target.kind === 'person' ? o.target.participantId : undefined;
        if (!o || pid === undefined) return o;
        const before = was.participants.find((p) => p.id === pid);
        const now = next.participants.find((p) => p.id === pid);
        if (!before || !now || before.nickname === now.nickname || o.target.name !== seenNickname(before.nickname)) return o;
        return { ...o, target: { ...o.target, name: seenNickname(now.nickname) } };
      });
    });
  }, [code, server]);

  const attachments = snapshot?.attachments;
  const blockedStreams = useMemo(() => {
    if (!attachments || attachments.length === 0) return NONE;
    const out = new Set<string>();
    for (const a of attachments) {
      const owner = owners.find((o) => o.broadcastId === a.broadcastId)?.participantId;
      if (blocks.stream(a.broadcastId) || (owner !== undefined && blocks.person(owner))) out.add(a.broadcastId);
    }
    return out.size === 0 ? NONE : out;
  }, [attachments, owners, blocks]);

  const streamTarget = (a: RoomAttachment): SafetyTarget => ({
    kind: 'stream',
    name: a.label.trim() !== '' ? a.label : streamName(a.broadcastId),
    broadcastIds: [a.broadcastId],
  });
  const personTarget = (p: RoomParticipant): SafetyTarget => {
    const ids = owners.filter((o) => o.participantId === p.id).map((o) => o.broadcastId);
    const cam = cameraOf(cameraRoster, p.id)?.broadcastId;
    if (cam) ids.push(cam);
    const session = voiceRoster?.find((v) => v.participantId === p.id)?.session;
    return {
      kind: 'person',
      name: seenNickname(p.nickname),
      broadcastIds: ids,
      room: code,
      participantId: p.id,
      ...(session !== undefined ? { voiceSession: session } : {}),
    };
  };
  const voiceTarget = (u: VoiceUserRef): SafetyTarget => ({
    kind: 'voiceUser',
    name: u.name,
    broadcastIds: [],
    room: code,
    voiceSession: u.session,
  });

  const report = commands.report;
  const send = useCallback(
    (target: SafetyTarget, states: number) =>
      (category: number, note: string): Promise<boolean> => {
        let wire: ReportTarget;
        if (target.kind === 'stream') wire = { kind: REPORT_TARGET_STREAM, broadcastId: target.broadcastIds[0] };
        else if (target.kind === 'person') {
          // The relay names whoever has the ID when the report lands, and
          // after a new RoomState (the room on another pod) that may be
          // someone else: send nothing, and the sheet shows it couldn't be
          // sent (#1158). A rename is an event, not a RoomState, so it
          // still sends.
          if (useRoomStore.getState().states !== states) return Promise.resolve(false);
          wire = { kind: REPORT_TARGET_PERSON, participantId: target.participantId ?? 0 };
        }
        else wire = { kind: REPORT_TARGET_VOICE_USER, session: target.voiceSession ?? 0, name: target.name };
        return report(category, wire, note);
      },
    [report],
  );

  const sheet = open ? (
    <SafetySheet
      key={open.n}
      mode={open.mode}
      target={open.target}
      server={blocks.server}
      host={blocks.host}
      {...(reports ? { send: send(open.target, open.states) } : {})}
      onClose={() => setOpen(null)}
    />
  ) : null;

  const show = (mode: SafetySheetMode, target: SafetyTarget) =>
    setOpen({ mode, target, n: ++opened.current, states: useRoomStore.getState().states });

  return {
    reports,
    blocks,
    blockedStreams,
    reportStream: (a) => show('report', streamTarget(a)),
    blockStream: (a) => show('block', streamTarget(a)),
    reportPerson: (p) => show('report', personTarget(p)),
    blockPerson: (p) => show('block', personTarget(p)),
    reportVoiceUser: (u) => show('report', voiceTarget(u)),
    blockVoiceUser: (u) => show('block', voiceTarget(u)),
    sheet,
  };
}
