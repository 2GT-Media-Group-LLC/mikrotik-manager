/**
 * Matching for the searchable drop-downs (common/SearchPicker): devices
 * (#304) and interfaces (#748).
 */
const wordsOf = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean);

/** Whether every word typed appears in `haystack` (lower case), in any order. */
export function matchesWords(haystack: string, text: string): boolean {
  return wordsOf(text).every((word) => haystack.includes(word));
}

/**
 * The rows matching `text`, best first: name starts with what was typed, then
 * name contains it, then a match anywhere else; ties keep the caller's order.
 */
export function filterRows<T>(rows: T[], text: string, nameOf: (row: T) => string, haystackOf: (row: T) => string): T[] {
  const words = wordsOf(text);
  if (!words.length) return rows;
  const ranked: [T[], T[], T[]] = [[], [], []];
  for (const row of rows) {
    const hay = haystackOf(row);
    if (!words.every((word) => hay.includes(word))) continue;
    const name = nameOf(row).toLowerCase();
    ranked[name.startsWith(words[0]) ? 0 : name.includes(words[0]) ? 1 : 2].push(row);
  }
  return ranked.flat() as T[];
}

/** How many rows the open list renders; past this, typing narrows it. */
export const PICKER_RENDER_LIMIT = 200;
