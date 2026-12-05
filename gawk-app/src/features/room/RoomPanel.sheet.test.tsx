// @vitest-environment jsdom
//
// Mobile review F7: on a phone the People panel is a bottom sheet that
// behaves like one, with a grabber that a pull down closes and a pull up
// raises to its tall position.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RoomPanel } from './RoomPanel';
import type { RoomState } from '../../transport/wire';

afterEach(cleanup);

const snapshot = {
  displayName: '',
  yourId: 1,
  caps: 0,
  flags: 0,
  attachments: [],
  participants: [],
  key: new Uint8Array(0),
} as unknown as RoomState;

function renderSheet(onClose = vi.fn()) {
  render(
    <RoomPanel
      snapshot={snapshot}
      nickname="sam"
      onClose={onClose}
      onDetach={() => {}}
      onSetNickname={() => {}}
      onEndRoom={() => {}}
      confirmingEnd={false}
      onConfirmingEndChange={() => {}}
      ownBroadcastId={null}
      onStartStreaming={() => {}}
      desktopAction={null}
      sheet
    />,
  );
  return onClose;
}

const drag = (el: Element, dy: number) => {
  fireEvent.pointerDown(el, { pointerId: 1, button: 0, clientY: 300 });
  fireEvent.pointerMove(el, { pointerId: 1, clientY: 300 + dy });
  fireEvent.pointerUp(el, { pointerId: 1, clientY: 300 + dy });
};

describe('the People sheet on a phone', () => {
  it('closes on a pull down of its grabber', () => {
    const onClose = renderSheet();
    drag(screen.getByTestId('sheet-grabber'), 120);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('rises to its tall position on a pull up, and a tap lowers it', () => {
    renderSheet();
    const panel = screen.getByTestId('room-panel');
    expect(panel.getAttribute('data-expanded')).toBe('false');
    drag(screen.getByTestId('sheet-grabber'), -80);
    expect(panel.getAttribute('data-expanded')).toBe('true');
    drag(screen.getByTestId('sheet-grabber'), 0);
    expect(panel.getAttribute('data-expanded')).toBe('false');
  });

  it('has no grabber as a side panel', () => {
    render(
      <RoomPanel
        snapshot={snapshot}
        nickname="sam"
        onClose={() => {}}
        onDetach={() => {}}
        onSetNickname={() => {}}
        onEndRoom={() => {}}
        confirmingEnd={false}
        onConfirmingEndChange={() => {}}
        ownBroadcastId={null}
        onStartStreaming={null}
        desktopAction={null}
      />,
    );
    expect(screen.queryByTestId('sheet-grabber')).toBeNull();
  });
});
