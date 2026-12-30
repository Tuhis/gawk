// @vitest-environment node
//
// The CI gate on the event catalogue (docs/52 D3) is scripts/validate-asyncapi.mjs.
// A validator that passes everything looks exactly like a green gate, so this
// holds it to failing: each case mutates a copy of the real catalogue (beside
// a copy of its schema/ directory, so relative `$ref`s still resolve) in a
// way the AsyncAPI CLI it replaced was checked to reject with the same
// diagnostic.
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain ESM script with JSDoc types, outside tsconfig.
import { validateAsyncAPI } from './validate-asyncapi.mjs';

type Result = { valid: boolean; diagnostics: { severity: string; code: string; message: string; path: string }[] };
const validate = validateAsyncAPI as (file: string) => Promise<Result>;

const EVENTS = resolve(__dirname, '../../../gawk-server/events');
const CATALOGUE = join(EVENTS, 'asyncapi.yaml');

let dir: string;
let original: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gawk-asyncapi-'));
  await cp(join(EVENTS, 'schema'), join(dir, 'schema'), { recursive: true });
  original = await readFile(CATALOGUE, 'utf8');
}, 60_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function validateMutated(name: string, mutate: (text: string) => string): Promise<Result> {
  const mutated = mutate(original);
  // A mutation that silently stops matching would test the original again.
  expect(mutated, `mutation "${name}" did not change the catalogue`).not.toBe(original);
  const file = join(dir, `${name}.yaml`);
  await writeFile(file, mutated);
  return validate(file);
}

const errors = (r: Result) => r.diagnostics.filter((d) => d.severity === 'error');

// Each parse loads Spectral's ruleset and resolves ~140 `$ref`s: about a
// second alone, several times that beside the rest of the suite's workers.
describe('validateAsyncAPI', { timeout: 60_000 }, () => {
  it('accepts the real event catalogue', async () => {
    const result = await validate(CATALOGUE);
    expect(errors(result)).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it('rejects info.summary, a 3.1 field (docs/gotchas.md)', async () => {
    const result = await validateMutated('summary', (t) =>
      t.replace(/^ {2}version: 1\.0\.0$/m, '  version: 1.0.0\n  summary: not in 3.0'),
    );
    expect(result.valid).toBe(false);
    expect(errors(result)).toContainEqual(expect.objectContaining({ path: 'info.summary' }));
  });

  it('rejects a $ref to a schema file that does not exist', async () => {
    const result = await validateMutated('dangling', (t) =>
      t.replace("./schema/fi.ioio.gawk.broadcast.killed.json'", "./schema/no-such-event.json'"),
    );
    expect(result.valid).toBe(false);
    expect(errors(result)).toContainEqual(
      expect.objectContaining({ code: 'invalid-ref', message: expect.stringContaining('no-such-event.json') }),
    );
  });

  it('rejects a $ref to a component that does not exist', async () => {
    const result = await validateMutated('localref', (t) =>
      t.replace("$ref: '#/servers/nats'", "$ref: '#/servers/no-such-server'"),
    );
    expect(result.valid).toBe(false);
    expect(errors(result)).toContainEqual(expect.objectContaining({ code: 'invalid-ref' }));
  });

  it('rejects a field of the wrong type', async () => {
    const result = await validateMutated('badtype', (t) => t.replace(/^ {2}version: 1\.0\.0$/m, '  version: 42'));
    expect(result.valid).toBe(false);
    expect(errors(result)).toContainEqual(expect.objectContaining({ path: 'info.version' }));
  });
});
