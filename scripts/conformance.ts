import { existsSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Report } from '../packages/core/src/report/types.ts';
import { loadCases } from '../fixtures/helpers/cases.ts';
import { fixtureFilePath, readFixtureBlob } from '../fixtures/helpers/loadFixture.ts';
import {
  analyzeWithCore,
  buildSwiftCli,
  loadRuleData,
  normalizeReport,
  runSwiftCli,
} from './lib/core-report.ts';

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const cliDir = join(repoRoot, 'cli');

// The cases come from fixtures/cases.json, the same list the TS golden tests and the Swift tests
// read: one set of fixtures, exercised from several independent directions.
const FIXTURES = loadCases();

async function main(): Promise<void> {
  if (process.platform !== 'darwin' || !existsSync(join(cliDir, 'Package.swift'))) {
    console.log('Conformance skipped: Swift CLI not buildable here (need macOS and cli/).');
    return;
  }

  const ruleData = loadRuleData();

  console.log('Building storeready in release mode...');
  buildSwiftCli();

  const failures: string[] = [];

  for (const { fixture: fileName, asOf, golden: goldenName } of FIXTURES) {
    const coreResult = await analyzeWithCore(readFixtureBlob(fileName), fileName, asOf, ruleData);
    const cli = runSwiftCli(fixtureFilePath(fileName), asOf);

    if (!coreResult.ok) {
      if (cli.status !== 2) {
        failures.push(
          `[${goldenName}] TS core failed (${coreResult.error.code}) but CLI exited ${String(cli.status)}, expected 2`,
        );
      }
      continue;
    }

    const expectedExitCode = coreResult.value.summary.status === 'blocked' ? 1 : 0;
    if (cli.status !== expectedExitCode) {
      failures.push(
        `[${goldenName}] expected CLI exit code ${String(expectedExitCode)}, got ${String(cli.status)}`,
      );
      continue;
    }

    let cliReport: Report;
    try {
      cliReport = JSON.parse(cli.stdout) as Report;
    } catch {
      failures.push(`[${goldenName}] CLI stdout was not valid JSON: ${cli.stdout}`);
      continue;
    }

    const coreNormalized = normalizeReport(coreResult.value);
    const cliNormalized = normalizeReport(cliReport);
    if (!isDeepStrictEqual(coreNormalized, cliNormalized)) {
      failures.push(
        `[${goldenName}] TS core and Swift CLI JSON output differ:\n` +
          `  TS:    ${JSON.stringify(coreNormalized)}\n` +
          `  Swift: ${JSON.stringify(cliNormalized)}`,
      );
    }
  }

  if (failures.length > 0) {
    console.error(`Conformance failed for ${String(failures.length)} fixture(s):\n`);
    for (const failure of failures) console.error(failure);
    process.exitCode = 1;
    return;
  }

  console.log(
    `Conformance passed: TS core and Swift CLI agree on all ${String(FIXTURES.length)} cases.`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main();
}

export {};
