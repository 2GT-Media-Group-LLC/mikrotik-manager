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

/** GET /api/gateways — every SNMP gateway in view and its latest status. */
router.get('/', async (req, res) => {
  const sites = siteList(activeSite(req));
  const rows = await query(
    `SELECT s.id, s.name, s.address, s.site_id, st.name AS site_name, s.enabled, s.last_run_at, s.last_error,
            g.status, g.read_at
       FROM client_ip_sources s LEFT JOIN sites st ON st.id = s.site_id LEFT JOIN gateway_status g ON g.source_id = s.id
      ${sites ? 'WHERE s.site_id = ANY($1::int[])' : ''}
      ORDER BY lower(COALESCE(s.name, s.address))`, sites ? [sites] : []);
  res.json(rows);
});

/** GET /api/gateways/:id/history?range=2h|24h|7d&iface= — one interface's traffic, and CPU and memory. */
router.get('/:id/history', async (req, res) => {
  const id = Number(req.params.id);
  const sites = siteList(activeSite(req));
  const src = await queryOne<{ id: number; site_id: number }>(`SELECT id, site_id FROM client_ip_sources WHERE id = $1`, [id]);
  if (!src || (sites && !sites.includes(src.site_id))) return res.status(404).json({ error: 'Gateway not found' });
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
