/**
 * The link speed drop alert (D85); see utils/linkSpeed for the rules. Each
 * slow poll records a port's rate and duplex (collectInterfaces); this checks
 * the running Ethernet ports every 5 minutes. Off by default, cooldown per port.
 */
import { query } from '../config/database';
import { alertService } from './AlertService';
import { linkSpeedProblem, rateMbps, USUAL_RESET_DAYS } from '../utils/linkSpeed';

/**
 * Keep a port's usual speed: raised to a faster rate, renewed at the same
 * rate, and replaced by a slower one only after it has been slower for
 * USUAL_RESET_DAYS. Called from the slow poll for each running port.
 */
export async function recordLinkRate(deviceId: number, name: string, rate: string | null | undefined): Promise<void> {
  const mbps = rateMbps(rate);
  if (mbps == null) return;
  await query(
    `UPDATE interfaces SET usual_rate_mbps = $3, usual_rate_at = NOW()
      WHERE device_id = $1 AND name = $2
        AND (usual_rate_mbps IS NULL OR $3 >= usual_rate_mbps
             OR usual_rate_at < NOW() - make_interval(days => $4))`,
    [deviceId, name, mbps, USUAL_RESET_DAYS],
  );
}

export async function checkLinkSpeeds(): Promise<void> {
  const rule = await alertService.getRule('link_speed_drop');
  if (!rule?.enabled) return;
  const rows = await query<{
    device_id: number; device_name: string; name: string; comment: string | null;
    link_rate: string | null; usual_rate_mbps: number | null; full_duplex: boolean | null;
  }>(
    `SELECT i.device_id, d.name AS device_name, i.name, i.comment, i.link_rate, i.usual_rate_mbps, i.full_duplex
       FROM interfaces i JOIN devices d ON d.id = i.device_id
      WHERE i.running AND NOT i.disabled AND d.status = 'online'
        AND i.link_rate IS NOT NULL
        AND i.updated_at > NOW() - INTERVAL '30 minutes'`,
  );
  for (const r of rows) {
    const problem = linkSpeedProblem({ rateMbps: rateMbps(r.link_rate), usualMbps: r.usual_rate_mbps, fullDuplex: r.full_duplex });
    if (!problem) continue;
    const deviceName = r.device_name.trim();
    const port = r.comment ? `${r.name} (${r.comment})` : r.name;
    await alertService.dispatch(
      'link_speed_drop',
      `${port} on ${deviceName} ${problem}. Usually a damaged cable, a bad connector or a PoE injector; `
        + 'check the cable and both ends.',
      { deviceId: r.device_id, deviceName, cooldownKey: `link_speed_drop:${r.device_id}:${r.name}` },
    );
  }
}
