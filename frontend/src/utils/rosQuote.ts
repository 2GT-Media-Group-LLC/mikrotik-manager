/**
 * A RouterOS console string literal, so a value can only ever be data.
 *
 * The same rules as the backend's (backend/src/services/changeGuard/scriptRestore.ts):
 * backslash, double quote, `$` (variable expansion) and `?` (the console's
 * help key) are escaped, and newline, carriage return and tab are written as
 * \n, \r and \t. Any other control character is written as \HH, RouterOS's
 * hex escape (capital letters), so a pasted script never carries a raw one
 * to the terminal.
 */
export function rosQuote(v: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are what this escapes
  return '"' + v.replace(/[\\"$?\n\r\t\x00-\x1f\x7f]/g, (c) => {
    switch (c) {
      case '\n': return '\\n';
      case '\r': return '\\r';
      case '\t': return '\\t';
      case '\\': case '"': case '$': case '?': return '\\' + c;
      default: return '\\' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0');
    }
  }) + '"';
}
