import { query } from '../config/database';

/** A neighbour heard by a device and not yet reported. */
export interface NewNeighbour {
  neighbor_address: string;
  neighbor_identity: string | null;
}

/**
 * The unmanaged neighbours a device hears that the New device discovered alert
 * hasn't reported yet in its site, recorded as reported in the same statement
 * (#521). A neighbour is known by its MAC, else its address, so one that moves
 * address isn't new again. Two devices hearing the same neighbour at once
 * can't both get it: only the insert that adds the row returns it.
 */
export async function newlyDiscovered(deviceId: number, siteId: number | null | undefined): Promise<NewNeighbour[]> {
  return query<NewNeighbour>(
    `WITH heard AS (
       SELECT DISTINCT ON (key) key, neighbor_address, neighbor_identity
         FROM (SELECT COALESCE(NULLIF(LOWER(neighbor_mac), ''), neighbor_address) AS key,
                      neighbor_address, NULLIF(neighbor_identity, '') AS neighbor_identity
                 FROM topology_links
                WHERE from_device_id = $1
                  AND to_device_id IS NULL
                  AND neighbor_address IS NOT NULL) h
        ORDER BY key, neighbor_identity NULLS LAST
     ), added AS (
       INSERT INTO discovered_alerted (site_id, neighbor_key)
       SELECT $2, key FROM heard
       ON CONFLICT DO NOTHING
       RETURNING neighbor_key
     )
     SELECT h.neighbor_address, h.neighbor_identity
       FROM heard h JOIN added a ON a.neighbor_key = h.key`,
    [deviceId, siteId ?? 0],
  );
}
