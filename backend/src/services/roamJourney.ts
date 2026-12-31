/**
 * What a client's journey between access points needs besides the log lines:
 * which AP and band each interface is, the signal the pollers read, and
 * whether an AP has the client now. The logic is utils/roamJourney.ts.
 */
import { fluxDuration, fluxString } from '@influxdata/influxdb-client';
import { query } from '../config/database';
import { getQueryApi, bucket } from '../config/influxdb';
import { logSafe } from '../utils/logSafe';
import { siteScopeByDevice, siteScopeByNullableDevice, siteScopeDevices, type SiteScope } from '../utils/siteScope';
import { bandOf, buildJourney, type Journey, type Place } from '../utils/roamJourney';
import { parseRoamLine, type RoamEvent } from '../utils/roaming';
import { signalOverTime, trustedReadings, type SignalPoint } from '../utils/signalReadings';

/** Log lines read for one client. */
const ROAM_EVENTS_MAX = 10_000;

/**
 * A client's wireless and DHCP log lines, oldest first, from a day before
 * `from`, to know where it already was then. The newest are kept when there
 * are too many (`truncatedBefore`): this used to keep the oldest, and a busy
 * client's last days went missing.
 */
export async function roamLog(mac: string, from: Date, site: SiteScope) {
  const scope = siteScopeByNullableDevice(site, 'e.device_id');
  // Time-bounded first so the scan stays small: most of an events table is
  // login noise. Wireless lines start with the MAC, DHCP lines carry it mid-string.
  const rows = (await query<{ event_time: string; message: string; device_id: number | null; device_name: string | null }>(
    `SELECT e.event_time, e.message, e.device_id, d.name AS device_name
     FROM events e
     LEFT JOIN devices d ON d.id = e.device_id
     WHERE e.event_time > $2::timestamptz - INTERVAL '24 hours'
       AND (e.message ILIKE $1 || '@%' OR e.message ILIKE '%for ' || $1 || '%')
       ${scope ? `AND ${scope}` : ''}
     ORDER BY e.event_time DESC, e.id DESC
     LIMIT ${ROAM_EVENTS_MAX}`,
    [mac, from.toISOString()]
  )).reverse();
  const lines = rows
    .map((r) => ({ message: r.message, event: parseRoamLine(r.message, new Date(r.event_time).toISOString(), r.device_name, r.device_id) }))
    .filter((r): r is { message: string; event: RoamEvent } => r.event !== null && r.event.mac === mac);
  const first = rows[0] && new Date(rows[0].event_time);
  return { lines, truncatedBefore: rows.length === ROAM_EVENTS_MAX && first && first > from ? first.toISOString() : null };
}

interface Radio { device_id: number; name: string; frequency: number | null; band: string | null; master: string | null }
interface CapRadio { controller_device_id: number; interface_name: string; cap: string | null; cap_id: number | null; current_channel: string | null }

/** "2ghz-ax", "5ghz-a/n/ac" as RouterOS writes a radio's band. */
const bandFromText = (t: string | null): string | null => {
  const m = /^(2|5|6)ghz/i.exec(t ?? '');
  return m ? (m[1] === '2' ? '2.4' : m[1]!) : null;
};

/**
 * Where each device's interfaces are: an AP's own, or for a CAPsMAN
 * controller's, the CAP the radio is in. A CAP in a site the request doesn't
 * cover goes by what the controller calls it.
 */
async function places(deviceIds: number[], site: SiteScope) {
  const capScope = siteScopeDevices(site, 'd');
  const [radios, caps] = await Promise.all([
    query<Radio>(
      `SELECT device_id, name, frequency, band, NULLIF(config_json->>'master-interface', '') AS master
         FROM wireless_interfaces WHERE device_id = ANY($1::int[])`, [deviceIds]),
    query<CapRadio>(
      `SELECT cr.controller_device_id, cr.interface_name, COALESCE(d.name, cr.remote_cap_name) AS cap, d.id AS cap_id, cr.current_channel
         FROM capsman_radios cr LEFT JOIN devices d ON d.id = cr.matched_device_id ${capScope ? `AND ${capScope}` : ''}
        WHERE cr.controller_device_id = ANY($1::int[]) AND NOT cr.local`, [deviceIds]),
  ]);
  const radio = new Map(radios.map((r) => [`${r.device_id}|${r.name}`, r]));
  const cap = new Map(caps.map((c) => [`${c.controller_device_id}|${c.interface_name}`, c]));
  return (e: RoamEvent, iface: string | null, freq: number | null): Place => {
    const own = radio.get(`${e.deviceId}|${iface}`);
    // A virtual AP (a guest SSID) is on its master's radio.
    const on = cap.get(`${e.deviceId}|${iface}`) ?? cap.get(`${e.deviceId}|${own?.master}`);
    const band = bandOf(freq) ?? bandOf(own?.frequency) ?? bandFromText(own?.band ?? null)
      ?? bandOf(Number(/^\d{4}/.exec(on?.current_channel ?? '')?.[0]) || null);
    if (on?.cap) return { key: on.cap_id != null ? String(on.cap_id) : `cap:${on.cap}`, ap: on.cap, deviceId: on.cap_id, band };
    return { key: String(e.deviceId ?? e.deviceName), ap: e.deviceName ?? 'Unknown access point', deviceId: e.deviceId, band };
  };
}

/** The client's polled signal on each of the devices `wanted` (null: any); empty when InfluxDB can't be read (the log's own readings are used then). */
async function polledSignals(mac: string, wanted: Set<number> | null, from: Date, to: Date) {
  const out: { at: number; deviceId: number; dbm: number }[] = [];
  if (wanted?.size === 0) return out;
  const hours = (to.getTime() - from.getTime()) / 3_600_000;
  // The last of each window, not the mean: an impossible reading has to stay one
  // to be told. With its own time, or the minute of a move counts for the wrong AP.
  const every = fluxDuration(hours > 200 ? '5m' : '1m');
  const flux = `
    from(bucket: ${fluxString(bucket)})
      |> range(start: ${from.toISOString()}, stop: ${to.toISOString()})
      |> filter(fn: (r) => r._measurement == "client_presence" and r._field == "signal_strength")
      |> filter(fn: (r) => r.mac_address == ${fluxString(mac)} or r.mac_address == ${fluxString(mac.toLowerCase())})
      |> group(columns: ["device_id"])
      |> window(every: ${every})
      |> last()`;
  try {
    await getQueryApi().collectRows(flux, (row, meta) => {
      const deviceId = Number(meta.get(row, 'device_id'));
      const v = Number(meta.get(row, '_value'));
      if ((!wanted || wanted.has(deviceId)) && Number.isFinite(v)) out.push({ at: new Date(meta.get(row, '_time') as string).getTime(), deviceId, dbm: Math.round(v) });
    });
  } catch (err) {
    console.error('[clients/roaming] signal history of %s: %s', logSafe(mac), logSafe((err as Error).message));
  }
  return out.sort((a, b) => a.at - b.at);
}

export async function clientJourney(
  mac: string, events: RoamEvent[], from: Date, to: Date, site: SiteScope, readings?: Awaited<ReturnType<typeof polledSignals>>,
): Promise<{ journey: Journey; online: boolean }> {
  const deviceIds = [...new Set(events.map((e) => e.deviceId).filter((d): d is number => d != null))];
  const scope = siteScopeByDevice(site, 'device_id');
  const [place, signals, now] = await Promise.all([
    places(deviceIds, site),
    readings ?? polledSignals(mac, new Set(deviceIds), from, to),
    query<{ online: boolean | null; last_seen: string | null }>(
      // A row turns wired when only a bridge entry is left; when it was last on Wi-Fi stays (#712).
      `SELECT bool_or(active AND client_type = 'wireless') AS online, MAX(COALESCE(wifi_seen_at, last_seen)) AS last_seen FROM clients
        WHERE mac_address = ANY($1::text[]) AND (client_type = 'wireless' OR wifi_seen_at IS NOT NULL) ${scope ? `AND ${scope}` : ''}`, [[mac, mac.toLowerCase()]]),
  ]);
  const online = now[0]?.online === true;
  return {
    online,
    journey: buildJourney(events, place, { from, to, signals, online, lastSeen: now[0]?.last_seen ? new Date(now[0].last_seen) : null }),
  };
}

/**
 * A client's signal over the last `hours`, one point per `minutes`, on the AP
 * it was on. Averaged over every AP that listed it, the chart took in the
 * stale reading of one it had left, and impossible ones.
 */
export async function clientSignal(mac: string, hours: number, minutes: number, site: SiteScope): Promise<{ points: SignalPoint[]; leftOut: Journey['summary']['unreadable'] }> {
  const to = new Date();
  const from = new Date(to.getTime() - hours * 3_600_000);
  const scope = siteScopeByDevice(site, 'id');
  const devices = scope ? new Set((await query<{ id: number }>(`SELECT id FROM devices WHERE ${scope}`)).map((d) => d.id)) : null;
  const [{ lines }, readings] = await Promise.all([roamLog(mac, from, site), polledSignals(mac, devices, from, to)]);
  const { journey } = await clientJourney(mac, lines.map((l) => l.event), from, to, site, readings);
  const stays = journey.stays.map((s) => ({ seenBy: s.seenBy, from: Date.parse(s.from), to: s.to ? Date.parse(s.to) : to.getTime() }));
  let i = 0; // readings are asked for in time order, kept ones and then dropped ones
  const on = (at: number): number | null => {
    if (i > 0 && stays[i - 1]!.to > at) i = 0;
    while (i < stays.length && stays[i]!.to < at) i++;
    const s = stays[i];
    return s && s.from <= at ? s.seenBy : null;
  };
  return { points: signalOverTime(trustedReadings(readings), on, minutes * 60_000, to.getTime()), leftOut: journey.summary.unreadable };
}
