/**
 * A BFD configuration row to add, checked (#629): RouterOS 7's
 * /routing/bfd/configuration. Which interfaces (or all) and, optionally,
 * which peer addresses run BFD, and how fast.
 */
const IFACE = /^[A-Za-z0-9][A-Za-z0-9._@/:-]{0,63}$/;
const PREFIX4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}(\/([0-9]|[12]\d|3[0-2]))?$/;
const PREFIX6 = /^[0-9A-Fa-f:]{2,39}(\/(\d|[1-9]\d|1[01]\d|12[0-8]))?$/;
/** "200ms", "1s", or a bare number of milliseconds. */
const INTERVAL = /^(\d{1,6})(ms|s)?$/;

const list = (v: unknown): string[] => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);

function interval(v: unknown, label: string): string | { error: string } | null {
  const t = String(v ?? '').trim();
  if (!t) return null;
  const m = INTERVAL.exec(t);
  if (!m) return { error: `${label} must be a time such as 200ms or 1s` };
  const ms = Number(m[1]) * (m[2] === 's' ? 1000 : 1);
  if (ms < 10 || ms > 60_000) return { error: `${label} must be between 10ms and 60s` };
  return m[2] ? t : `${t}ms`;
}

export function parseBfdConfig(body: Record<string, unknown>): Record<string, string> | { error: string } {
  const out: Record<string, string> = {};
  const ifaces = list(body.interfaces);
  if (!ifaces.length) return { error: 'Choose the interfaces BFD runs on, or all' };
  if (ifaces.some((i) => !IFACE.test(i))) return { error: 'Interfaces must be interface names, separated by commas' };
  out.interfaces = ifaces.join(',');
  const addrs = list(body.addresses);
  if (addrs.some((a) => !PREFIX4.test(a) && !(a.includes(':') && PREFIX6.test(a)))) return { error: 'Addresses must be IP addresses or prefixes, separated by commas' };
  if (addrs.length) out.addresses = addrs.join(',');
  for (const [key, label] of [['min_rx', 'Minimum receive interval'], ['min_tx', 'Minimum send interval']] as const) {
    const v = interval(body[key], label);
    if (v && typeof v === 'object') return v;
    if (v) out[key.replace('_', '-')] = v;
  }
  if (body.multiplier !== undefined && String(body.multiplier).trim() !== '') {
    const n = Number(body.multiplier);
    if (!Number.isInteger(n) || n < 1 || n > 255) return { error: 'Multiplier must be a whole number from 1 to 255' };
    out.multiplier = String(n);
  }
  const vrf = String(body.vrf ?? '').trim();
  if (vrf) {
    if (!IFACE.test(vrf)) return { error: 'VRF is not a valid name' };
    out.vrf = vrf;
  }
  if (body.disabled !== undefined) out.disabled = body.disabled === true || body.disabled === 'yes' || body.disabled === 'true' ? 'yes' : 'no';
  return out;
}
