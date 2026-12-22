// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { RoomCards, type RoomCardsProps } from './RoomCards';
import { EMPTY_ROOM_CARD, INVITE_CARD } from './roomCopy';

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
    render(<RoomCards {...base({})} />);
    expect(centreOf(EMPTY_ROOM_CARD.title).dataset.idle).toBe('true');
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
  it.each([
    ['removed', { status: 'ended', joined: false, removed: true }],
    ['own-removed', { ownRemoved: true }],
    ['hidden', { visibility: 'none' }],
    ['none chosen', { visibility: 'some', attachmentCount: 1 }],
    ['gated', { gatedOut: true, ownId: 'ABC234' }],
  ] as [string, Partial<RoomCardsProps>][])('never marks the %s card', (_, over) => {
    const { container } = render(<RoomCards {...base(over)} />);
    const centres = container.querySelectorAll('[data-panel]');
    expect(centres).toHaveLength(1);
    expect(centres[0].getAttribute('data-idle')).toBeNull();
  });
});
