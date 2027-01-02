/**
 * A text value made safe to open in a spreadsheet (outside review U9). A cell
 * starting with = + - @ (or a tab or carriage return) is run as a formula by
 * Excel and others, and command output comes from devices. Such cells are
 * prefixed with an apostrophe, which spreadsheets treat as "this is text".
 */
export function spreadsheetSafe(text: string): string {
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

/** One CSV cell: always quoted, text made formula-safe, dates as ISO, numbers as they are. */
export function csvCell(v: unknown): string {
  const t = v == null ? '' : v instanceof Date ? v.toISOString()
    : typeof v === 'string' ? spreadsheetSafe(v) : String(v);
  return `"${t.replace(/"/g, '""')}"`;
}

/** One CSV line, with its line end. */
export const csvLine = (cells: unknown[]): string => `${cells.map(csvCell).join(',')}\r\n`;
