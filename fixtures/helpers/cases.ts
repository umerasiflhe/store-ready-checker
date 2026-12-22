// The single list of golden cases (fixtures/cases.json). Every consumer — the TS golden tests,
// updateGoldens.ts, scripts/conformance.ts and the Swift tests — reads it, so adding a case in
// one place covers all of them; fixtures/cases.test.ts checks it against fixtures/expected/.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface FixtureCase {
  /** File name under fixtures/files/. */
  readonly fixture: string;
  /** The "as of" date the fixture is analyzed at (`YYYY-MM-DD`). */
  readonly asOf: string;
  /** Name of the expected report, fixtures/expected/<golden>.json. */
  readonly golden: string;
}

const casesPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'cases.json');

function isFixtureCase(value: unknown): value is FixtureCase {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.fixture === 'string' &&
    typeof record.asOf === 'string' &&
    typeof record.golden === 'string'
  );
}

export function loadCases(): readonly FixtureCase[] {
  const parsed: unknown = JSON.parse(readFileSync(casesPath, 'utf8'));
  const cases = (parsed as { cases?: unknown } | null)?.cases;
  if (!Array.isArray(cases) || !cases.every(isFixtureCase)) {
    throw new Error('fixtures/cases.json must have a "cases" array of {fixture, asOf, golden}');
  }
  return cases;
}

export function iosCases(): readonly FixtureCase[] {
  return loadCases().filter((c) => c.fixture.endsWith('.ipa'));
}

export function androidCases(): readonly FixtureCase[] {
  return loadCases().filter((c) => c.fixture.endsWith('.aab') || c.fixture.endsWith('.apk'));
}
