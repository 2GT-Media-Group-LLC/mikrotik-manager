import { Router } from 'express';
import { query } from '../config/database';
import { requireAuth } from '../middleware/auth';
import { siteScopeByDevice, siteScopeDevices } from '../utils/siteScope';
import { activeSite } from '../middleware/site';

const router = Router();
router.use(requireAuth);

/**
 * GET /api/routing/peers — every BGP peer, OSPF neighbour and IS-IS adjacency
 * the slow polls found (#279, #564), across the fleet or the selected site,
 * down ones first. An IS-IS neighbour that is a managed device is named, when
 * it's in a site the request covers.
 * `?deviceId=` narrows it to one device.
 */
router.get('/peers', async (req, res) => {
  const where: string[] = [];
  const params: unknown[] = [];
  const scope = siteScopeByDevice(activeSite(req), 'r.device_id');
  if (scope) where.push(scope);
  const neighborScope = siteScopeDevices(activeSite(req), 'd2');
  const deviceId = Number(req.query.deviceId);
  if (req.query.deviceId !== undefined) {
    if (!Number.isInteger(deviceId)) return res.status(400).json({ error: 'deviceId must be a number' });
    params.push(deviceId);
    where.push(`r.device_id = $${params.length}`);
  }
  const rows = await query(
    `SELECT r.device_id, d.name AS device_name, d.status AS device_status, r.protocol, r.peer_key, r.name,
            r.remote_address, r.remote_as, r.remote_id, r.instance, r.detail, r.state, r.up, r.disabled,
            r.uptime, r.prefix_count, r.last_up_at, r.last_change_at, r.last_seen_at, r.updated_at,
            r.remote_mac, nd.id AS neighbor_device_id, nd.name AS neighbor_device_name
       FROM routing_peers r JOIN devices d ON d.id = r.device_id
       LEFT JOIN LATERAL (
         SELECT d2.id, d2.name FROM interfaces i2 JOIN devices d2 ON d2.id = i2.device_id
          WHERE r.remote_mac IS NOT NULL AND UPPER(i2.mac_address) = r.remote_mac AND d2.id <> r.device_id
            ${neighborScope ? `AND ${neighborScope}` : ''}
          LIMIT 1
       ) nd ON TRUE
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY r.up, r.disabled, d.name, r.protocol, r.name`,
    params
  );
  return res.json(rows);
});

export default router;
