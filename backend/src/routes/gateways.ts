import { Router } from 'express';
import { requireAuth } from '../middleware/auth';
import { activeSite } from '../middleware/site';
import { query, queryOne } from '../config/database';
import { siteList } from '../utils/siteScope';
import { getQueryApi, bucket } from '../config/influxdb';
import { fluxString } from '@influxdata/influxdb-client';

/**
 * SNMP gateways (Inventory → Gateways): third-party routers and firewalls set
 * up as client IP sources, with what their standard SNMP says about
 * themselves (services/clientIpSources.ts readGatewayStatus).
 */
const router = Router();
router.use(requireAuth);

/**
 * GET /api/gateways — every SNMP gateway in view and its latest status. One
 * gateway serving several sites is a source on each: shown once, by address,
 * with its sites, and the status whichever of its sources read it.
 */
router.get('/', async (req, res) => {
  const sites = siteList(activeSite(req));
  const rows = await query<{
    id: number; name: string | null; address: string; site_id: number; site_name: string | null; enabled: boolean;
    last_run_at: string | null; last_error: string | null; status: unknown; read_at: string | null; status_id: number | null;
  }>(
    `SELECT s.id, s.name, s.address, s.site_id, st.name AS site_name, s.enabled, s.last_run_at, s.last_error,
            g.status, g.read_at, g.source_id AS status_id
       FROM client_ip_sources s LEFT JOIN sites st ON st.id = s.site_id
       LEFT JOIN LATERAL (
         SELECT gs.* FROM gateway_status gs JOIN client_ip_sources o ON o.id = gs.source_id
          WHERE lower(o.address) = lower(s.address) ORDER BY gs.read_at DESC LIMIT 1
       ) g ON TRUE
      ${sites ? 'WHERE s.site_id = ANY($1::int[])' : ''}
      ORDER BY s.id`, sites ? [sites] : []);
  const byAddress = new Map<string, Record<string, unknown> & { sites: { id: number; name: string | null }[] }>();
  for (const r of rows) {
    const k = r.address.toLowerCase();
    const g = byAddress.get(k);
    if (!g) {
      byAddress.set(k, {
        id: r.status_id ?? r.id, name: r.name, address: r.address, enabled: r.enabled, last_run_at: r.last_run_at,
        last_error: r.last_error, status: r.status, read_at: r.read_at, sites: [{ id: r.site_id, name: r.site_name }],
      });
    } else {
      g.sites.push({ id: r.site_id, name: r.site_name });
      // Any source still working counts; an error shows only if they all fail.
      if (!r.last_error) g.last_error = null;
      g.enabled = g.enabled || r.enabled;
    }
  }
  res.json([...byAddress.values()].sort((a, b) => String(a.name ?? a.address).localeCompare(String(b.name ?? b.address))));
});

/** GET /api/gateways/:id/history?range=2h|24h|7d&iface= — one interface's traffic, and CPU and memory. */
router.get('/:id/history', async (req, res) => {
  const id = Number(req.params.id);
  const sites = siteList(activeSite(req));
  // Visible when any source at the same address is in view: the status may
  // be read by another site's source for the same gateway.
  const src = await queryOne<{ id: number }>(
    `SELECT s.id FROM client_ip_sources s
      WHERE s.id = $1 AND EXISTS (SELECT 1 FROM client_ip_sources v WHERE lower(v.address) = lower(s.address)
        ${sites ? 'AND v.site_id = ANY($2::int[])' : ''})`, sites ? [id, sites] : [id]);
  if (!src) return res.status(404).json({ error: 'Gateway not found' });
  const range = ({ '2h': '2h', '24h': '24h', '7d': '7d' } as Record<string, string>)[String(req.query.range)] ?? '24h';
  const every = range === '7d' ? '30m' : range === '24h' ? '5m' : '5m';
  const iface = typeof req.query.iface === 'string' ? req.query.iface.slice(0, 64) : '';
  const api = getQueryApi();
  const traffic: { time: string; rx: number; tx: number }[] = [];
  const health: { time: string; cpu: number | null; mem: number | null }[] = [];
  const pivot = (measurement: string, extra: string) => `
    from(bucket: "${bucket}")
      |> range(start: -${range})
      |> filter(fn: (r) => r._measurement == "${measurement}" and r.source_id == ${fluxString(String(id))})
      ${extra}
      |> aggregateWindow(every: ${every}, fn: mean, createEmpty: false)
      |> pivot(rowKey: ["_time"], columnKey: ["_field"], valueColumn: "_value")`;
  try {
    if (iface) {
      await api.collectRows(pivot('gateway_iface', `|> filter(fn: (r) => r.iface == ${fluxString(iface)})`), (row, meta) => {
        traffic.push({ time: meta.get(row, '_time') as string, rx: Number(meta.get(row, 'rx_bps') ?? 0), tx: Number(meta.get(row, 'tx_bps') ?? 0) });
      });
    }
    await api.collectRows(pivot('gateway_health', ''), (row, meta) => {
      const cpu = meta.get(row, 'cpu'); const mem = meta.get(row, 'mem');
      health.push({ time: meta.get(row, '_time') as string, cpu: cpu == null ? null : Number(cpu), mem: mem == null ? null : Number(mem) });
    });
  } catch { /* InfluxDB not available or nothing yet */ }
  res.json({ traffic, health });
});

export default router;
