// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { RoomsView } from './RoomsView.tsx';
import type { Room } from '../api/types.ts';
import { bodyOf, json, renderWithSession, stubSession } from '../testing/harness.tsx';

afterEach(cleanup);

const STATIC: Room = {
  name: 'tuhisroom',
  kind: 'static',
  code: 'TuhisRoom',
  displayName: "Tuhis' room",
  maxBroadcasts: 4,
  live: true,
  links: { join: 'https://gawk.example/#/room/TuhisRoom' },
  counts: { participants: 3, streaming: 1, watching: 2, attachments: 1 },
  homeHolder: 'gawk-server-0',
  key: '9c1d2e3f4a5b',
  createdAt: '2026-09-03T18:00:00Z',
  hasAttachSecret: true,
  managed: true,
};

const OPEN_KUBECTL: Room = {
  name: 'ourroom',
  kind: 'static',
  code: 'ourroom',
  live: false,
  counts: { participants: 0, streaming: 0, watching: 0, attachments: 0 },
  hasAttachSecret: false,
  managed: false,
};

const DYNAMIC: Room = {
  name: 'r7k3mx',
  kind: 'dynamic',
  code: 'R7K3MX',
  live: false,
  counts: { participants: 0, streaming: 0, watching: 0, attachments: 2 },
  homeHolder: 'gawk-server-1',
  key: '1a2b3c4d5e6f',
  createdAt: '2026-09-03T18:05:00Z',
  emptySince: '2026-09-03T18:30:00Z',
  hasAttachSecret: false,
  managed: false,
};

function mount(
  rooms: Room[],
  extra?: (path: string, init: RequestInit) => Response,
  initialFilter = '',
) {
  const session = stubSession((path, init) => {
    if (path === 'api/v1/rooms' && (init.method ?? 'GET') === 'GET') return json({ rooms });
    if (extra) return extra(path, init);
    return new Response(null, { status: 204 });
  });
  renderWithSession(<RoomsView initialFilter={initialFilter} refreshMs={0} />, session);
  return session;
}

function rowFor(code: string): HTMLElement {
  const cell = screen.getByText(code);
  const row = cell.closest('tr');
  if (!row) throw new Error(`no row for ${code}`);
  return row;
}

describe('the room list (docs/44 D20)', () => {
  it('renders both kinds with their gate, home and provenance', async () => {
    mount([STATIC, OPEN_KUBECTL, DYNAMIC]);
    expect(await screen.findByText('TuhisRoom')).toBeTruthy();
    const st = within(rowFor('TuhisRoom'));
    expect(st.getByText('static')).toBeTruthy();
    expect(st.getByText('attach secret')).toBeTruthy();
    expect(st.getByText('gawk-server-0')).toBeTruthy();
    expect(st.getByText('9c1d2e3f4a5b')).toBeTruthy();
    expect(st.getByRole('button', { name: 'Rotate secret' })).toBeTruthy();
    expect(st.getByRole('button', { name: 'Delete' })).toBeTruthy();

    // A kubectl-applied open room: marked, and offered "Add secret".
    const kc = within(rowFor('ourroom'));
    expect(kc.getByText('kubectl')).toBeTruthy();
    expect(kc.getByText('open')).toBeTruthy();
    expect(kc.getByText('not homed')).toBeTruthy();
    expect(kc.getByRole('button', { name: 'Add secret' })).toBeTruthy();

    // A dynamic room: no secret to rotate, "End room" instead of delete.
    const dy = within(rowFor('R7K3MX'));
    expect(dy.getByText('dynamic')).toBeTruthy();
    expect(dy.getByText('creator token')).toBeTruthy();
    expect(dy.getByText('(empty)')).toBeTruthy();
    expect(dy.queryByRole('button', { name: /secret/i })).toBeNull();
    expect(dy.getByRole('button', { name: 'End room' })).toBeTruthy();
  });

  it('pre-fills the filter from the route key, as a webhook deep link does', async () => {
    // `portalUrl` on a room event is `#/rooms?key=<roomKey>` — the HMAC'd
    // key, never the code — so a paged operator lands on that one row.
    mount([STATIC, DYNAMIC], undefined, '1a2b3c4d5e6f');
    expect(await screen.findByText('R7K3MX')).toBeTruthy();
    expect(screen.queryByText('TuhisRoom')).toBeNull();
    expect((screen.getByLabelText('Filter rooms') as HTMLInputElement).value).toBe('1a2b3c4d5e6f');
  });

  it('filters by code, display name or key as typed', async () => {
    mount([STATIC, DYNAMIC]);
    await screen.findByText('TuhisRoom');
    fireEvent.change(screen.getByLabelText('Filter rooms'), { target: { value: 'tuhis' } });
    expect(screen.getByText('TuhisRoom')).toBeTruthy();
    expect(screen.queryByText('R7K3MX')).toBeNull();
    fireEvent.change(screen.getByLabelText('Filter rooms'), { target: { value: 'nothing-here' } });
    expect(screen.getByText('No room matches the filter.')).toBeTruthy();
  });

  it('says rooms are not enabled when the API answers 404', async () => {
    // Without `-rooms` the route does not exist. That must read as "not
    // enabled", not as an empty list and not as a broken link.
    const session = stubSession(() =>
      json({ error: { code: 'not_found', message: 'no such endpoint' } }, 404),
    );
    renderWithSession(<RoomsView refreshMs={0} />, session);
    expect(await screen.findByText(/not enabled on this deployment/)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Create static room' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('shows the empty state', async () => {
    mount([]);
    expect(await screen.findByText(/No rooms\./)).toBeTruthy();
  });
});

describe('who is in a room (R49, docs/50 D10)', () => {
  const DETAIL: Room = {
    ...STATIC,
    attachments: [
      {
        broadcastId: 'ABC234',
        label: 'main pc',
        live: true,
        viewers: 3,
        links: { watch: 'https://gawk.example/#/view/ABC234' },
      },
      { broadcastId: 'DEF567', label: 'laptop', live: false, viewers: 0 },
    ],
    participants: [
      { id: 1, nickname: 'tuhis', clientKind: 'native', streaming: true, speaking: false },
      { id: 2, nickname: 'kaveri', clientKind: 'web-viewer', streaming: false, speaking: false },
    ],
  };

  it('shows the counts and a live mark, and says "not live" rather than zero', async () => {
    mount([STATIC, DYNAMIC]);
    await screen.findByText('TuhisRoom');
    const st = within(rowFor('TuhisRoom'));
    expect(st.getByText('live')).toBeTruthy();
    expect(st.getByText('(1 streaming)')).toBeTruthy();
    const dy = within(rowFor('R7K3MX'));
    expect(dy.getByText('not live')).toBeTruthy();
    expect(dy.getByText('2')).toBeTruthy(); // attachments, from the CR
  });

  it('expands a row into the roster and the attachments from GET /rooms/{name}', async () => {
    const session = mount([STATIC], (path) =>
      path === 'api/v1/rooms/tuhisroom' ? json(DETAIL) : json({}),
    );
    await screen.findByText('TuhisRoom');
    expect(session.calls.some((c) => c.path === 'api/v1/rooms/tuhisroom')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Show who is in TuhisRoom' }));

    expect(await screen.findByText('kaveri')).toBeTruthy();
    expect(screen.getByText('tuhis')).toBeTruthy();
    expect(screen.getByText('native app')).toBeTruthy();
    expect(screen.getByText('main pc')).toBeTruthy();
    expect(screen.getByText('away')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'ABC234' }).getAttribute('href')).toBe(
      'https://gawk.example/#/view/ABC234',
    );
    expect(screen.getByRole('link', { name: 'Join link' }).getAttribute('href')).toBe(
      'https://gawk.example/#/room/TuhisRoom',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Hide who is in TuhisRoom' }));
    expect(screen.queryByText('kaveri')).toBeNull();
  });

  it('says the roster is unknown for a room that is not live', async () => {
    mount([DYNAMIC], (path) =>
      path === 'api/v1/rooms/r7k3mx'
        ? json({
            ...DYNAMIC,
            attachments: [{ broadcastId: 'ABC234' }, { broadcastId: 'DEF567' }],
            participants: [],
          })
        : json({}),
    );
    await screen.findByText('R7K3MX');
    fireEvent.click(screen.getByRole('button', { name: 'Show who is in R7K3MX' }));
    expect(await screen.findByText(/who is in it is unknown/)).toBeTruthy();
    expect(screen.getAllByText('unknown').length).toBe(2);
  });
});

describe('creating a static room', () => {
  it('sends the form and reveals the one-time secret exactly once', async () => {
    const session = mount([], (path, init) =>
      path === 'api/v1/rooms' && init.method === 'POST'
        ? json({ room: { ...STATIC, live: false }, attachSecret: 'AttachSecretValue12345678' }, 201)
        : json({}),
    );
    await waitFor(() => expect(session.calls.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: 'Create static room' }));
    fireEvent.change(screen.getByLabelText(/^Code/), { target: { value: 'TuhisRoom' } });
    fireEvent.change(screen.getByLabelText(/Display name/), { target: { value: "Tuhis' room" } });
    fireEvent.change(screen.getByLabelText(/Max broadcasts/), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      expect(session.calls.some((c) => c.path === 'api/v1/rooms' && c.init.method === 'POST')).toBe(
        true,
      );
    });
    const post = session.calls.find((c) => c.path === 'api/v1/rooms' && c.init.method === 'POST');
    expect(bodyOf(post!)).toEqual({
      code: 'TuhisRoom',
      displayName: "Tuhis' room",
      maxBroadcasts: 4,
      withAttachSecret: true,
    });

    // The reveal: the secret, selectable, with the warning that it is shown once.
    const secret = (await screen.findByLabelText('Attach secret')) as HTMLInputElement;
    expect(secret.value).toBe('AttachSecretValue12345678');
    expect(secret.readOnly).toBe(true);
    expect(screen.getByText(/Shown once/)).toBeTruthy();

    // Dismissed, it is gone for good: nothing on the page carries it any more.
    fireEvent.click(screen.getByRole('button', { name: 'I have copied it' }));
    expect(screen.queryByText('AttachSecretValue12345678')).toBeNull();
    expect(screen.queryByLabelText('Attach secret')).toBeNull();
  });

  it('creates an open room with no secret and no reveal', async () => {
    const session = mount([], (path, init) =>
      path === 'api/v1/rooms' && init.method === 'POST'
        ? json({ room: OPEN_KUBECTL }, 201)
        : json({}),
    );
    await waitFor(() => expect(session.calls.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: 'Create static room' }));
    fireEvent.change(screen.getByLabelText(/^Code/), { target: { value: 'ourroom' } });
    fireEvent.click(screen.getByLabelText(/Require an attach secret/));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(session.calls.some((c) => c.init.method === 'POST')).toBe(true);
    });
    const post = session.calls.find((c) => c.init.method === 'POST');
    expect(bodyOf(post!)).toEqual({ code: 'ourroom', withAttachSecret: false });
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Create static room' })).toBeNull());
    expect(screen.queryByLabelText('Attach secret')).toBeNull();
  });

  it('refuses a six-character broadcast-alphabet code before the round trip (docs/44 D2)', async () => {
    const session = mount([]);
    await waitFor(() => expect(session.calls.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: 'Create static room' }));
    fireEvent.change(screen.getByLabelText(/^Code/), { target: { value: 'ABC234' } });
    expect(screen.getByText(/look like a dynamic room code/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(true);
    // Six characters outside the alphabet (a 0 and a 1) are fine.
    fireEvent.change(screen.getByLabelText(/^Code/), { target: { value: 'room01' } });
    expect(screen.queryByText(/look like a dynamic room code/)).toBeNull();
    expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(false);
    expect(session.calls.some((c) => c.init.method === 'POST')).toBe(false);
  });

  it('shows the server’s duplicate refusal in the form', async () => {
    const session = mount([STATIC], (path, init) =>
      path === 'api/v1/rooms' && init.method === 'POST'
        ? json({ error: { code: 'room_exists', message: 'a room with that code already exists' } }, 409)
        : json({}),
    );
    await screen.findByText('TuhisRoom');
    fireEvent.click(screen.getByRole('button', { name: 'Create static room' }));
    fireEvent.change(screen.getByLabelText(/^Code/), { target: { value: 'tuhisroom' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText(/already exists/)).toBeTruthy();
    expect(session.calls.filter((c) => c.init.method === 'POST').length).toBe(1);
    // The form stays open for a corrected code.
    expect(screen.getByRole('heading', { name: 'Create static room' })).toBeTruthy();
  });
});

describe('rotating an attach secret', () => {
  it('confirms first — the old secret dies the moment it is rotated', async () => {
    const session = mount([STATIC], (path, init) =>
      path.endsWith('/rotate-secret') && init.method === 'POST'
        ? json({ room: STATIC, attachSecret: 'RotatedSecretValue123456' })
        : json({}),
    );
    await screen.findByText('TuhisRoom');
    fireEvent.click(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Rotate secret' }));
    const dialog = await screen.findByRole('dialog');
    expect(session.calls.some((c) => c.path.endsWith('/rotate-secret'))).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(session.calls.some((c) => c.path.endsWith('/rotate-secret'))).toBe(false);

    fireEvent.click(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Rotate secret' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Rotate' }));
    await waitFor(() => {
      expect(
        session.calls.some(
          (c) => c.path === 'api/v1/rooms/tuhisroom/rotate-secret' && c.init.method === 'POST',
        ),
      ).toBe(true);
    });
    const secret = (await screen.findByLabelText('Attach secret')) as HTMLInputElement;
    expect(secret.value).toBe('RotatedSecretValue123456');
  });

  it('surfaces a refusal inside the dialog', async () => {
    mount([STATIC], (path) =>
      path.endsWith('/rotate-secret')
        ? json({ error: { code: 'room_not_static', message: 'only a static room has an attach secret' } }, 409)
        : json({}),
    );
    await screen.findByText('TuhisRoom');
    fireEvent.click(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Rotate secret' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Rotate' }));
    expect(await screen.findByText(/only a static room/)).toBeTruthy();
  });
});

describe('ending and deleting', () => {
  it('ends a dynamic room through /end after the confirm', async () => {
    const session = mount([DYNAMIC]);
    await screen.findByText('R7K3MX');
    fireEvent.click(within(rowFor('R7K3MX')).getByRole('button', { name: 'End room' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/close code 4007/)).toBeTruthy();
    expect(session.calls.some((c) => c.init.method === 'POST')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'End room' }));
    await waitFor(() => {
      expect(
        session.calls.some((c) => c.path === 'api/v1/rooms/r7k3mx/end' && c.init.method === 'POST'),
      ).toBe(true);
    });
    expect(session.calls.some((c) => c.init.method === 'DELETE')).toBe(false);
  });

  it('deletes a static room through DELETE after the confirm', async () => {
    const session = mount([STATIC]);
    await screen.findByText('TuhisRoom');
    fireEvent.click(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(
        session.calls.some((c) => c.path === 'api/v1/rooms/tuhisroom' && c.init.method === 'DELETE'),
      ).toBe(true);
    });
  });

  it('keeps a failed end visible rather than closing the dialog', async () => {
    mount([DYNAMIC], (path) =>
      path.endsWith('/end')
        ? json({ error: { code: 'not_found', message: 'no such room' } }, 404)
        : json({}),
    );
    await screen.findByText('R7K3MX');
    fireEvent.click(within(rowFor('R7K3MX')).getByRole('button', { name: 'End room' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'End room' }));
    expect(await screen.findByText('no such room')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

// R40 (docs/71 D11): a static room with an attach secret can be exempted from
// content screening; nothing else can, because an open or dynamic room would
// be an unscreened lane for anyone who found the link.
describe('the screening exemption', () => {
  function mountScreening(rooms: Room[], extra?: (path: string, init: RequestInit) => Response) {
    const session = stubSession((path, init) => {
      if (path === 'api/v1/rooms' && (init.method ?? 'GET') === 'GET') return json({ rooms });
      if (extra) return extra(path, init);
      return json({});
    });
    renderWithSession(<RoomsView screening refreshMs={0} />, session);
    return session;
  }

  it('has no screening column while screening is off', async () => {
    mount([STATIC]);
    await screen.findByText('TuhisRoom');
    expect(screen.queryByRole('columnheader', { name: 'Screening' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Exempt…' })).toBeNull();
  });

  it('offers the toggle only on a static room with an attach secret', async () => {
    mountScreening([STATIC, OPEN_KUBECTL, DYNAMIC]);
    await screen.findByText('TuhisRoom');
    expect(screen.getByRole('columnheader', { name: 'Screening' })).toBeTruthy();
    expect(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Exempt…' })).toBeTruthy();
    for (const code of ['ourroom', 'R7K3MX']) {
      expect(within(rowFor(code)).getByText('screened')).toBeTruthy();
      expect(within(rowFor(code)).queryByRole('button', { name: 'Exempt…' })).toBeNull();
    }
  });

  it('exempts after a confirm that names the trade-off', async () => {
    const session = mountScreening([STATIC], (path, init) =>
      path === 'api/v1/rooms/tuhisroom' && init.method === 'PATCH'
        ? json({ ...STATIC, screening: 'exempt' })
        : json({}),
    );
    await screen.findByText('TuhisRoom');
    fireEvent.click(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Exempt…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Exempt TuhisRoom from screening' });
    expect(within(dialog).getByText(/can then stream unscreened/)).toBeTruthy();
    expect(session.calls.some((c) => c.init.method === 'PATCH')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Exempt' }));
    await waitFor(() => {
      expect(session.calls.some((c) => c.init.method === 'PATCH')).toBe(true);
    });
    const patch = session.calls.find((c) => c.init.method === 'PATCH');
    expect(patch!.path).toBe('api/v1/rooms/tuhisroom');
    expect(bodyOf(patch!)).toEqual({ screening: 'exempt' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows an exempt room as such and screens it again', async () => {
    const session = mountScreening([{ ...STATIC, screening: 'exempt' }], (_path, init) =>
      init.method === 'PATCH' ? json(STATIC) : json({}),
    );
    await screen.findByText('TuhisRoom');
    expect(within(rowFor('TuhisRoom')).getByText('exempt')).toBeTruthy();
    fireEvent.click(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Screen again' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Screen again' }));
    await waitFor(() => {
      expect(session.calls.some((c) => c.init.method === 'PATCH')).toBe(true);
    });
    expect(bodyOf(session.calls.find((c) => c.init.method === 'PATCH')!)).toEqual({ screening: '' });
  });

  it('explains the server’s refusal inside the dialog', async () => {
    mountScreening([STATIC], (_path, init) =>
      init.method === 'PATCH'
        ? json({ error: { code: 'screening_not_allowed', message: 'room has no attach secret' } }, 400)
        : json({}),
    );
    await screen.findByText('TuhisRoom');
    fireEvent.click(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Exempt…' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Exempt' }));
    expect(
      await within(dialog).findByText('Only a static room with an attach secret can be exempt from screening.'),
    ).toBeTruthy();
  });
});

describe('room voice (R79, docs/80 D13, D14)', () => {
  it('shows each room’s mapping and offers the edit on static rooms only', async () => {
    mount([
      { ...STATIC, mumble: { channel: 'Friends/Gaming' } },
      { ...OPEN_KUBECTL, mumble: {} },
      { ...DYNAMIC, mumble: { temporary: true } },
    ]);
    await screen.findByText('TuhisRoom');
    expect(screen.getByRole('columnheader', { name: 'Voice' })).toBeTruthy();
    expect(within(rowFor('TuhisRoom')).getByText('Friends/Gaming')).toBeTruthy();
    expect(within(rowFor('ourroom')).getByText('root channel')).toBeTruthy();
    const dy = within(rowFor('R7K3MX'));
    expect(dy.getByText('temporary channel')).toBeTruthy();
    expect(dy.queryByRole('button', { name: 'Voice and cameras…' })).toBeNull();
    expect(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Voice and cameras…' })).toBeTruthy();
  });

  it('says "off" for a room without voice', async () => {
    mount([STATIC]);
    await screen.findByText('TuhisRoom');
    // Voice and, since R89, cameras: both off.
    expect(within(rowFor('TuhisRoom')).getAllByText('off').length).toBe(2);
  });

  it('creates a room with a voice channel', async () => {
    const session = mount([], (path, init) =>
      path === 'api/v1/rooms' && init.method === 'POST' ? json({ room: OPEN_KUBECTL }, 201) : json({}),
    );
    await waitFor(() => expect(session.calls.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: 'Create static room' }));
    fireEvent.change(screen.getByLabelText(/^Code/), { target: { value: 'friends' } });
    // The path field appears only with voice on.
    expect(screen.queryByLabelText(/^Channel path/)).toBeNull();
    fireEvent.click(screen.getByLabelText('Voice (Mumble channel)'));
    fireEvent.change(screen.getByLabelText(/^Channel path/), { target: { value: ' Friends/Gaming ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(session.calls.some((c) => c.init.method === 'POST')).toBe(true));
    expect(bodyOf(session.calls.find((c) => c.init.method === 'POST')!)).toEqual({
      code: 'friends',
      withAttachSecret: true,
      mumble: { channel: 'Friends/Gaming' },
    });
  });

  it('creates a room on the root channel with an empty path, and none without voice', async () => {
    const session = mount([], (path, init) =>
      path === 'api/v1/rooms' && init.method === 'POST' ? json({ room: OPEN_KUBECTL }, 201) : json({}),
    );
    await waitFor(() => expect(session.calls.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: 'Create static room' }));
    fireEvent.change(screen.getByLabelText(/^Code/), { target: { value: 'lobby' } });
    fireEvent.click(screen.getByLabelText('Voice (Mumble channel)'));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(session.calls.some((c) => c.init.method === 'POST')).toBe(true));
    expect(bodyOf(session.calls.find((c) => c.init.method === 'POST')!)).toEqual({
      code: 'lobby',
      withAttachSecret: true,
      mumble: {},
    });
  });

  it('sets a static room’s channel from the row', async () => {
    const session = mount([STATIC], (path, init) =>
      path === 'api/v1/rooms/tuhisroom/voice' && init.method === 'PUT'
        ? json({ ...STATIC, mumble: { channel: 'Raid' } })
        : json({}),
    );
    await screen.findByText('TuhisRoom');
    fireEvent.click(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Voice and cameras…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Voice and cameras for TuhisRoom' });
    fireEvent.click(within(dialog).getByLabelText('Voice (Mumble channel)'));
    fireEvent.change(within(dialog).getByLabelText(/^Channel path/), { target: { value: 'Raid' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(session.calls.some((c) => c.init.method === 'PUT')).toBe(true));
    const put = session.calls.find((c) => c.init.method === 'PUT')!;
    expect(put.path).toBe('api/v1/rooms/tuhisroom/voice');
    expect(bodyOf(put)).toEqual({ mumble: { channel: 'Raid' } });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('turns a room’s voice off, pre-filled from its mapping', async () => {
    const session = mount([{ ...STATIC, mumble: { channel: 'Friends/Gaming' } }], (_path, init) =>
      init.method === 'PUT' ? json(STATIC) : json({}),
    );
    await screen.findByText('TuhisRoom');
    fireEvent.click(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Voice and cameras…' }));
    const dialog = await screen.findByRole('dialog');
    const path = within(dialog).getByLabelText(/^Channel path/) as HTMLInputElement;
    expect(path.value).toBe('Friends/Gaming');
    fireEvent.click(within(dialog).getByLabelText('Voice (Mumble channel)'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(session.calls.some((c) => c.init.method === 'PUT')).toBe(true));
    expect(bodyOf(session.calls.find((c) => c.init.method === 'PUT')!)).toEqual({ mumble: null });
  });

  it('keeps the dialog open with the server’s refusal, and cancels without a write', async () => {
    const session = mount([STATIC], (_path, init) =>
      init.method === 'PUT'
        ? json({ error: { code: 'bad_request', message: 'mumble.channel has a control character' } }, 400)
        : json({}),
    );
    await screen.findByText('TuhisRoom');
    fireEvent.click(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Voice and cameras…' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText('Voice (Mumble channel)'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/control character/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(session.calls.filter((c) => c.init.method === 'PUT').length).toBe(1);

    // Reopened, then cancelled: nothing is sent.
    fireEvent.click(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Voice and cameras…' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(session.calls.filter((c) => c.init.method === 'PUT').length).toBe(1);
  });
  // R89 (docs/93 D25): the room's camera setting, beside its voice.
  it('shows which rooms have cameras', async () => {
    mount([{ ...STATIC, cameras: true }, OPEN_KUBECTL, { ...DYNAMIC, cameras: true }]);
    await screen.findByText('TuhisRoom');
    expect(screen.getByRole('columnheader', { name: 'Cameras' })).toBeTruthy();
    expect(within(rowFor('TuhisRoom')).getByText('on')).toBeTruthy();
    expect(within(rowFor('ourroom')).queryByText('on')).toBeNull();
    // A dynamic room's setting is shown and never edited.
    const dy = within(rowFor('R7K3MX'));
    expect(dy.getByText('on')).toBeTruthy();
    expect(dy.queryByRole('button', { name: 'Voice and cameras…' })).toBeNull();
  });

  // R97 (docs/100 §7): a room that asks is shown with how many wait; the
  // portal never switches it.
  it('shows which rooms ask before people join', async () => {
    mount([
      { ...STATIC, cameras: true, askToJoin: true, counts: { ...STATIC.counts, knocks: 2 } },
      { ...DYNAMIC, cameras: true },
    ]);
    await screen.findByText('TuhisRoom');
    const st = within(rowFor('TuhisRoom'));
    expect(st.getByText('asks')).toBeTruthy();
    expect(st.getByText(/2 waiting/)).toBeTruthy();
    expect(within(rowFor('R7K3MX')).queryByText('asks')).toBeNull();
  });

  it('creates a room with cameras only when the box is ticked', async () => {
    const session = mount([], (path, init) =>
      path === 'api/v1/rooms' && init.method === 'POST' ? json({ room: OPEN_KUBECTL }, 201) : json({}),
    );
    await waitFor(() => expect(session.calls.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: 'Create static room' }));
    fireEvent.change(screen.getByLabelText(/^Code/), { target: { value: 'faces' } });
    const box = screen.getByLabelText('Cameras') as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(session.calls.some((c) => c.init.method === 'POST')).toBe(true));
    expect(bodyOf(session.calls.find((c) => c.init.method === 'POST')!)).toEqual({
      code: 'faces',
      withAttachSecret: true,
      cameras: true,
    });
  });

  it('switches a static room’s cameras on from the row, leaving its voice alone', async () => {
    const session = mount([{ ...STATIC, mumble: { channel: 'Friends/Gaming' } }], (_path, init) =>
      init.method === 'PUT' ? json({ ...STATIC, cameras: true }) : json({}),
    );
    await screen.findByText('TuhisRoom');
    fireEvent.click(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Voice and cameras…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Voice and cameras for TuhisRoom' });
    fireEvent.click(within(dialog).getByLabelText('Cameras'));
    // Switching on ends nothing, so it warns of nothing.
    expect(within(dialog).queryByRole('alert')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const puts = session.calls.filter((c) => c.init.method === 'PUT');
    expect(puts.map((c) => c.path)).toEqual(['api/v1/rooms/tuhisroom/cameras']);
    expect(bodyOf(puts[0])).toEqual({ cameras: true });
  });

  it('warns before switching cameras off, and sends only that', async () => {
    const session = mount([{ ...STATIC, cameras: true }], (_path, init) =>
      init.method === 'PUT' ? json(STATIC) : json({}),
    );
    await screen.findByText('TuhisRoom');
    fireEvent.click(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Voice and cameras…' }));
    const dialog = await screen.findByRole('dialog');
    const box = within(dialog).getByLabelText('Cameras') as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(within(dialog).getByRole('alert').textContent).toMatch(/ends every camera/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(session.calls.some((c) => c.init.method === 'PUT')).toBe(true));
    const puts = session.calls.filter((c) => c.init.method === 'PUT');
    expect(puts.map((c) => c.path)).toEqual(['api/v1/rooms/tuhisroom/cameras']);
    expect(bodyOf(puts[0])).toEqual({ cameras: false });
  });

  it('saves nothing when neither voice nor cameras changed', async () => {
    const session = mount([{ ...STATIC, cameras: true, mumble: { channel: 'Raid' } }]);
    await screen.findByText('TuhisRoom');
    fireEvent.click(within(rowFor('TuhisRoom')).getByRole('button', { name: 'Voice and cameras…' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(session.calls.filter((c) => c.init.method === 'PUT').length).toBe(0);
  });
});

describe('refreshing itself (R103, docs/106 OD4)', () => {
  const REFRESH = 20;

  /** Mounts with a short interval; `passes` waits until n more list reads happened. */
  function mountRefreshing(rooms: () => Room[], extra?: (path: string, init: RequestInit) => Response) {
    const session = stubSession((path, init) => {
      const method = init.method ?? 'GET';
      if (path === 'api/v1/rooms' && method === 'GET') return json({ rooms: rooms() });
      return extra ? extra(path, init) : new Response(null, { status: 204 });
    });
    renderWithSession(<RoomsView refreshMs={REFRESH} />, session);
    const reads = () =>
      session.calls.filter((c) => c.path === 'api/v1/rooms' && (c.init.method ?? 'GET') === 'GET').length;
    return async function passes(n: number) {
      const from = reads();
      await waitFor(() => expect(reads()).toBeGreaterThanOrEqual(from + n), { timeout: 5000 });
    };
  }

  it('shows a room that opened since, and keeps a typed filter', async () => {
    let rooms = [STATIC];
    const passes = mountRefreshing(() => rooms);
    await screen.findByText(STATIC.code);
    fireEvent.change(screen.getByLabelText('Filter rooms'), { target: { value: DYNAMIC.code } });
    expect(screen.queryByText(STATIC.code)).toBeNull();
    rooms = [STATIC, DYNAMIC];
    expect(await screen.findByText(DYNAMIC.code)).toBeTruthy();
    await passes(3);
    expect((screen.getByLabelText('Filter rooms') as HTMLInputElement).value).toBe(DYNAMIC.code);
    expect(screen.queryByText(STATIC.code)).toBeNull();
  });

  it.each([
    ['voice and cameras', () => fireEvent.click(screen.getByText('Voice and cameras…'))],
    ['rotate', () => fireEvent.click(screen.getByText(/Rotate secret|Add secret/))],
    ['delete', () => fireEvent.click(screen.getByText('Delete'))],
  ])('keeps the %s dialog open', async (_name, open) => {
    const passes = mountRefreshing(() => [STATIC]);
    await screen.findByText(STATIC.code);
    open();
    const dialog = screen.getByRole('dialog');
    await passes(3);
    expect(screen.getByRole('dialog')).toBe(dialog);
  });

  it('keeps what was typed into the create form', async () => {
    const passes = mountRefreshing(() => [STATIC]);
    await screen.findByText(STATIC.code);
    fireEvent.click(screen.getByRole('button', { name: 'Create static room' }));
    fireEvent.change(screen.getByLabelText(/^Code/), { target: { value: 'half-typed' } });
    await passes(3);
    expect((screen.getByLabelText(/^Code/) as HTMLInputElement).value).toBe('half-typed');
  });

  it('keeps the one-time secret on screen', async () => {
    const passes = mountRefreshing(
      () => [STATIC],
      () => json({ room: STATIC, attachSecret: 'only-once-secret' }),
    );
    await screen.findByText(STATIC.code);
    fireEvent.click(screen.getByText(/Rotate secret|Add secret/));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Rotate' }));
    expect(await screen.findByLabelText('Attach secret')).toBeTruthy();
    await passes(3);
    expect((screen.getByLabelText('Attach secret') as HTMLInputElement).value).toBe('only-once-secret');
  });

  it('refreshes the expanded roster, and keeps the last one when a refresh fails', async () => {
    let answer = () => json({ ...STATIC, live: true, attachments: [], participants: [person(1, 'Alice')] });
    mountRefreshing(() => [STATIC], () => answer());
    await screen.findByText(STATIC.code);
    fireEvent.click(screen.getByLabelText(new RegExp(`who is in ${STATIC.code}`)));
    expect(await screen.findByText('Alice')).toBeTruthy();
    answer = () => json({ ...STATIC, live: true, attachments: [], participants: [person(1, 'Alice'), person(2, 'Otso')] });
    expect(await screen.findByText('Otso')).toBeTruthy();
    answer = () => json({ error: { code: 'internal', message: 'the roster broke' } }, 500);
    expect(await screen.findByText(/the roster broke/)).toBeTruthy();
    expect(screen.getByText('Otso')).toBeTruthy();
  });

  function person(id: number, nickname: string) {
    return { id, nickname, clientKind: 'native', streaming: false, speaking: false };
  }
});
