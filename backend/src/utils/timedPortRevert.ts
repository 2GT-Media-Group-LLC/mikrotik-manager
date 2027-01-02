/**
 * Timed port changes (#580): a port VLAN change that the switch itself puts
 * back at a set time, so it still happens if MikroMan is down.
 *
 * The port's settings and its VLAN memberships are read before and after the
 * change. The revert script puts back only what the change touched: the
 * bridge port's pvid, frame-types and ingress-filtering, and this port's place
 * in each bridge VLAN row, by row id. Other ports in the same rows, and
 * anything else changed on the switch in the meantime, are left alone, which
 * a whole-menu restore (Change Guard's) would not do a day later.
 *
 * Pure: the route and TimedChangeService do the reading and writing.
 */
import { rosQuote } from '../services/changeGuard/scriptRestore';

type Row = Record<string, string | undefined>;
export type PortRole = 'tagged' | 'untagged' | null;

export interface PortVlanState {
  /** The bridge port row; null when the port isn't in a bridge. */
  portId: string | null;
  bridge: string | null;
  pvid: string | null;
  frameTypes: string | null;
  ingressFiltering: string | null;
  /** Static VLAN rows of the port's bridge: this port's role in each, by row id. */
  rows: Record<string, { vlanIds: string; role: PortRole }>;
}

/** RouterOS lists come as "a,b" from the API. */
const list = (v: string | undefined): string[] => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

export function portVlanState(bridgePorts: Row[], vlanRows: Row[], port: string): PortVlanState {
  const bp = bridgePorts.find((r) => r['interface'] === port && r['dynamic'] !== 'true');
  const bridge = bp?.['bridge'] ?? null;
  const rows: PortVlanState['rows'] = {};
  if (bridge) {
    for (const r of vlanRows) {
      const id = r['.id'];
      if (!id || r['bridge'] !== bridge || r['dynamic'] === 'true') continue;
      const role: PortRole = list(r['tagged']).includes(port) ? 'tagged' : list(r['untagged']).includes(port) ? 'untagged' : null;
      rows[id] = { vlanIds: r['vlan-ids'] ?? '', role };
    }
  }
  return {
    portId: bp?.['.id'] ?? null,
    bridge,
    pvid: bp?.['pvid'] ?? null,
    frameTypes: bp?.['frame-types'] ?? null,
    ingressFiltering: bp?.['ingress-filtering'] ?? null,
    rows,
  };
}

const PORT_FIELDS = [
  ['pvid', 'pvid'],
  ['frameTypes', 'frame-types'],
  ['ingressFiltering', 'ingress-filtering'],
] as const;

/** What the change touched, and so what the revert puts back. */
export interface RevertPlan {
  port: string;
  portId: string | null;
  /** Bridge port properties to set back: RouterOS name → old value. */
  portProps: Record<string, string>;
  /** VLAN rows whose membership of this port changed. created: the change made the row. */
  rows: { id: string; vlanIds: string; role: PortRole; created: boolean }[];
}

export function planPortRevert(port: string, before: PortVlanState, after: PortVlanState): RevertPlan {
  const portProps: Record<string, string> = {};
  if (before.portId && before.portId === after.portId) {
    for (const [key, ros] of PORT_FIELDS) {
      const v = before[key];
      if (v !== null && v !== after[key]) portProps[ros] = v;
    }
  }
  const rows: RevertPlan['rows'] = [];
  const ids = new Set([...Object.keys(before.rows), ...Object.keys(after.rows)]);
  for (const id of ids) {
    const b = before.rows[id];
    const a = after.rows[id];
    const was = b?.role ?? null;
    const now = a?.role ?? null;
    if (was === now) continue;
    rows.push({ id, vlanIds: (b ?? a).vlanIds, role: was, created: !b });
  }
  return { port, portId: before.portId, portProps, rows };
}

export const planIsEmpty = (p: RevertPlan): boolean => Object.keys(p.portProps).length === 0 && p.rows.length === 0;

const ROS_ID = /^\*[0-9A-Fa-f]+$/;
const bool = (v: string) => (v === 'true' ? 'yes' : v === 'false' ? 'no' : v);

/**
 * The /system script that changes the port back. Every step is wrapped, so one
 * that fails is logged and the rest still run.
 */
export function buildPortRevertScript(plan: RevertPlan, bridge: string, label: string): string {
  const say = (level: 'info' | 'warning', msg: string) => `:log ${level} ${rosQuote(`MikroMan: ${msg}`)}`;
  const p = rosQuote(plan.port);
  const lines: string[] = [`:local p ${p}`];

  const props = Object.entries(plan.portProps);
  if (props.length && plan.portId && ROS_ID.test(plan.portId)) {
    const id = plan.portId;
    lines.push(`:if ([:len [/interface bridge port find where .id=${id}]] > 0) do={ `
      + `:do { /interface bridge port set ${id} ${props.map(([k, v]) => `${k}=${rosQuote(bool(v))}`).join(' ')} } `
      + `on-error={ ${say('warning', `could not set back bridge port ${plan.port} (${label})`)} } } `
      + `else={ ${say('warning', `bridge port ${plan.port} is gone (${label})`)} }`);
  }

  for (const r of plan.rows) {
    if (!ROS_ID.test(r.id)) continue;
    const c = '/interface bridge vlan';
    // Every other member stays; this port goes back to its old list, if any.
    const strip = `:local t [:toarray ""]; :foreach x in=[${c} get ${r.id} tagged] do={ :if ($x != $p) do={ :set t ($t, $x) } }; `
      + `:local u [:toarray ""]; :foreach x in=[${c} get ${r.id} untagged] do={ :if ($x != $p) do={ :set u ($u, $x) } }; `
      + (r.role === 'tagged' ? ':set t ($t, $p); ' : r.role === 'untagged' ? ':set u ($u, $p); ' : '');
    const write = r.created
      // A row the change made: gone again when nothing else is in it.
      ? `:if (([:len $t] + [:len $u]) = 0) do={ ${c} remove ${r.id} } else={ ${c} set ${r.id} tagged=$t untagged=$u }`
      : `${c} set ${r.id} tagged=$t untagged=$u`;
    const failed = say('warning', `could not set back VLAN ${r.vlanIds} on ${plan.port} (${label})`);
    const addBack = r.role
      ? ` else={ :do { ${c} add bridge=${rosQuote(bridge)} vlan-ids=${rosQuote(r.vlanIds)} ${r.role}=$p } on-error={ ${failed} } }`
      : '';
    lines.push(`:if ([:len [${c} find where .id=${r.id}]] > 0) do={ :do { ${strip}${write} } on-error={ ${failed} } }${addBack}`);
  }
  lines.push(say('info', `changed ${plan.port} back (${label})`));
  return lines.join('\n');
}

/** The scheduler's on-event: remove itself, run the revert, remove the script. Fires once. */
export function revertOnEvent(name: string): string {
  const n = rosQuote(name);
  return [
    `/system scheduler remove [find name=${n}]`,
    `:do { /system script run [find name=${n}] } on-error={ :log warning ${rosQuote(`MikroMan: ${name} failed`)} }`,
    `:do { /system script remove [find name=${n}] } on-error={}`,
  ].join('\n');
}

/** What's still not as it was before the change; empty when the revert worked. */
export function revertMismatches(plan: RevertPlan, now: PortVlanState): string[] {
  const out: string[] = [];
  const nowProps: Record<string, string | null> = {
    pvid: now.pvid, 'frame-types': now.frameTypes, 'ingress-filtering': now.ingressFiltering,
  };
  for (const [k, v] of Object.entries(plan.portProps)) {
    if (now.portId !== plan.portId) { out.push(`${plan.port} is no longer the same bridge port`); break; }
    if (nowProps[k] !== v) out.push(`${k} is ${nowProps[k] ?? 'unset'}, not ${v}`);
  }
  for (const r of plan.rows) {
    const role = now.rows[r.id]?.role ?? null;
    if (role !== r.role) out.push(`VLAN ${r.vlanIds}: ${role ?? 'not a member'}, not ${r.role ?? 'not a member'}`);
  }
  return out;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/** The device's wall clock, read as if it were UTC; null when it can't be read. */
export function parseDeviceClock(date: string | undefined, time: string | undefined): number | null {
  const t = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(time ?? '');
  if (!t) return null;
  let y: number, m: number, d: number;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? '');
  const old = /^([a-z]{3})\/(\d{2})\/(\d{4})$/i.exec(date ?? '');
  if (iso) { y = +iso[1]; m = +iso[2] - 1; d = +iso[3]; }
  else if (old && MONTHS.includes(old[1].toLowerCase())) { y = +old[3]; m = MONTHS.indexOf(old[1].toLowerCase()); d = +old[2]; }
  else return null;
  return Date.UTC(y, m, d, +t[1], +t[2], +t[3]);
}

/** "+01:00" or "-05:30" → seconds. */
function offsetSeconds(v: string | undefined): number | null {
  const m = /^([+-])(\d{1,2}):(\d{2})$/.exec(v ?? '');
  return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 3600 + +m[3] * 60) : null;
}

/** Seconds a zone is ahead of UTC at an instant, or null for a zone this runtime doesn't know. */
function zoneOffsetAt(zone: string, at: Date): number | null {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(at).map((p) => [p.type, p.value]));
    const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    return Math.round((wall - Math.floor(at.getTime() / 1000) * 1000) / 1000);
  } catch {
    return null;
  }
}

export interface DeviceStart {
  startDate: string;
  startTime: string;
  /** How far the device clock is from the real time, in seconds; it fires at the right moment regardless. */
  skewSec: number;
}

/**
 * The scheduler start-date and start-time on the device for an instant, in its
 * own date format. The device's wall clock is compared with ours, so a device
 * whose clock is off still fires at the right moment; its time zone, when
 * RouterOS names one, carries a daylight-saving change between now and then.
 */
export function deviceStartFor(
  clock: Row, now: Date, at: Date,
): DeviceStart | null {
  const wall = parseDeviceClock(clock['date'], clock['time']);
  if (wall === null) return null;
  const nowSec = Math.floor(now.getTime() / 1000) * 1000;
  // The device's wall clock minus real UTC: its offset plus any clock error.
  const ahead = Math.round((wall - nowSec) / 1000);
  const zone = clock['time-zone-name'];
  const zoneNow = zone && zone !== 'manual' ? zoneOffsetAt(zone, now) : null;
  const zoneThen = zone && zone !== 'manual' ? zoneOffsetAt(zone, at) : null;
  const offsetNow = zoneNow ?? offsetSeconds(clock['gmt-offset']) ?? ahead;
  const dst = zoneNow !== null && zoneThen !== null ? zoneThen - zoneNow : 0;
  const skewSec = ahead - offsetNow;
  const local = new Date(Math.floor(at.getTime() / 1000) * 1000 + (ahead + dst) * 1000);
  const iso = /^\d{4}-/.test(clock['date'] ?? '');
  const startDate = iso
    ? `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`
    : `${MONTHS[local.getUTCMonth()]}/${pad(local.getUTCDate())}/${local.getUTCFullYear()}`;
  const startTime = `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}`;
  return { startDate, startTime, skewSec };
}

/** A port's settings in words, for the list: "PVID 20, access". */
export function describePortState(s: Pick<PortVlanState, 'pvid' | 'frameTypes'> & Partial<Pick<PortVlanState, 'rows'>>): string {
  const ft = s.frameTypes ?? '';
  // The same names as the port editor (#735): every frame admitted is hybrid
  // once the port is tagged anywhere, and plain access until then.
  const tagged = Object.values(s.rows ?? {}).some((r) => r.role === 'tagged');
  const kind = ft === 'admit-only-untagged-and-priority-tagged' ? 'access'
    : ft === 'admit-only-vlan-tagged' ? 'trunk'
    : ft === 'admit-all' ? (tagged ? 'hybrid' : 'access') : '';
  return `PVID ${s.pvid ?? '1'}${kind ? `, ${kind}` : ''}`;
}

export interface ApiWrite { path: string; params: Record<string, string> }

/**
 * The change back as API writes against the switch as it is now: what Change
 * back now sends, and what Review changes shows. The same steps as the script.
 */
export function revertWrites(plan: RevertPlan, ports: Row[], vlanRows: Row[], bridge: string): ApiWrite[] {
  const out: ApiWrite[] = [];
  const props = Object.entries(plan.portProps);
  if (props.length && plan.portId && ports.some((p) => p['.id'] === plan.portId)) {
    out.push({ path: '/interface/bridge/port/set', params: { '.id': plan.portId, ...Object.fromEntries(props) } });
  }
  for (const r of plan.rows) {
    const cur = vlanRows.find((v) => v['.id'] === r.id);
    if (!cur) {
      if (r.role) out.push({ path: '/interface/bridge/vlan/add', params: { bridge, 'vlan-ids': r.vlanIds, [r.role]: plan.port } });
      continue;
    }
    const t = list(cur['tagged']).filter((x) => x !== plan.port);
    const u = list(cur['untagged']).filter((x) => x !== plan.port);
    if (r.role === 'tagged') t.push(plan.port);
    if (r.role === 'untagged') u.push(plan.port);
    if (r.created && !t.length && !u.length) {
      out.push({ path: '/interface/bridge/vlan/remove', params: { '.id': r.id } });
    } else {
      out.push({ path: '/interface/bridge/vlan/set', params: { '.id': r.id, tagged: t.join(','), untagged: u.join(',') } });
    }
  }
  return out;
}

/**
 * The planned fields the port no longer has as the timed change left them:
 * someone changed it again after it was set (#700). Empty when every planned
 * field is still as the change set it, or already back as it was.
 */
export function changedSince(plan: RevertPlan, after: PortVlanState, now: PortVlanState): string[] {
  const out: string[] = [];
  const nowProps: Record<string, string | null> = {
    pvid: now.pvid, 'frame-types': now.frameTypes, 'ingress-filtering': now.ingressFiltering,
  };
  const afterProps: Record<string, string | null> = {
    pvid: after.pvid, 'frame-types': after.frameTypes, 'ingress-filtering': after.ingressFiltering,
  };
  if (now.portId === plan.portId) {
    for (const [k, was] of Object.entries(plan.portProps)) {
      const v = nowProps[k];
      if (v !== was && v !== afterProps[k]) out.push(`${k} ${v ?? 'unset'} (the change set ${afterProps[k] ?? 'unset'})`);
    }
  }
  for (const r of plan.rows) {
    const role = now.rows[r.id]?.role ?? null;
    const set = after.rows[r.id]?.role ?? null;
    if (role !== r.role && role !== set) out.push(`VLAN ${r.vlanIds} ${role ?? 'not a member'} (the change made it ${set ?? 'not a member'})`);
  }
  return out;
}

/**
 * What the switch's log says about a timed change's script, from the lines it
 * writes (buildPortRevertScript, revertOnEvent): whether it ran, and the steps
 * that failed. ran is null when the log has nothing on it, either way.
 */
export function revertLogSummary(messages: string[], name: string, label: string): { ran: boolean | null; failed: string[] } {
  const tag = `(${label})`;
  const failed: string[] = [];
  let ran: boolean | null = null;
  for (const m of messages) {
    if (m === `MikroMan: ${name} failed`) { ran = true; failed.push('the script stopped with an error'); continue; }
    if (!m.startsWith('MikroMan: ') || !m.endsWith(tag)) continue;
    ran = true;
    const what = m.slice('MikroMan: '.length, -tag.length).trim();
    if (!/^changed .* back$/.test(what)) failed.push(what);
  }
  return { ran, failed: [...new Set(failed)] };
}
