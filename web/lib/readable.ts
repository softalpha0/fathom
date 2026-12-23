/**
 * Rounds the numbers in a recorded value for reading, to about 4 significant digits:
 * "1427245.220673211532677411 ABC" → "1,427,000 ABC", "10.00%" → "10%". The exact value stays in the JSON record.
 */
export function readable(text: string): string {
  return text.replace(/(?<![\w.])\d+(\.\d+)?(?![\w.]*\w)/g, (n) =>
    Number(n).toLocaleString('en-US', { maximumSignificantDigits: 4 }),
  );
}

/** A recorded value without the note in brackets after it. */
export const withoutNote = (text: string) => text.split(' (')[0];

/** "2026-12-22T10:17:33.000Z" → "22 Dec 2026, 10:17 UTC" */
export function utc(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return `${day}, ${iso.slice(11, 16)} UTC`;
}
