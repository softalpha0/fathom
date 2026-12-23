/**
 * Rounds the numbers in a recorded value for reading, to 4 significant digits unless told otherwise:
 * "1427245.220673211532677411 ABC" → "1,427,000 ABC", "10.00%" → "10%". The exact value stays in the JSON record.
 */
export function readable(text: string, digits = 4): string {
  return text.replace(/(?<![\w.])\d+(\.\d+)?(?![\w.]*\w)/g, (n) =>
    Number(n).toLocaleString('en-US', { maximumSignificantDigits: digits }),
  );
}

/** "2026-12-22T10:17:33.000Z" → "22 Dec 2026, 10:17 UTC" */
export function utc(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return `${day}, ${iso.slice(11, 16)} UTC`;
}
