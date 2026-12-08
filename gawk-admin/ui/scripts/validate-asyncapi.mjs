// Validates an AsyncAPI document against the standard (R51, docs/52 D3).
//
//   node scripts/validate-asyncapi.mjs ../../gawk-server/events/asyncapi.yaml
//
// This is what `asyncapi validate` from @asyncapi/cli does, without the CLI:
// that command is `new Parser().parse(text, { source })` from
// @asyncapi/parser, and a document fails on any error-severity diagnostic
// (the CLI's default `--fail-severity error`). The parser carries the whole
// check — the AsyncAPI 3.0 JSON Schema, the spec's semantic rules, and every
// `$ref` resolving from `source`'s directory.
//
// The CLI was dropped because its tree (oclif plugin installer, a bundled
// copy of npm, the code generator and its git client — ~1,000 packages) was
// the whole of this SPA's open Dependabot alerts and none of it ran for
// `validate`. What the CLI added on top of the parser is not used here: the
// Avro/RAML/Protobuf/OpenAPI schema parsers (the catalogue's payloads are
// plain JSON Schema, the default format) and an authenticated HTTP resolver
// (its `$ref`s are relative files).
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Parser, DiagnosticSeverity } from '@asyncapi/parser';

const SEVERITY = {
  [DiagnosticSeverity.Error]: 'error',
  [DiagnosticSeverity.Warning]: 'warning',
  [DiagnosticSeverity.Information]: 'info',
  [DiagnosticSeverity.Hint]: 'hint',
};

/**
 * @param {string} file path to the document; its `$ref`s resolve from here.
 * @returns {Promise<{ valid: boolean, diagnostics: { severity: string, code: string, message: string, path: string, line: number, character: number }[] }>}
 */
export async function validateAsyncAPI(file) {
  const source = resolve(file);
  const text = await readFile(source, 'utf8');
  const { document, diagnostics } = await new Parser().parse(text, { source });
  const out = diagnostics.map((d) => ({
    severity: SEVERITY[d.severity] ?? String(d.severity),
    code: String(d.code),
    message: d.message,
    path: d.path.join('.'),
    line: d.range.start.line + 1,
    character: d.range.start.character + 1,
  }));
  // No document means the parser gave up before validating anything; it
  // always reports why, but a missing document fails even if it did not.
  const valid = document !== undefined && !out.some((d) => d.severity === 'error');
  return { valid, diagnostics: out };
}

async function main(argv) {
  if (argv.length !== 1) {
    console.error('usage: node scripts/validate-asyncapi.mjs <asyncapi.yaml>');
    return 2;
  }
  const [file] = argv;
  const { valid, diagnostics } = await validateAsyncAPI(file);
  for (const d of diagnostics) {
    const at = d.path ? ` (${d.path})` : '';
    console.log(`${file}:${d.line}:${d.character}  ${d.severity}  ${d.code}  ${d.message}${at}`);
  }
  console.log(valid ? `${file} is a valid AsyncAPI document.` : `${file} is NOT a valid AsyncAPI document.`);
  return valid ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main(process.argv.slice(2));
}
