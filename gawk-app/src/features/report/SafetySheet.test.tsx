// @vitest-environment jsdom
// R100 (docs/103 §5.4, §5.6, D22): the Report sheet and the Block
// confirmation, with the copy the doc fixes.
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SafetySheet, REPORT_TIMEOUT_MS, type SafetyTarget } from './SafetySheet';
import { useBlockStore } from './blockStore';
import { REPORT_CATEGORY_HARASSMENT } from '../../transport/wire';

const SERVER = 'https://relay.test:4433';
const HOST = 'relay.test:4433';
const PERSON: SafetyTarget = {
  kind: 'person',
  name: 'Otso',
  broadcastIds: ['AB2CD3', 'CAM234'],
  room: 'TuhisRoom',
  participantId: 5,
  voiceSession: 41,
};
const STREAM: SafetyTarget = { kind: 'stream', name: 'Stream AB2CD3', broadcastIds: ['AB2CD3'] };

beforeEach(() => {
  localStorage.clear();
  useBlockStore.getState().reload();
  window.__GAWK_CONFIG__ = { operatorContact: 'info@tuhismedia.fi' };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete window.__GAWK_CONFIG__;
});

function sheet(target: SafetyTarget, send?: (c: number, n: string) => Promise<boolean>, mode: 'report' | 'block' = 'report') {
  const onClose = vi.fn();
  render(<SafetySheet mode={mode} target={target} server={SERVER} host={HOST} send={send} onClose={onClose} />);
  return onClose;
}

describe('the Report sheet', () => {
  it('names the person, offers six categories and a note counted to 280, and says where it goes', () => {
    sheet(PERSON, vi.fn());
    expect(screen.getByRole('heading').textContent).toBe('Report Otso');
    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => r.parentElement!.textContent)).toEqual([
      'Sexual content',
      'Violence or gore',
      'Harassment or hate',
      'Spam or scam',
      'Illegal content or child safety',
      'Something else',
    ]);
    expect(screen.getByText('The operator of relay.test:4433 reviews reports.')).toBeTruthy();
    // Send waits for a category.
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    const note = screen.getByLabelText(/Add a note \(optional\)/);
    fireEvent.change(note, { target: { value: 'hello' } });
    expect(screen.getByTestId('note-count').textContent).toBe('5/280');
    fireEvent.change(note, { target: { value: 'x'.repeat(300) } });
    expect((note as HTMLTextAreaElement).value).toHaveLength(280);
    expect(screen.getByTestId('note-count').textContent).toBe('280/280');
    // The deployment's contact at the foot.
    expect(screen.getByTestId('operator-contact').textContent).toBe('Contact: info@tuhismedia.fi');
    expect(screen.getByRole('link', { name: 'info@tuhismedia.fi' }).getAttribute('href')).toBe('mailto:info@tuhismedia.fi');
  });

  it('titles a stream "Report this stream"', () => {
    sheet(STREAM, vi.fn());
    expect(screen.getByRole('heading').textContent).toBe('Report this stream');
  });

  it('tells a native Mumble user apart', () => {
    sheet({ kind: 'voiceUser', name: 'mumbler', broadcastIds: [], room: 'r', voiceSession: 77 }, vi.fn());
    expect(screen.getByText('mumbler is on the voice server, not in gawk. The operator handles this in Mumble.')).toBeTruthy();
  });

  it('sends the category and note, thanks, and offers Block, whose confirmation blocks', async () => {
    const send = vi.fn(() => Promise.resolve(true));
    const onClose = sheet(PERSON, send);
    fireEvent.click(screen.getByLabelText('Harassment or hate'));
    fireEvent.change(screen.getByLabelText(/Add a note/), { target: { value: '  rude  ' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    expect(send).toHaveBeenCalledWith(REPORT_CATEGORY_HARASSMENT, 'rude');
    expect(screen.getByText('Thanks. The operator of relay.test:4433 will review this.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Block Otso' }));
    expect(screen.getByRole('heading').textContent).toBe('Block Otso?');
    expect(screen.getByText("You won't see or hear Otso in rooms on relay.test:4433. They aren't told.")).toBeTruthy();
    expect(screen.getByText(/A block covers the streams and person you saw\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Block' }));
    const [e] = useBlockStore.getState().entries;
    expect(e).toMatchObject({
      server: SERVER,
      kind: 'person',
      broadcastIds: ['AB2CD3', 'CAM234'],
      room: 'tuhisroom',
      participantId: 5,
      voiceSession: 41,
      nickname: 'Otso',
    });
    expect(onClose).toHaveBeenCalled();
  });

  // main.tsx renders StrictMode, which runs the mount effect's cleanup once
  // before the real mount: the ack must still reach the sheet.
  it('thanks under StrictMode too', async () => {
    const send = vi.fn(() => Promise.resolve(true));
    render(
      <StrictMode>
        <SafetySheet mode="report" target={PERSON} server={SERVER} host={HOST} send={send} onClose={vi.fn()} />
      </StrictMode>,
    );
    fireEvent.click(screen.getByLabelText('Harassment or hate'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    expect(screen.getByText('Thanks. The operator of relay.test:4433 will review this.')).toBeTruthy();
  });

  it('says it couldn’t be sent, with the contact, when no ack comes in 10 s', async () => {
    vi.useFakeTimers();
    sheet(PERSON, () => new Promise<boolean>(() => {}));
    fireEvent.click(screen.getByLabelText('Spam or scam'));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REPORT_TIMEOUT_MS - 1);
    });
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByRole('alert').textContent).toBe(
      "This report couldn't be sent. Try again, or write to info@tuhismedia.fi.",
    );
    // Try again returns to the form with the choice kept.
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect((screen.getByLabelText('Spam or scam') as HTMLInputElement).checked).toBe(true);
  });

  it('a refused report fails at once, and without a contact the line has none', async () => {
    delete window.__GAWK_CONFIG__;
    sheet(PERSON, () => Promise.resolve(false));
    fireEvent.click(screen.getByLabelText('Something else'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    expect(screen.getByRole('alert').textContent).toBe("This report couldn't be sent. Try again.");
    expect(screen.queryByTestId('operator-contact')).toBeNull();
  });
});

describe('the Block confirmation', () => {
  it('blocks a stream by its ID, and Cancel blocks nothing', () => {
    const onClose = sheet(STREAM, undefined, 'block');
    expect(screen.getByRole('heading').textContent).toBe('Block Stream AB2CD3?');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(useBlockStore.getState().entries).toEqual([]);
    cleanup();
    sheet(STREAM, undefined, 'block');
    fireEvent.click(screen.getByRole('button', { name: 'Block' }));
    expect(useBlockStore.getState().entries[0]).toMatchObject({ kind: 'stream', broadcastIds: ['AB2CD3'], server: SERVER });
  });
});
