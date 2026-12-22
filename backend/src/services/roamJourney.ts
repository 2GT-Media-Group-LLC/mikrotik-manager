/**
 * What a client's journey between access points needs besides the log lines:
 * which AP and band each interface is, the signal the pollers read, and
 * whether an AP has the client now. The logic is utils/roamJourney.ts.
 */
import { fluxDuration, fluxString } from '@influxdata/influxdb-client';
import { query } from '../config/database';
import { getQueryApi, bucket } from '../config/influxdb';
import { logSafe } from '../utils/logSafe';
import { siteScopeByDevice, type SiteScope } from '../utils/siteScope';
import { bandOf, buildJourney, type Journey, type Place } from '../utils/roamJourney';
import type { RoamEvent } from '../utils/roaming';

interface Radio { device_id: number; name: string; frequency: number | null; band: string | null; master: string | null }
interface CapRadio { controller_device_id: number; interface_name: string; cap: string | null; cap_id: number | null; current_channel: string | null }

/** "2ghz-ax", "5ghz-a/n/ac" as RouterOS writes a radio's band. */
const bandFromText = (t: string | null): string | null => {
  const m = /^(2|5|6)ghz/i.exec(t ?? '');
  return m ? (m[1] === '2' ? '2.4' : m[1]!) : null;
};

/** Where each device's interfaces are: an AP's own, or for a CAPsMAN controller's, the CAP the radio is in. */
async function places(deviceIds: number[]) {
  const [radios, caps] = await Promise.all([
    query<Radio>(
      `SELECT device_id, name, frequency, band, NULLIF(config_json->>'master-interface', '') AS master
         FROM wireless_interfaces WHERE device_id = ANY($1::int[])`, [deviceIds]),
    query<CapRadio>(
      `SELECT cr.controller_device_id, cr.interface_name, COALESCE(d.name, cr.remote_cap_name) AS cap, cr.matched_device_id AS cap_id, cr.current_channel
         FROM capsman_radios cr LEFT JOIN devices d ON d.id = cr.matched_device_id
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

/** The client's polled signal on each of `deviceIds`; empty when InfluxDB can't be read (the log's own readings are used then). */
async function polledSignals(mac: string, deviceIds: number[], from: Date, to: Date) {
  const out: { at: number; deviceId: number; dbm: number }[] = [];
  if (!deviceIds.length) return out;
  const hours = (to.getTime() - from.getTime()) / 3_600_000;
  // The last of each window, not the mean: an impossible reading has to stay one to be told.
  const every = fluxDuration(hours > 200 ? '5m' : '1m');
  const flux = `
    from(bucket: ${fluxString(bucket)})
      |> range(start: ${from.toISOString()}, stop: ${to.toISOString()})
      |> filter(fn: (r) => r._measurement == "client_presence" and r._field == "signal_strength")
      |> filter(fn: (r) => r.mac_address == ${fluxString(mac)} or r.mac_address == ${fluxString(mac.toLowerCase())})
      |> group(columns: ["device_id"])
      |> aggregateWindow(every: ${every}, fn: last, createEmpty: false, timeSrc: "_start")`;
  try {
    const wanted = new Set(deviceIds);
    await getQueryApi().collectRows(flux, (row, meta) => {
      const deviceId = Number(meta.get(row, 'device_id'));
      const v = Number(meta.get(row, '_value'));
      if (wanted.has(deviceId) && Number.isFinite(v)) out.push({ at: new Date(meta.get(row, '_time') as string).getTime(), deviceId, dbm: Math.round(v) });
    });
  } catch (err) {
    console.error('[clients/roaming] signal history of %s: %s', logSafe(mac), logSafe((err as Error).message));
  }
  return out.sort((a, b) => a.at - b.at);
}

export async function clientJourney(
  mac: string, events: RoamEvent[], from: Date, to: Date, site: SiteScope,
): Promise<{ journey: Journey; online: boolean }> {
  const deviceIds = [...new Set(events.map((e) => e.deviceId).filter((d): d is number => d != null))];
  const scope = siteScopeByDevice(site, 'device_id');
  const [place, signals, now] = await Promise.all([
    places(deviceIds),
    polledSignals(mac, deviceIds, from, to),
    query<{ online: boolean | null; last_seen: string | null }>(
      `SELECT bool_or(active) AS online, MAX(last_seen) AS last_seen FROM clients
        WHERE mac_address = ANY($1::text[]) AND client_type = 'wireless' ${scope ? `AND ${scope}` : ''}`, [[mac, mac.toLowerCase()]]),
  ]);
  const online = now[0]?.online === true;
  return {
    online,
    journey: buildJourney(events, place, { from, to, signals, online, lastSeen: now[0]?.last_seen ? new Date(now[0].last_seen) : null }),
  };
}
