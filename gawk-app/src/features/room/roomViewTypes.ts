import type { ReactNode } from 'react';
import type { RoomTarget } from '../../transport/room-session';
import type { AreaTarget } from '../../media/area';
import type { RoomGrant } from './grantHandoff';

// What the web broadcaster brings into the room: its
// running broadcast (attached with the resume token as proof), the local
// preview for its own tile, and the controls that ride on that tile.
export interface OwnBroadcast {
  broadcastId: string;
  resumeTokenHex: string;
  // No label of its own: the stream is labelled with the participant's
  // nickname (useOwnAttach).
  // Bumped after a publish auto-resume: the relay's grace GC may have seen
  // the publisher die, and the attach is re-sent (idempotent) to be sure.
  attachEpoch: number;
  preview: MediaStream | null;
  // R102 (docs/105): the part of `preview` that is shared. Absent: all of it.
  previewArea?: AreaTarget | null;
  // Controls for the own tile's glass bar. Null renders no bar: the
  // broadcaster page keeps Stop / Settings / Stats in its own topbar and
  // Detach in the panel.
  controls: ReactNode | null;
  onDetach: () => void;
}

// What a custom header (RoomViewProps.header) gets from the room view: the
// broadcaster page renders its own live topbar over the room's stage and
// needs only the room's figures and the panel toggle from here.
export interface RoomHeaderContext {
  code: string;
  streaming: number;
  watching: number;
  panelOpen: boolean;
  togglePanel: () => void;
  // Whether a panel holds the right-hand column (the people panel, or the
  // voice panel pinned or as the phone sheet): the header gives it room.
  sideOpen: boolean;
  // R81: the Voice button (with its one-time hint), or null in a room
  // without voice; the host places it beside its people toggle.
  voiceButton: ReactNode;
  // The room chip's copy (the room link), and its "Copied" flash.
  copyLink: () => void;
  linkCopied: boolean;
  // The Creator chip with its help, or null when this session is not the
  // creator; the host places it beside its room pill.
  creatorBadge: ReactNode;
  // The overlays' fade state; the header follows it.
  showChrome: boolean;
}

export interface RoomViewProps {
  target: RoomTarget;
  grant?: RoomGrant | null;
  own?: OwnBroadcast | null;
  // Leaving the room. The route version goes home; the broadcaster returns
  // to its live page with the broadcast still running.
  onLeave?: () => void;
  // R99 (docs/102 D9): the OBS page's Create a new room. The room is minted
  // from the OBS broadcast, and this tab keeps it in the room from then on
  // (useObsShare), as Share from OBS does.
  obsArmed?: boolean;
  // R91 CL9 (docs/95 §5.10): leaving a call by its Leave button, where the
  // host has an after-call screen to show. Called in place of going home,
  // with the room's code; never for a room without cameras, never beside
  // onLeave, and never for an ending the person did not choose.
  onLeftCall?: (code: string) => void;
  // Viewer only: "start streaming here".
  onStartStreaming?: () => void;
  // The nickname question already answered elsewhere — the broadcaster
  // arriving from a room's "start streaming here" (roomReturn.ts). A string
  // is the nickname; null means "a guest, and stay one"; undefined asks as
  // usual (remembered nickname, else the prompt).
  presetNickname?: string | null;
  // A `?nick=` link's name (linkNickname.ts): with no remembered nickname,
  // the prompt opens prefilled with it. A remembered one and presetNickname
  // win.
  linkNickname?: string | null;
  // Replaces the room's own header overlay (code · counts · copy · voice ·
  // people) — the broadcaster's topbar (direction A). It renders inside
  // the stage's coordinate space; the panel offset and the fade are the
  // caller's to apply from the context.
  header?: (ctx: RoomHeaderContext) => ReactNode;
  // A host's own actions in the room's footer, so they sit where every
  // stage view keeps its actions (bottom right): footerActions before ⋮
  // (the broadcaster's stats and settings), footerExit just left of Leave
  // (its Stop broadcast).
  footerActions?: ReactNode;
  footerExit?: ReactNode;
  // R97 (docs/100 D13): a keeper removed this participant. The host shows
  // the removed card (with Ask to join); without it the view shows its own.
  // `staticRoom`: the room has no creator (its keepers hold its secret).
  onRemoved?: (staticRoom: boolean) => void;
  // R97 (docs/100 D26, §5.5): the tab's pass was refused before this view
  // ever joined — its open period ended, it was revoked, or it is not this
  // room's. The host drops it and asks again; without a host the failure
  // card shows as for any refusal.
  onPassRefused?: () => void;
}
