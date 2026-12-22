import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// DOS date/time of 1980-01-01 00:00 in a zip local file header: time 0x0000, date 0x0021
// (day 1, month 1, year 1980 + 0), both little-endian at offsets 10–13.
const DOS_1980_01_01_MIDNIGHT = '00002100';

const zipModule = fileURLToPath(new URL('./zip.ts', import.meta.url));

/** Builds a one-entry zip in a fresh Node process set to `timeZone`, as a generator run on a
 * machine in that zone would, and returns the entry's DOS time and date bytes as hex. */
function entryTimestampIn(timeZone: string): string {
  const script = `
    const { buildZip } = await import(${JSON.stringify(zipModule)});
    const zip = await buildZip([{ name: 'a.txt', data: 'a' }]);
    process.stdout.write(Buffer.from(zip.subarray(10, 14)).toString('hex'));
  `;
  return execFileSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', script],
    { env: { ...process.env, TZ: timeZone }, encoding: 'utf8' },
  );
}

describe('buildZip', () => {
  it.each(['UTC', 'Asia/Karachi', 'Pacific/Kiritimati', 'America/Los_Angeles'])(
    'writes the same entry timestamp in %s',
    (timeZone) => {
      expect(entryTimestampIn(timeZone)).toBe(DOS_1980_01_01_MIDNIGHT);
    },
  );
});
