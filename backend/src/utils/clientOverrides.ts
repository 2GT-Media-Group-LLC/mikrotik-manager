/**
 * A client's custom name and category belong to the client, not to one
 * sighting of it. There is a row per device that sees a MAC, and renaming
 * writes every row there is at that moment, but a device that saw the client
 * later started a row with no name. Whichever screen read that row showed the
 * vendor instead: Top Talkers, a device's client list. On one install 50 of
 * 218 clients had a name on one row and not on another.
 *
 * So a new row takes the name and category from the client's other rows in
 * the same site (a site's names stay its own), and the migrations fill the
 * rows already stored. Only a blank is filled; a name is never replaced. When
 * rows disagree, the most recently seen one with a value wins.
 */
import type { PoolClient } from 'pg';
import { query } from '../config/database';

/**
 * Fill blank custom names and categories from the client's other rows in the
 * same site; optionally only device $1's rows for the MACs in $2 (given in
 * every spelling, so the MAC index serves the lookup).
 */
function fillSql(scoped: boolean): string {
  const latest = (col: string) =>
    `(array_agg(o.${col} ORDER BY o.last_seen DESC NULLS LAST, o.id DESC) FILTER (WHERE COALESCE(o.${col}, '') <> ''))[1]`;
  return `
    WITH src AS (
      SELECT LOWER(o.mac_address) AS mac, COALESCE(od.site_id, 0) AS site_id,
             ${latest('custom_name')} AS custom_name, ${latest('custom_category')} AS custom_category
        FROM clients o JOIN devices od ON od.id = o.device_id
       WHERE (COALESCE(o.custom_name, '') <> '' OR COALESCE(o.custom_category, '') <> '')
         ${scoped ? 'AND o.mac_address = ANY($2::text[])' : ''}
       GROUP BY 1, 2
    )
    UPDATE clients c
       SET custom_name = COALESCE(NULLIF(c.custom_name, ''), src.custom_name),
           custom_category = COALESCE(NULLIF(c.custom_category, ''), src.custom_category)
      FROM devices d, src
     WHERE d.id = c.device_id
       AND src.mac = LOWER(c.mac_address) AND src.site_id = COALESCE(d.site_id, 0)
       AND ((COALESCE(c.custom_name, '') = '' AND src.custom_name IS NOT NULL)
         OR (COALESCE(c.custom_category, '') = '' AND src.custom_category IS NOT NULL))
       ${scoped ? 'AND c.device_id = $1 AND c.mac_address = ANY($2::text[])' : ''}`;
}

/** Give a device's new rows for these MACs the name and category the client already has. */
export async function inheritClientOverrides(deviceId: number, macs: string[]): Promise<void> {
  if (macs.length === 0) return;
  const spellings = [...new Set(macs.flatMap((m) => [m, m.toLowerCase(), m.toUpperCase()]))];
  await query(fillSql(true), [deviceId, spellings]);
}

/** Fill every row's blank name and category from the client's other rows (migrations). */
export async function fillClientOverrides(client: PoolClient): Promise<number> {
  return (await client.query(fillSql(false))).rowCount ?? 0;
}
