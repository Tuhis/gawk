// @vitest-environment jsdom
// Every existing Broadcasts test again, with the rows grouped by room (R103,
// docs/106 §1): the fixtures there have no rooms, so on their own they only
// cover the plain table. Here each /broadcasts answer gains one, holding every
// other row.
import { vi } from 'vitest';

vi.mock('../testing/harness.tsx', async (original) => {
  const real = await original<typeof import('../testing/harness.tsx')>();
  return {
    ...real,
    json: (body: unknown, status?: number) => {
      const page = body as { broadcasts?: object[] } | null;
      if (!Array.isArray(page?.broadcasts)) return real.json(body, status);
      return real.json(
        {
          ...page,
          broadcasts: page.broadcasts.map((b, i) => (i % 2 ? b : { ...b, room: 'grouped' })),
          rooms: [{ name: 'grouped', code: 'grouped', live: true, participants: [] }],
        },
        status,
      );
    },
  };
});

await import('./BroadcastsView.test.tsx');
await import('./BroadcastsView.flags.test.tsx');
