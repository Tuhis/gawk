// R100 (docs/103 §5.4, §5.6, D18, D19): Report and Block in a room. Which
// streams and people are blocked here, what each menu offers, the one sheet
// open at a time, and the room report sent on the control session.

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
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
    });
  }, [code, server]);
  const [open, setOpen] = useState<{ mode: SafetySheetMode; target: SafetyTarget } | null>(null);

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
    (target: SafetyTarget) =>
      (category: number, note: string): Promise<boolean> => {
        let wire: ReportTarget;
        if (target.kind === 'stream') wire = { kind: REPORT_TARGET_STREAM, broadcastId: target.broadcastIds[0] };
        else if (target.kind === 'person') wire = { kind: REPORT_TARGET_PERSON, participantId: target.participantId ?? 0 };
        else wire = { kind: REPORT_TARGET_VOICE_USER, session: target.voiceSession ?? 0, name: target.name };
        return report(category, wire, note);
      },
    [report],
  );

  const sheet = open ? (
    <SafetySheet
      key={`${open.mode}:${open.target.kind}:${open.target.name}`}
      mode={open.mode}
      target={open.target}
      server={blocks.server}
      host={blocks.host}
      {...(reports ? { send: send(open.target) } : {})}
      onClose={() => setOpen(null)}
    />
  ) : null;

  return {
    reports,
    blocks,
    blockedStreams,
    reportStream: (a) => setOpen({ mode: 'report', target: streamTarget(a) }),
    blockStream: (a) => setOpen({ mode: 'block', target: streamTarget(a) }),
    reportPerson: (p) => setOpen({ mode: 'report', target: personTarget(p) }),
    blockPerson: (p) => setOpen({ mode: 'block', target: personTarget(p) }),
    reportVoiceUser: (u) => setOpen({ mode: 'report', target: voiceTarget(u) }),
    blockVoiceUser: (u) => setOpen({ mode: 'block', target: voiceTarget(u) }),
    sheet,
  };
}
