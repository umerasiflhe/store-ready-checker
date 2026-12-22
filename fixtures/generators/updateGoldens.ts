// Runs the real TS core against every committed iOS/Android fixture and writes its output to
// fixtures/expected/<name>.json. Per the `make-fixture` skill: review the diff deliberately
// before committing — this script is meant to be run, read, and checked in, not trusted blindly.
// To add a golden case, add it to fixtures/cases.json; every consumer reads that list.
import { analyzeAab, analyzeApk, analyzeIpa } from '../../packages/core/src/index.ts';
import { parseListedSdksSeed } from '../../packages/core/src/ios/listedSdks.ts';
import { parseRequiredReasonSeed } from '../../packages/core/src/ios/requiredReason.ts';
import { parseRulesFile } from '../../packages/core/src/rules/types.ts';
import { BlobByteSource } from '../../packages/core/src/zip/byteSource.ts';
import { androidCases, iosCases } from '../helpers/cases.ts';
import { TOOL_VERSION } from '../helpers/toolVersion.ts';
import {
  loadListedSdks,
  loadRequiredReasonApis,
  loadRulesData,
  readFixtureBlob,
  writeExpected,
} from '../helpers/loadFixture.ts';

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

async function main(): Promise<void> {
  for (const { fixture: fileName, asOf, golden: goldenName } of iosCases()) {
    const blob = readFixtureBlob(fileName);
    const result = await analyzeIpa(new BlobByteSource(blob), {
      fileName,
      asOf,
      toolVersion: TOOL_VERSION,
      rules: rulesFile,
      requiredReasonApis,
      listedSdks,
    });
    await writeExpected(goldenName, result);
    console.log(`wrote fixtures/expected/${goldenName}.json`);
  }

  for (const { fixture: fileName, asOf, golden: goldenName } of androidCases()) {
    const blob = readFixtureBlob(fileName);
    const analyze = fileName.endsWith('.aab') ? analyzeAab : analyzeApk;
    const result = await analyze(new BlobByteSource(blob), {
      fileName,
      asOf,
      toolVersion: TOOL_VERSION,
      rules: rulesFile,
    });
    await writeExpected(goldenName, result);
    console.log(`wrote fixtures/expected/${goldenName}.json`);
  }
}

await main();
