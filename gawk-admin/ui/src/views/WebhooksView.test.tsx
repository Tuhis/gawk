// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { WebhooksView } from './WebhooksView.tsx';
import type { Webhook } from '../api/types.ts';
import { bodyOf, json, renderWithSession, stubSession } from '../testing/harness.tsx';

afterEach(cleanup);

const FROM_CONFIG: Webhook = {
  name: 'ntfy-oncall',
  url: 'https://ntfy.example/gawk',
  enabled: true,
  source: 'config',
};

const FROM_PORTAL: Webhook = {
  id: 'e2b0f6f0-0000-4000-8000-000000000001',
  name: 'discord',
  url: 'https://discord.example/hook',
  enabled: true,
  source: 'ui',
};

function mount(webhooks: Webhook[], extra?: (path: string, init: RequestInit) => Response) {
  const session = stubSession((path, init) => {
    if (path === 'api/v1/webhooks' && (init.method ?? 'GET') === 'GET')
      return json({ webhooks });
    if (extra) return extra(path, init);
    return json({ ok: true, status: 200 });
  });
  renderWithSession(<WebhooksView />, session);
  return session;
}

function rowFor(name: string): HTMLElement {
  const cell = screen.getByText(name);
  const row = cell.closest('tr');
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

describe('the merged list (§4.10, D9)', () => {
  it('renders both sources with their provenance visible', async () => {
    mount([FROM_CONFIG, FROM_PORTAL]);
    expect(await screen.findByText('ntfy-oncall')).toBeTruthy();
    expect(within(rowFor('ntfy-oncall')).getByText('from config')).toBeTruthy();
    expect(within(rowFor('discord')).getByText('portal')).toBeTruthy();
  });

  it('locks a config-sourced row: no edit, no delete', async () => {
    mount([FROM_CONFIG, FROM_PORTAL]);
    await screen.findByText('ntfy-oncall');
    const locked = within(rowFor('ntfy-oncall'));
    expect((locked.getByRole('button', { name: 'Edit' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((locked.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    // The reason is on the control, not buried in a doc: the secret lives in a
    // Kubernetes Secret and the portal does not own this row.
    expect(locked.getByRole('button', { name: 'Edit' }).getAttribute('title')).toMatch(
      /chart values/i,
    );
  });

  it('leaves a portal-created row fully editable', async () => {
    mount([FROM_CONFIG, FROM_PORTAL]);
    await screen.findByText('discord');
    const editable = within(rowFor('discord'));
    expect((editable.getByRole('button', { name: 'Edit' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect((editable.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('never displays an existing secret, for either source', async () => {
    mount([FROM_CONFIG, FROM_PORTAL]);
    await screen.findByText('discord');
    fireEvent.click(within(rowFor('discord')).getByRole('button', { name: 'Edit' }));
    const secret = screen.getByLabelText(/Signing secret/) as HTMLInputElement;
    // The API returns no secret (§4.7), so there is nothing to prefill — and
    // the field is a password field, not a text one.
    expect(secret.value).toBe('');
    expect(secret.type).toBe('password');
  });
});

describe('test-send (§4.10)', () => {
  it('works for a config-sourced webhook', async () => {
    const session = mount([FROM_CONFIG, FROM_PORTAL]);
    await screen.findByText('ntfy-oncall');
    fireEvent.click(within(rowFor('ntfy-oncall')).getByRole('button', { name: 'Send test' }));

    await waitFor(() => {
      expect(
        session.calls.some((c) => c.path === 'api/v1/webhooks/ntfy-oncall/test'),
      ).toBe(true);
    });
    expect(await within(rowFor('ntfy-oncall')).findByText(/delivered/)).toBeTruthy();
  });

  it('works for a portal-created webhook', async () => {
    const session = mount([FROM_CONFIG, FROM_PORTAL]);
    await screen.findByText('discord');
    fireEvent.click(within(rowFor('discord')).getByRole('button', { name: 'Send test' }));
    await waitFor(() => {
      expect(session.calls.some((c) => c.path === 'api/v1/webhooks/discord/test')).toBe(true);
    });
  });

  it('shows a failed delivery rather than swallowing it', async () => {
    mount([FROM_CONFIG], (path) =>
      path.endsWith('/test')
        ? json({ ok: false, status: 502, error: 'connection refused' })
        : json({}),
    );
    await screen.findByText('ntfy-oncall');
    fireEvent.click(screen.getByRole('button', { name: 'Send test' }));
    expect(await screen.findByText(/failed: connection refused/)).toBeTruthy();
  });
});

describe('CRUD on portal-created webhooks (§4.7)', () => {
  it('creates one with a generated whsec_ secret, shown exactly once (docs/52 D5)', async () => {
    const session = mount([]);
    await waitFor(() => expect(session.calls.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: 'Add webhook' }));
    // The create form arrives with a Standard Webhooks secret already
    // generated and VISIBLE: this is the one moment the operator can copy it
    // into the receiver, so it is a text field, not a password field.
    const secretField = screen.getByLabelText(/Signing secret/) as HTMLInputElement;
    expect(secretField.type).toBe('text');
    const generated = secretField.value;
    expect(generated).toMatch(/^whsec_[A-Za-z0-9+/]{32}$/);
    // 24 random bytes: base64 of that is 32 characters with no padding.
    expect(atob(generated.slice('whsec_'.length)).length).toBe(24);

    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'pager' } });
    fireEvent.change(screen.getByLabelText('URL'), {
      target: { value: 'https://pager.example/hook' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(
        session.calls.some((c) => c.path === 'api/v1/webhooks' && c.init.method === 'POST'),
      ).toBe(true);
    });
    const post = session.calls.find(
      (c) => c.path === 'api/v1/webhooks' && c.init.method === 'POST',
    );
    expect(bodyOf(post!)).toEqual({
      name: 'pager',
      url: 'https://pager.example/hook',
      enabled: true,
      secret: generated,
      events: null,
    });
    // Exactly once: the form is gone after the save, and nothing on the page
    // shows the secret again.
    await waitFor(() => expect(screen.queryByLabelText(/Signing secret/)).toBeNull());
    expect(document.body.textContent).not.toContain(generated);
  });

  it('lets the operator replace the generated secret with their own', async () => {
    const session = mount([]);
    await waitFor(() => expect(session.calls.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: 'Add webhook' }));
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'pager' } });
    fireEvent.change(screen.getByLabelText('URL'), {
      target: { value: 'https://pager.example/hook' },
    });
    fireEvent.change(screen.getByLabelText(/Signing secret/), { target: { value: 'czNjcmV0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(
        session.calls.some((c) => c.path === 'api/v1/webhooks' && c.init.method === 'POST'),
      ).toBe(true);
    });
    const post = session.calls.find(
      (c) => c.path === 'api/v1/webhooks' && c.init.method === 'POST',
    );
    expect((bodyOf(post!) as { secret?: string }).secret).toBe('czNjcmV0');
  });

  it('generates a different secret for every create form', async () => {
    const session = mount([]);
    await waitFor(() => expect(session.calls.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: 'Add webhook' }));
    const first = (screen.getByLabelText(/Signing secret/) as HTMLInputElement).value;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add webhook' }));
    const second = (screen.getByLabelText(/Signing secret/) as HTMLInputElement).value;
    expect(second).not.toBe(first);
  });

  it('omits the secret on edit when the field is left blank, so it is kept', async () => {
    const session = mount([FROM_PORTAL], (_path, init) =>
      init.method === 'PUT' ? json({ ...FROM_PORTAL, url: 'https://new.example' }) : json({}),
    );
    await screen.findByText('discord');
    fireEvent.click(within(rowFor('discord')).getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('URL'), {
      target: { value: 'https://new.example' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(session.calls.some((c) => c.init.method === 'PUT')).toBe(true);
    });
    const put = session.calls.find((c) => c.init.method === 'PUT');
    expect(put!.path).toBe(`api/v1/webhooks/${FROM_PORTAL.id}`);
    expect(bodyOf(put!)).toEqual({
      name: 'discord',
      url: 'https://new.example',
      enabled: true,
      // Always sent: an update replaces the filter (docs/50 D8).
      events: null,
    });
  });

  it('does NOT delete on the row tap alone — the dialog confirms it', async () => {
    // Deleting silently removes a paging channel and re-creating it needs the
    // signing secret the UI never shows, so one tap must not be enough.
    const session = mount([FROM_PORTAL], () => json({}));
    await screen.findByText('discord');
    fireEvent.click(within(rowFor('discord')).getByRole('button', { name: 'Delete' }));

    await screen.findByRole('dialog');
    expect(session.calls.some((c) => c.init.method === 'DELETE')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(session.calls.some((c) => c.init.method === 'DELETE')).toBe(false);
  });

  it('deletes one', async () => {
    const session = mount([FROM_PORTAL], (_path, init) =>
      init.method === 'DELETE' ? new Response(null, { status: 204 }) : json({}),
    );
    await screen.findByText('discord');
    fireEvent.click(within(rowFor('discord')).getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(
        session.calls.some(
          (c) => c.init.method === 'DELETE' && c.path === `api/v1/webhooks/${FROM_PORTAL.id}`,
        ),
      ).toBe(true);
    });
  });

  it('surfaces 409 source_immutable if the server ever disagrees about a row’s source', async () => {
    // The UI locks config rows, so this should be unreachable from the page.
    // It is asserted anyway because the server is the authority (D9), and a
    // refusal the operator cannot see is a refusal they will retry forever.
    const session = mount([{ ...FROM_CONFIG, id: 'wrongly-editable', source: 'ui' }], (_path, init) =>
      init.method === 'DELETE'
        ? json(
            {
              error: {
                code: 'source_immutable',
                message: 'ntfy-oncall is defined in the chart values',
              },
            },
            409,
          )
        : json({}),
    );
    await screen.findByText('ntfy-oncall');
    fireEvent.click(within(rowFor('ntfy-oncall')).getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(/defined in the chart values/)).toBeTruthy();
    expect(session.calls.some((c) => c.init.method === 'DELETE')).toBe(true);
  });
});

describe('the event filter (R49, docs/50 D8)', () => {
  const BOT: Webhook = {
    id: 'e2b0f6f0-0000-4000-8000-000000000002',
    name: 'mumble-bot',
    url: 'https://bot.example/hook',
    enabled: true,
    source: 'ui',
    events: ['room.participant_joined', 'room.detached'],
  };

  it('shows the default and a chosen filter in the list', async () => {
    mount([FROM_PORTAL, BOT]);
    await screen.findByText('mumble-bot');
    expect(within(rowFor('discord')).getByText('moderation (default)')).toBeTruthy();
    expect(within(rowFor('mumble-bot')).getByText('2 selected')).toBeTruthy();
  });

  it('subscribes a new webhook to room activity only', async () => {
    const session = mount([], (path, init) =>
      path === 'api/v1/webhooks' && init.method === 'POST' ? json(BOT, 201) : json({}),
    );
    await waitFor(() => expect(session.calls.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: 'Add webhook' }));
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'mumble-bot' } });
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://bot.example/hook' } });
    fireEvent.click(screen.getByLabelText('Choose events'));
    // Choosing starts from the moderation set — the default made explicit —
    // so a bot unticks what it does not want.
    for (const e of ['broadcast.killed', 'ban.created', 'ban.expired', 'ban.removed',
      'content_flag.raised', 'content_flag.reminded', 'content_flag.resolved',
      'report.received', 'report.reminded', 'report.resolved',
      'room.created', 'room.ended', 'room.secret_rotated', 'room.screening_changed',
      'pop.created', 'pop.updated', 'pop.repaired', 'pop.revoked', 'pop.deleted']) {
      fireEvent.click(screen.getByLabelText(e));
    }
    fireEvent.click(screen.getByLabelText('room.participant_joined'));
    fireEvent.click(screen.getByLabelText('room.attached'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(session.calls.some((c) => c.init.method === 'POST')).toBe(true);
    });
    const post = session.calls.find((c) => c.init.method === 'POST');
    expect((bodyOf(post!) as { events?: string[] }).events).toEqual([
      'room.attached',
      'room.participant_joined',
    ]);
  });

  // R40 (docs/71 D16, OD14): observed flags are calibration data. Choosing
  // events starts from the moderation set WITHOUT them, so a pager never
  // receives one unless someone ticks it on purpose — and then it is sent.
  it('offers content_flag.observed only as an opt-in', async () => {
    const session = mount([], (path, init) =>
      path === 'api/v1/webhooks' && init.method === 'POST' ? json(BOT, 201) : json({}),
    );
    await waitFor(() => expect(session.calls.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: 'Add webhook' }));
    expect(screen.getByText(/no observed flags/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'calibration' } });
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://quiet.example/hook' } });
    fireEvent.click(screen.getByLabelText('Choose events'));
    const observed = screen.getByLabelText('content_flag.observed') as HTMLInputElement;
    expect(observed.checked).toBe(false);
    expect((screen.getByLabelText('content_flag.raised') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('content_flag.reminded') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(observed);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(session.calls.some((c) => c.init.method === 'POST')).toBe(true);
    });
    const events = (bodyOf(session.calls.find((c) => c.init.method === 'POST')!) as {
      events?: string[];
    }).events;
    expect(events).toContain('content_flag.observed');
    expect(events).toContain('content_flag.raised');
  });

  it('opens an existing filter as chosen and can return it to the default', async () => {
    const session = mount([BOT], (_path, init) =>
      init.method === 'PUT' ? json({ ...BOT, events: null }) : json({}),
    );
    await screen.findByText('mumble-bot');
    fireEvent.click(within(rowFor('mumble-bot')).getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('room.participant_joined') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('room.participant_left') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByLabelText('Moderation (default)'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(session.calls.some((c) => c.init.method === 'PUT')).toBe(true);
    });
    const put = session.calls.find((c) => c.init.method === 'PUT');
    expect((bodyOf(put!) as { events?: unknown }).events).toBeNull();
  });
});
