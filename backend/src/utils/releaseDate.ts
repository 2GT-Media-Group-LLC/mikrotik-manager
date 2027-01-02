const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * The release date in the first line of a RouterOS changelog, "What's new in
 * 7.16.1 (2024-Oct-10 17:03):", as YYYY-MM-DD. Null when the line is about
 * another version or has no date.
 */
export function releaseDateOf(version: string, changelog: string): string | null {
  const first = changelog.slice(0, 200).trimStart().split('\n')[0];
  const m = /^What's new in (\S{1,20}) \((\d{4})-([A-Za-z]{3})-(\d{2})[ )]/.exec(first);
  if (!m || m[1].toLowerCase() !== version.toLowerCase()) return null;
  const month = MONTHS.indexOf(m[3].toLowerCase()) + 1;
  const day = Number(m[4]);
  return month && day >= 1 && day <= 31 ? `${m[2]}-${String(month).padStart(2, '0')}-${m[4]}` : null;
}

/** A RouterOS version MikroTik could have a changelog for: 7.23.1, 7.16, 6.49.10, 7.20rc3. It goes into a URL. */
export const isReleaseVersion = (v: string): boolean => /^\d{1,3}\.\d{1,3}(\.\d{1,3})?((rc|beta)\d{1,3})?$/i.test(v);
