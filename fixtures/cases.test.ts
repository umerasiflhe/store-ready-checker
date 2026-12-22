// fixtures/cases.json is the one list of golden cases that every consumer reads (the TS golden
// tests, updateGoldens.ts, scripts/conformance.ts and the Swift tests). These checks keep it in
// step with fixtures/expected/ and fixtures/files/, so a new golden can't be silently skipped.
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { androidCases, iosCases, loadCases } from './helpers/cases.ts';

const fixturesDir = dirname(fileURLToPath(import.meta.url));
const cases = loadCases();

describe('fixtures/cases.json', () => {
  it('lists every golden in fixtures/expected/', () => {
    const listed = new Set(cases.map((c) => c.golden));
    const goldens = readdirSync(join(fixturesDir, 'expected'))
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.replace(/\.json$/, ''));
    expect(goldens.filter((g) => !listed.has(g))).toEqual([]);
  });

  it('points every case at an existing fixture and golden', () => {
    const missing = cases.flatMap((c) => [
      ...(existsSync(join(fixturesDir, 'files', c.fixture)) ? [] : [`files/${c.fixture}`]),
      ...(existsSync(join(fixturesDir, 'expected', `${c.golden}.json`))
        ? []
        : [`expected/${c.golden}.json`]),
    ]);
    expect(missing).toEqual([]);
  });

  it('names each golden once and each fixture/date pair once', () => {
    const duplicates = (keys: readonly string[]) =>
      keys.filter((key, index) => keys.indexOf(key) !== index);
    expect(duplicates(cases.map((c) => c.golden))).toEqual([]);
    expect(duplicates(cases.map((c) => `${c.fixture}@${c.asOf}`))).toEqual([]);
  });

  it('uses ISO dates and only .ipa, .aab or .apk fixtures', () => {
    expect(cases.filter((c) => !/^\d{4}-\d{2}-\d{2}$/.test(c.asOf))).toEqual([]);
    expect(iosCases().length + androidCases().length).toBe(cases.length);
  });
});
