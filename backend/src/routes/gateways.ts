import { Router, type Request } from 'express';
import { requireAuth, requireWrite } from '../middleware/auth';
import { activeSite, writableScope } from '../middleware/site';
import { query, queryOne } from '../config/database';
import { siteList } from '../utils/siteScope';
import { getQueryApi, bucket } from '../config/influxdb';
import { fluxString } from '@influxdata/influxdb-client';
import { configOf, readWalk, type SourceRow } from '../services/clientIpSources';
import { walkFile } from '../utils/snmpWalkFile';
import type { GatewayStatus } from '../utils/snmpGateway';
import { logSafe } from '../utils/logSafe';
import { answerWithTask, answerTaskStatus } from '../services/deviceTasks';

/**
 * SNMP devices (#607; Devices, in their role's collection): third-party
 * gateways, switches, access points and others, stored as client IP sources,
 * with what their standard SNMP says about themselves
 * (services/clientIpSources.ts readGatewayStatus).
 */
const router = Router();
router.use(requireAuth);

/**
 * GET /api/gateways — every SNMP device in view, whatever its role, and its
 * latest status. One device serving several sites is a source on each: shown
 * once, by address, with its sites and source ids. Each source's status is its
 * own, read with its own credentials: an address alone never shows another
 * site's (an address is only what someone typed, and private ones repeat).
 */
router.get('/', async (req, res) => {
  const sites = siteList(activeSite(req));
  const rows = await query<{
    id: number; name: string | null; address: string; site_id: number; site_name: string | null; enabled: boolean; role: string;
    last_run_at: string | null; last_error: string | null; status: unknown; read_at: string | null; status_id: number | null;
  }>(
    `SELECT s.id, s.name, s.address, s.site_id, st.name AS site_name, s.enabled, s.role, s.last_run_at, s.last_error,
            g.status, g.read_at, g.source_id AS status_id
       FROM client_ip_sources s LEFT JOIN sites st ON st.id = s.site_id
       LEFT JOIN gateway_status g ON g.source_id = s.id
      ${sites ? 'WHERE s.site_id = ANY($1::int[])' : ''}
      ORDER BY s.id`, sites ? [sites] : []);
  const byAddress = new Map<string, Record<string, unknown> & { sites: { id: number; name: string | null }[]; source_ids: number[] }>();
  for (const r of rows) {
    const k = r.address.toLowerCase();
    const g = byAddress.get(k);
    if (!g) {
      byAddress.set(k, {
        id: r.status_id ?? r.id, name: r.name, address: r.address, enabled: r.enabled, role: r.role, last_run_at: r.last_run_at,
        last_error: r.last_error, status: r.status, read_at: r.read_at, sites: [{ id: r.site_id, name: r.site_name }], source_ids: [r.id],
      });
    } else {
      g.sites.push({ id: r.site_id, name: r.site_name });
      g.source_ids.push(r.id);
      // Any source still working counts; an error shows only if they all fail.
      if (!r.last_error) g.last_error = null;
      g.enabled = g.enabled || r.enabled;
      // Shown with a source that has read something, if the first hasn't.
      if (g.status == null && r.status != null) Object.assign(g, { id: r.status_id ?? r.id, status: r.status, read_at: r.read_at });
    }
  }
  res.json([...byAddress.values()].sort((a, b) => String(a.name ?? a.address).localeCompare(String(b.name ?? b.address))));
});

/** GET /api/gateways/:id/history?range=2h|24h|7d&iface= — one interface's traffic, and CPU, memory and an access point's clients. */
router.get('/:id/history', async (req, res) => {
  const id = Number(req.params.id);
  const sites = siteList(activeSite(req));
  // The source itself must be in view: its history is its own reads.
  const src = await queryOne<{ id: number }>(
    `SELECT s.id FROM client_ip_sources s WHERE s.id = $1 ${sites ? 'AND s.site_id = ANY($2::int[])' : ''}`, sites ? [id, sites] : [id]);
  if (!src) return res.status(404).json({ error: 'Gateway not found' });
  const range = ({ '2h': '2h', '24h': '24h', '7d': '7d' } as Record<string, string>)[String(req.query.range)] ?? '24h';
  const every = range === '7d' ? '30m' : range === '24h' ? '5m' : '5m';
  const iface = typeof req.query.iface === 'string' ? req.query.iface.slice(0, 64) : '';
  const api = getQueryApi();
  const traffic: { time: string; rx: number; tx: number }[] = [];
  const health: { time: string; cpu: number | null; mem: number | null; clients: number | null }[] = [];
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
      const cpu = meta.get(row, 'cpu'); const mem = meta.get(row, 'mem'); const clients = meta.get(row, 'clients');
      health.push({
        time: meta.get(row, '_time') as string, cpu: cpu == null ? null : Number(cpu), mem: mem == null ? null : Number(mem),
        clients: clients == null ? null : Math.round(Number(clients)),
      });
    });
  } catch { /* InfluxDB not available or nothing yet */ }
  res.json({ traffic, health });
});

/** Gateways being walked now, by address: one walk at a time each. */
const walking = new Set<string>();

/**
 * The SNMP device `id`, if it's in a site the caller may write to: a walk
 * reads the whole agent with the source's own saved credentials.
 */
async function walkSource(req: Request): Promise<SourceRow | null> {
  const id = Number(req.params.id);
  const sites = siteList(writableScope(req));
  if (sites && !sites.length) return null;
  return queryOne<SourceRow>(
    `SELECT s.* FROM client_ip_sources s WHERE s.id = $1 ${sites ? 'AND s.site_id = ANY($2::int[])' : ''}`, sites ? [id, sites] : [id]);
}

/** The walk of one SNMP device as a masked text file, and the file's name. */
async function walkOf(src: SourceRow): Promise<{ filename: string; content: string }> {
  const cfg = configOf(src);
  const status = (await queryOne<{ status: GatewayStatus }>(`SELECT status FROM gateway_status WHERE source_id = $1`, [src.id]))?.status;
  const { rows, complete } = await readWalk(cfg);
  if (!rows.length) throw Object.assign(new Error('The gateway gave nothing back.'), { httpStatus: 502 });
  const sysName = rows.find((r) => r.oid === '1.3.6.1.2.1.1.5.0');
  const name = sysName ? String(Buffer.isBuffer(sysName.value) ? sysName.value.toString('utf8') : sysName.value).trim() : status?.system.name ?? '';
  const words = [
    ...(cfg.community ? [{ find: cfg.community, put: '(community)' }] : []),
    ...(cfg.v3_user ? [{ find: cfg.v3_user, put: '(user)' }] : []),
    ...(name ? [{ find: name, put: '(name)' }, { find: name.split('.')[0], put: '(name)' }] : []),
  ];
  const idn = status?.identity;
  const agent = idn ? [idn.vendor, idn.product, idn.model].filter(Boolean).join(' ') || null : null;
  const content = walkFile(rows, { at: new Date(), agent, objectId: idn?.objectId ?? status?.system.objectId ?? null, complete, addresses: [src.address], words });
  const slug = (agent ?? 'gateway').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'gateway';
  return { filename: `snmp-walk-${slug}-${new Date().toISOString().slice(0, 10)}.txt`, content };
}

/**
 * POST /api/gateways/:id/walk — everything the device publishes over SNMP, as
 * a file to attach to an issue asking for deeper support for its make and
 * model, with addresses and names masked (utils/snmpWalkFile.ts). Up to two
 * minutes, longer than a proxy in front of the manager may wait (a 504 on a
 * Huawei switch, #607), so a walk still going after a short wait is answered
 * 202 and followed with GET .../walk/status. Operators and admins: it reads
 * the whole agent.
 */
router.post('/:id/walk', requireWrite, async (req, res) => {
  const src = await walkSource(req);
  if (!src) return res.status(404).json({ error: 'Gateway not found' });
  const key = src.address.toLowerCase();
  if (walking.has(key)) return res.status(409).json({ error: 'A walk of this gateway is already running. Wait for it to finish.' });
  walking.add(key);
  await answerWithTask(res, `snmp-walk:${src.id}`, () => walkOf(src), {
    failure: (err) => {
      console.warn(`[gateways] walk of source ${src.id}: ${logSafe((err as Error).message)}`);
      const httpStatus = (err as { httpStatus?: number }).httpStatus;
      return { httpStatus: httpStatus ?? 502, error: httpStatus ? (err as Error).message : `The walk failed: ${(err as Error).message}` };
    },
    stillRunning: { message: 'Still reading the device.' },
    onSettled: () => walking.delete(key),
  });
});

router.get('/:id/walk/status', requireWrite, async (req, res) => {
  const src = await walkSource(req);
  if (!src) return res.status(404).json({ error: 'Gateway not found' });
  answerTaskStatus(res, `snmp-walk:${src.id}`, 'a walk');
});

export default router;
