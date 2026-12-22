// Golden tests (brief §7.2): core output for every committed Android fixture must equal
// fixtures/expected/<name>.json. Run `npx tsx fixtures/generators/updateGoldens.ts` to regenerate
// after an intentional behavior change, and review the diff deliberately (make-fixture skill).
// Cases come from fixtures/cases.json; each carries its own `asOf`, so a severity boundary is
// exercised on both sides against the same fixture file.
import { describe, expect, it } from 'vitest';
import { analyzeAab, analyzeApk } from '../packages/core/src/index.ts';
import { parseRulesFile } from '../packages/core/src/rules/types.ts';
import { BlobByteSource } from '../packages/core/src/zip/byteSource.ts';
import { androidCases } from './helpers/cases.ts';
import { TOOL_VERSION } from './helpers/toolVersion.ts';
import { loadRulesData, readExpected, readFixtureBlob } from './helpers/loadFixture.ts';

const rulesFileResult = parseRulesFile(loadRulesData());
if (!rulesFileResult.ok) throw new Error('rules/rules.json is invalid');
const rulesFile = rulesFileResult.value;

describe('Android fixture golden tests', () => {
  for (const { fixture, asOf, golden } of androidCases()) {
    it(`${fixture} as of ${asOf} matches fixtures/expected/${golden}.json`, async () => {
      const blob = readFixtureBlob(fixture);
      const analyze = fixture.endsWith('.aab') ? analyzeAab : analyzeApk;
      const result = await analyze(new BlobByteSource(blob), {
        fileName: fixture,
        asOf,
        toolVersion: TOOL_VERSION,
        rules: rulesFile,
      });
      expect(result).toEqual(readExpected(golden));
    });
  }
});
