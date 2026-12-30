// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { RoomCards, type RoomCardsProps } from './RoomCards';
import { SLOW_CONNECT_MS } from '../../lib/slowConnectHint';
import { REMOVED_TITLE } from './lobby/lobbyCopy';
import {
  ATTACH_GATED_CARD,
  EMPTY_CALL_CARD,
  EMPTY_ROOM_CARD,
  HIDDEN_CARD,
  INVITE_CARD,
  NONE_CHOSEN_CARD,
  OWN_REMOVED_CARD,
} from './roomCopy';

// Which centre cards may step aside for a phone's bottom sheet
// (room.module.css, roomCenterCard.test.ts). Only the idle cards of a quiet
// stage: a card that ends the room or offers the way out (Retry, Leave)
// must stay in sight while People or voice is open.
const noop = () => {};
const base = (over: Partial<RoomCardsProps>): RoomCardsProps => ({
  status: 'joined',
  ready: true,
  target: { kind: 'join', code: 'ABCDEF' },
  everJoined: true,
  errorKind: null,
  secretRefused: false,
  endReason: null,
  endRequested: false,
  removed: false,
  hostShowsRemoved: false,
  dynamic: true,
  ownId: null,
  hostedId: null,
  ownRemoved: false,
  leave: noop,
  exitLabel: 'Leave',
  joined: true,
  visibility: 'all',
  previewOnly: false,
  attachmentCount: 0,
  shownCount: 0,
  onShowAll: noop,
  onChoose: noop,
  gatedOut: false,
  onEnterSecret: noop,
  capable: true,
  othersOnStage: false,
  aloneInCall: false,
  canStartStreaming: false,
  startNeedsSecret: false,
  obsArmedNow: false,
  startHere: noop,
  desktopAction: null,
  obsOffered: false,
  obsPageHref: '#/obs',
  shareFromObs: noop,
  sideOpen: true,
  code: 'ABCDEF',
  copyLink: noop,
  canShare: false,
  shareLink: noop,
  narrow: true,
  inviteAskLine: null,
  ...over,
});

const centreOf = (title: string) => screen.getByRole('heading', { name: title }).closest('[data-panel]') as HTMLElement;

afterEach(cleanup);

describe('centre cards under a phone sheet', () => {
  it('marks the empty stage’s card as one that may step aside', () => {
    render(<RoomCards {...base({ capable: false })} />);
    expect(centreOf(EMPTY_ROOM_CARD.title).dataset.idle).toBe('true');
  });

  // UX review 2026-12-29: a call said "Nobody is streaming yet". Its bar has
  // the camera and the screen, so the card points there and offers no stream.
  it('a quiet call speaks of the call, with no streaming actions', () => {
    render(<RoomCards {...base({ capable: true, canStartStreaming: true })} />);
    expect(centreOf(EMPTY_CALL_CARD.title).dataset.idle).toBe('true');
    expect(screen.queryByText(EMPTY_ROOM_CARD.title)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start streaming here' })).toBeNull();
  });

  it('marks the invite card as one that may step aside', () => {
    render(<RoomCards {...base({ aloneInCall: true })} />);
    expect(centreOf(INVITE_CARD.title).dataset.idle).toBe('true');
  });

  it('never marks an error card: Retry and Leave stay in sight', () => {
    render(<RoomCards {...base({ status: 'error', joined: false, errorKind: 'lost' })} />);
    expect(screen.getByRole('button', { name: 'Leave' }).closest('[data-panel]')?.getAttribute('data-idle')).toBeNull();
  });

  it('never marks the ended card', () => {
    render(<RoomCards {...base({ status: 'ended', joined: false })} />);
    expect(screen.getByRole('button', { name: 'Leave' }).closest('[data-panel]')?.getAttribute('data-idle')).toBeNull();
  });

  // The rest stay too: the gated card's button is the only way to the
  // secret prompt, and Hidden / None chosen point back to the footer's What
  // to show, which the sheet covers on a phone.
  // Typed, not cast, so a renamed prop fails the excess-property check.
  const stays: [string, string, Partial<RoomCardsProps>][] = [
    ['removed', REMOVED_TITLE, { status: 'ended', joined: false, removed: true }],
    ['own-removed', OWN_REMOVED_CARD.title, { ownRemoved: true }],
    ['hidden', HIDDEN_CARD.title, { visibility: 'none' }],
    ['none chosen', NONE_CHOSEN_CARD.title, { visibility: 'some', attachmentCount: 1 }],
    ['gated', ATTACH_GATED_CARD.title, { gatedOut: true, ownId: 'ABC234' }],
  ];
  it.each(stays)('never marks the %s card', (_, title, over) => {
    const { container } = render(<RoomCards {...base(over)} />);
    const centres = container.querySelectorAll('[data-panel]');
    expect(centres).toHaveLength(1);
    expect(centres[0]).toBe(centreOf(title));
    expect(centres[0].getAttribute('data-idle')).toBeNull();
  });
});

const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3.1 Mobile/15E148 Safari/604.1';

describe('a room nobody answers', () => {
  it('points Safari at iCloud Private Relay while joining and on the error after it', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE_SAFARI);
    vi.useFakeTimers();
    try {
      const { rerender } = render(<RoomCards {...base({ status: 'connecting', joined: false, everJoined: false })} />);
      expect(screen.queryByText(/Private Relay/)).toBeNull();
      act(() => vi.advanceTimersByTime(SLOW_CONNECT_MS));
      expect(screen.getByText(/Private Relay/)).toBeTruthy();
      rerender(<RoomCards {...base({ status: 'error', joined: false, everJoined: false, errorKind: 'lost' })} />);
      expect(screen.getByText(/Private Relay/)).toBeTruthy();
      rerender(<RoomCards {...base({})} />);
      expect(screen.queryByText(/Private Relay/)).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
});
