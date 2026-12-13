// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Annotation, Meta } from '../api/types.ts';
import { compactTime } from '../lib/format.ts';
import { useMetaStore } from '../state/metaStore.ts';
import { usePinStore } from '../state/pinStore.ts';

// TH8 / UD16: the one write path. A note is pinned to a moment by default,
// can be written unpinned, and the panel is absent where there is no store.

type NewNote = Omit<Annotation, 'id' | 'createdAtMs'>;
const createAnnotation = vi.fn<(a: NewNote) => Promise<Annotation>>();
const deleteAnnotation = vi.fn<(id: string) => Promise<void>>();
vi.mock('../api/client.ts', () => ({
  createAnnotation: (a: NewNote) => createAnnotation(a),
  deleteAnnotation: (id: string) => deleteAnnotation(id),
}));

const { AnnotationPanel } = await import('./Annotations.tsx');

const meta = (annotations: boolean): Meta => ({
  retentionDays: 30,
  rawFromMs: 0,
  scrapeIntervalMs: 5000,
  annotations,
  sql: true,
  resolve: false,
  streamIntervalMs: 1000,
  serverNowMs: 0,
});

const AT = Date.UTC(2026, 10, 4, 20, 23, 58);
const notes: Annotation[] = [
  { id: 'n1', createdAtMs: AT + 60_000, atMs: AT, text: 'switched to WiFi here' },
  { id: 'n2', createdAtMs: AT + 120_000, text: 'R30 regression' },
];

beforeEach(() => {
  useMetaStore.setState({ meta: meta(true) });
  createAnnotation.mockReset().mockResolvedValue({ id: 'n3', createdAtMs: 1, text: 'x' });
  deleteAnnotation.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  useMetaStore.setState({ meta: null });
  usePinStore.setState({ atMs: null });
});

const box = () => screen.getByRole('textbox', { name: 'Note text' });

describe('AnnotationPanel', () => {
  it('is absent where the deployment keeps no notes', () => {
    useMetaStore.setState({ meta: meta(false) });
    const { container } = render(<AnnotationPanel notes={notes} onChange={() => {}} />);
    expect(container.textContent).toBe('');
  });

  it('lists notes, marking one that is not pinned to a moment as written', () => {
    render(<AnnotationPanel notes={notes} onChange={() => {}} />);
    const items = within(screen.getByRole('region', { name: 'Notes' })).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText(compactTime(AT))).toBeTruthy();
    expect(within(items[0]).getByText('switched to WiFi here')).toBeTruthy();
    expect(within(items[1]).getByText(`${compactTime(AT + 120_000)} (written)`)).toBeTruthy();
  });

  it('says when there are no notes yet', () => {
    render(<AnnotationPanel notes={[]} onChange={() => {}} />);
    expect(screen.getByText('No notes yet.')).toBeTruthy();
  });

  it('adds a trimmed note pinned to the moment, then clears the box and reloads', async () => {
    const onChange = vi.fn();
    render(<AnnotationPanel sessionId="s1" atMs={AT} notes={[]} onChange={onChange} />);
    const add = screen.getByRole('button', { name: 'add' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.change(box(), { target: { value: '  keyframe storm  ' } });
    expect(add.disabled).toBe(false);
    expect(screen.getByLabelText(`pin to ${compactTime(AT)}`)).toBeTruthy();
    fireEvent.click(add);
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(createAnnotation).toHaveBeenCalledWith({ sessionId: 's1', broadcastKey: undefined, atMs: AT, text: 'keyframe storm' });
    expect((box() as HTMLInputElement).value).toBe('');
  });

  it('writes an unpinned note when the pin is unticked', async () => {
    const onChange = vi.fn();
    render(<AnnotationPanel broadcastKey="aaaaaaaaaaaa" atMs={AT} notes={[]} onChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(box(), { target: { value: 'general note' } });
    fireEvent.submit(box());
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(createAnnotation).toHaveBeenCalledWith({ sessionId: undefined, broadcastKey: 'aaaaaaaaaaaa', atMs: undefined, text: 'general note' });
  });

  it('offers no pin without a moment, and ignores a blank submit', () => {
    render(<AnnotationPanel notes={[]} onChange={() => {}} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.change(box(), { target: { value: '   ' } });
    fireEvent.submit(box());
    expect(createAnnotation).not.toHaveBeenCalled();
  });

  it('pins to the crosshair’s last position when following it', async () => {
    const pin = AT + 3_600_000;
    usePinStore.setState({ atMs: pin });
    render(<AnnotationPanel atMs={AT} followPin notes={[]} onChange={() => {}} />);
    expect(screen.getByLabelText(`pin to ${compactTime(pin)}`)).toBeTruthy();
    fireEvent.change(box(), { target: { value: 'here' } });
    fireEvent.submit(box());
    await waitFor(() => expect(createAnnotation).toHaveBeenCalledWith(expect.objectContaining({ atMs: pin })));
  });

  it('keeps the text and shows the error when saving fails', async () => {
    createAnnotation.mockRejectedValue(new Error('HTTP 507'));
    const onChange = vi.fn();
    render(<AnnotationPanel notes={[]} onChange={onChange} />);
    fireEvent.change(box(), { target: { value: 'lost?' } });
    fireEvent.submit(box());
    expect(await screen.findByText('HTTP 507')).toBeTruthy();
    expect((box() as HTMLInputElement).value).toBe('lost?');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('deletes a note and reloads, or says why it could not', async () => {
    const onChange = vi.fn();
    render(<AnnotationPanel notes={notes} onChange={onChange} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete this note' })[1]);
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(deleteAnnotation).toHaveBeenCalledWith('n2');

    deleteAnnotation.mockRejectedValue(new Error('HTTP 403'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete this note' })[0]);
    expect(await screen.findByText('HTTP 403')).toBeTruthy();
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
