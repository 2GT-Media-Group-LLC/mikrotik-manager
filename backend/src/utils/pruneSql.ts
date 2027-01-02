/**
 * Delete one batch of old rows, and count them.
 *
 * The condition is in both places on purpose. A ctid is a row's place in one
 * table, and 1.3 keeps the session log in a table per day, where the same
 * ctid is a recent session in another day's. Someone who goes back to 1.2 on
 * that database would lose those.
 */
export function pruneBatchSql(table: string, where: string, batch: number): string {
  return `WITH gone AS (
            DELETE FROM ${table} WHERE ctid IN (SELECT ctid FROM ${table} WHERE ${where} LIMIT ${batch}) AND ${where}
            RETURNING 1
          ) SELECT COUNT(*)::int AS n FROM gone`;
}
