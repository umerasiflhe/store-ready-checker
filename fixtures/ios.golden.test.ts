// Golden tests (brief §7.2): core output for every committed iOS fixture must equal
// fixtures/expected/<name>.json, for every iOS case in fixtures/cases.json. Run `npx tsx fixtures/generators/updateGoldens.ts` to regenerate
// after an intentional behavior change, and review the diff deliberately (make-fixture skill).
import { describe, expect, it } from 'vitest';
import { analyzeIpa } from '../packages/core/src/index.ts';
import { parseListedSdksSeed } from '../packages/core/src/ios/listedSdks.ts';
import { parseRequiredReasonSeed } from '../packages/core/src/ios/requiredReason.ts';
import { parseRulesFile } from '../packages/core/src/rules/types.ts';
import { BlobByteSource } from '../packages/core/src/zip/byteSource.ts';
import { iosCases } from './helpers/cases.ts';
import { TOOL_VERSION } from './helpers/toolVersion.ts';
import {
  loadListedSdks,
  loadRequiredReasonApis,
  loadRulesData,
  readExpected,
  readFixtureBlob,
} from './helpers/loadFixture.ts';

const rulesFileResult = parseRulesFile(loadRulesData());
if (!rulesFileResult.ok) throw new Error('rules/rules.json is invalid');
const rulesFile = rulesFileResult.value;

const listedSdksResult = parseListedSdksSeed(loadListedSdks());
if (!listedSdksResult.ok) throw new Error('rules/apple-listed-sdks.json is invalid');
const listedSdks = listedSdksResult.value;

const requiredReasonApisResult = parseRequiredReasonSeed(loadRequiredReasonApis());
if (!requiredReasonApisResult.ok)
  throw new Error('rules/apple-required-reason-apis.json is invalid');
const requiredReasonApis = requiredReasonApisResult.value;

describe('iOS fixture golden tests', () => {
  for (const { fixture, asOf, golden } of iosCases()) {
    it(`${fixture} as of ${asOf} matches fixtures/expected/${golden}.json`, async () => {
      const blob = readFixtureBlob(fixture);
      const result = await analyzeIpa(new BlobByteSource(blob), {
        fileName: fixture,
        asOf,
        toolVersion: TOOL_VERSION,
        rules: rulesFile,
        requiredReasonApis,
        listedSdks,
      });
      expect(result).toEqual(readExpected(golden));
    });
  }
});
