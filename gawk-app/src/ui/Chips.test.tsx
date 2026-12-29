// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AudienceChip, CodeChip, LiveBadge, RoomCountChip, YouChip } from './Chips';

afterEach(cleanup);

describe('Chips', () => {
  it('CodeChip copies on click and says so', () => {
    const onCopy = vi.fn();
    const { rerender } = render(<CodeChip code="AB2CD3" copyLabel="Copy link" copied={false} onCopy={onCopy} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy link: AB2CD3' }));
    expect(onCopy).toHaveBeenCalledOnce();
    expect(screen.getByTitle('Stream code').textContent).toBe('AB2CD3');
    rerender(<CodeChip code="AB2CD3" copyLabel="Copy link" copied onCopy={onCopy} />);
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
  });

  it('CodeChip marks a room code as one', () => {
    render(<CodeChip kind="Room" code="RM2CD3" copyLabel="Copy link" copied={false} onCopy={() => {}} />);
    const chip = screen.getByTitle('Room code');
    expect(chip.textContent).toBe('RoomRM2CD3');
  });

  // Review on #919: a streamer in a room has both chips side by side, both
  // "Copy link". The accessible name carries what the chip shows (the label
  // replaces the button's content), so the two are told apart and the
  // visible text is in the name.
  it('CodeChip names which code it copies', () => {
    render(
      <>
        <CodeChip code="AB2CD3" copyLabel="Copy link" copied={false} onCopy={() => {}} />
        <CodeChip kind="Room" code="RM2CD3" copyLabel="Copy link" copied={false} onCopy={() => {}} />
      </>,
    );
    expect(screen.getByRole('button', { name: 'Copy link: AB2CD3' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy link: Room RM2CD3' })).toBeTruthy();
  });

  it('LiveBadge names the state', () => {
    render(<LiveBadge state="reconnecting" />);
    const badge = screen.getByTestId('live-badge');
    expect(badge.textContent).toBe('RECONNECTING');
    expect(badge.dataset.state).toBe('reconnecting');
  });

  it('AudienceChip and RoomCountChip count with the eye, never the people glyph', () => {
    render(
      <>
        <AudienceChip count={2} />
        <RoomCountChip streaming={1} watching={0} />
        <YouChip />
      </>,
    );
    expect(screen.getByTestId('audience').textContent).toContain('2 watching');
    const room = screen.getByTestId('room-count');
    expect(room.textContent).toContain('1 streaming');
    expect(room.textContent).toContain('0 watching');
    expect(room.dataset.live).toBe('true');
    expect(screen.getByText('You')).toBeTruthy();
  });

  // UX review 2026-12-29: two people in a call read "0 streaming · 2 watching".
  it('RoomCountChip counts people in a call, not streams and viewers', () => {
    render(<RoomCountChip streaming={0} watching={2} inCall={2} />);
    expect(screen.getByTestId('room-count').textContent).toBe('2 in the call');
  });
});
