/**
 * The "Connect remote site" wizard (#567), as plain functions: which hubs and
 * interfaces can take sites, the site form's checks (the server checks the
 * same), the request bodies, how a site's status reads, and the steps.
 *
 * The site's private key never passes through here except into the script
 * builder's input (scriptInput): the bodies sent to the manager carry only
 * its public key, and the wizard's state has no key at all.
 */
import type {
  RemoteSite, RemoteSiteAddBody, RemoteSiteCreateBody, RemoteSiteCreateResponse, RemoteSiteForwardingResponse, RemoteSiteHub,
  RemoteSiteRemoveResponse, RemoteSiteScriptValues, RemoteSiteStatus,
} from '../services/api';
import { REMOTE_SITE_DEFAULTS, remoteSiteServiceObject, type RemoteSiteObject, type RemoteSiteScriptInput } from './remoteSiteScript';
import { endpointWithPort } from './wireguardClientConf';
import { portFieldError } from './apiTls';
import { apiErrorMessage } from './apiError';

const CONTROL = /[\x00-\x1f\x7f]/; // eslint-disable-line no-control-regex

function ipv4(s: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const octets = m.slice(1);
  if (octets.some((o) => Number(o) > 255 || (o.length > 1 && o.startsWith('0')))) return null;
  return octets.reduce((n, o) => n * 256 + Number(o), 0);
}

function ipv6(s: string): boolean {
  if (!/^[0-9A-Fa-f:.]+$/.test(s) || !s.includes(':')) return false;
  try {
    new URL(`http://[${s}]/`);
    return true;
  } catch {
    return false;
  }
}

/** The IPv4 subnet of an address with its prefix ("10.255.0.1/24" → "10.255.0.0/24"); null otherwise. */
export function ipv4Subnet(cidr: string): string | null {
  const m = /^([^/]+)\/(\d{1,2})$/.exec(cidr.trim());
  const ip = m ? ipv4(m[1]) : null;
  const prefix = m ? Number(m[2]) : NaN;
  if (ip === null || !(prefix >= 0 && prefix <= 32)) return null;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const net = (ip & mask) >>> 0;
  return `${[24, 16, 8, 0].map((s) => (net >>> s) & 255).join('.')}/${prefix}`;
}

// ─── Step 1: the hub ──────────────────────────────────────────────────────────

/** One WireGuard interface of a hub that sites could dial, and why it can't when it can't. */
export interface HubOption {
  key: string;
  hubId: number;
  hubName: string;
  iface: string;
  listenPort: number | null;
  /** The subnet sites get their addresses in (the first IPv4 address's). */
  subnet: string | null;
  ipv4Addresses: string[];
  /** Why it can't take sites; null when it can. */
  problem: string | null;
  warnings: string[];
}

/** A hub's interfaces as choices; one blocked choice when the hub has none to offer. */
export function hubOptions(hub: RemoteSiteHub): HubOption[] {
  const base = { hubId: hub.device_id, hubName: hub.name };
  if (hub.interfaces.length === 0) {
    const problem = hub.problem
      ?? (hub.refreshing ? `Reading ${hub.name}…`
        : hub.error ? `Couldn't read ${hub.name}: ${hub.error}` : `${hub.name} has no WireGuard interface.`);
    return [{ ...base, key: `${hub.device_id}:`, iface: '', listenPort: null, subnet: null, ipv4Addresses: [], problem, warnings: [] }];
  }
  return hub.interfaces.map((i) => {
    const v4 = i.addresses.filter((a) => !a.includes(':'));
    const problem = hub.problem
      ?? (i.addresses.length === 0 ? `${i.name} has no address on ${hub.name}. Give it one first, such as 10.255.0.1/24: sites get theirs in its subnet.`
        : v4.length === 0 ? `${i.name} has only IPv6 addresses: IPv6 tunnel addresses aren't supported yet.`
          : !i.listen_port ? `${i.name} has no listen port on ${hub.name}, so sites can't dial it.`
            : !i.public_key ? `${i.name} has no public key on ${hub.name} yet.`
              : null);
    return {
      ...base,
      key: `${hub.device_id}:${i.name}`,
      iface: i.name,
      listenPort: i.listen_port,
      subnet: v4.length ? ipv4Subnet(v4[0]) : null,
      ipv4Addresses: v4,
      problem,
      warnings: i.disabled ? [`${i.name} is disabled on ${hub.name}: sites can't connect until it is enabled.`] : [],
    };
  });
}

/**
 * Whether the hub already forwards the manager's connections and is a jump
 * host: the manager reaches sites through it, so adding a site's router needs
 * both. `label` is the hub's badge; `text` says it in full. Forwarding that
 * couldn't be read is unknown, not off.
 */
export function forwardingState(hub: RemoteSiteHub): { ready: boolean; label: string; text: string } {
  if (hub.forwarding_on === null) return { ready: false, label: 'SSH forwarding unknown', text: `Couldn't read ${hub.name}'s SSH forwarding.` };
  if (!hub.forwarding_on) {
    return { ready: false, label: 'SSH forwarding off', text: `SSH forwarding is off on ${hub.name}, so the manager can't reach sites through it.` };
  }
  if (!hub.jump_host) return { ready: false, label: 'Not a jump host yet', text: `SSH forwarding is on, but ${hub.name} is not a jump host yet.` };
  return { ready: true, label: `Jump host: ${hub.jump_host.name}`, text: `SSH forwarding on · jump host ${hub.jump_host.name}` };
}

// ─── Step 2: the site ─────────────────────────────────────────────────────────

/** Why the name can't be used, or null. The server takes 1 to 100 characters, no control characters. */
export function checkSiteName(name: string): string | null {
  const s = name.trim();
  if (!s) return 'Name the site.';
  if (s.length > 100) return 'Name the site with 1 to 100 characters.';
  if (CONTROL.test(s)) return 'The name has a line break or control character in it.';
  return null;
}

const hostLabel = (l: string): boolean =>
  l.length >= 1 && l.length <= 63 && /^[A-Za-z0-9-]+$/.test(l) && !l.startsWith('-') && !l.endsWith('-');

/** Why the endpoint override can't be used, or null (empty: the hub's own address). */
export function checkEndpoint(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\[.*\]:\d+$/.test(s) || /^[^:]+:\d+$/.test(s)) return 'Leave the port out: sites dial the interface\'s listen port.';
  const bad = 'Enter the host name or IP address sites dial the hub at.';
  if (s.length > 253 || CONTROL.test(s)) return bad;
  if (s.includes(':')) return ipv6(s) ? null : bad;
  if (/^[\d.]+$/.test(s)) return ipv4(s) !== null ? null : bad;
  const labels = s.replace(/\.$/, '').split('.');
  return labels.every(hostLabel) && !/^\d+$/.test(labels[labels.length - 1]) ? null : bad;
}

/** An address sites on the internet can't dial (the server warns the same). */
export function isPrivateAddress(addr: string): boolean {
  const n = ipv4(addr);
  if (n !== null) {
    const a = n >>> 24;
    const b = (n >>> 16) & 255;
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
  }
  return ipv6(addr) && (/^(fc|fd|fe80)/i.test(addr) || addr === '::1');
}

/** What sites will dial: the override, else the hub's address, with the interface's listen port. */
export function endpointInUse(override: string, hubAddress: string, port: number | null): { text: string; private: boolean } {
  const host = override.trim() || hubAddress;
  return { text: endpointWithPort(host, port ? String(port) : undefined), private: isPrivateAddress(host) };
}

export interface SiteForm {
  name: string;
  endpoint: string;
  /** One of the interface's IPv4 addresses, when it has several; '' otherwise. */
  hubAddress: string;
}

export type SiteFormErrors = Partial<Record<keyof SiteForm, string>>;

/** The subnet the site gets its address in: the chosen address's when the interface has several (null until one is chosen). */
export function siteSubnet(option: Pick<HubOption, 'subnet' | 'ipv4Addresses'>, hubAddress: string): string | null {
  if (option.ipv4Addresses.length <= 1) return option.subnet;
  return option.ipv4Addresses.includes(hubAddress) ? ipv4Subnet(hubAddress) : null;
}

/** The site form's errors, field by field: empty when it can be sent. */
export function siteFormErrors(form: SiteForm, option: Pick<HubOption, 'iface' | 'ipv4Addresses'>): SiteFormErrors {
  const out: SiteFormErrors = {};
  const name = checkSiteName(form.name);
  if (name) out.name = name;
  const endpoint = checkEndpoint(form.endpoint);
  if (endpoint) out.endpoint = endpoint;
  if (option.ipv4Addresses.length > 1 && !option.ipv4Addresses.includes(form.hubAddress)) {
    out.hubAddress = `${option.iface} has several IPv4 addresses: choose the subnet sites get theirs in.`;
  }
  return out;
}

export interface SiteBodyInput {
  hubId: number;
  iface: string;
  name: string;
  /** The site's public key: the only key that leaves the browser. */
  publicKey: string;
  siteId: number | null;
  endpoint: string;
  hubAddress: string;
  /** The networks behind the router (#711). */
  subnets?: string[];
}

/** POST /api/remote-sites's body. Built field by field, so nothing else (a private key) can ride along. */
export function createSiteBody(f: SiteBodyInput): RemoteSiteCreateBody {
  const endpoint = f.endpoint.trim();
  const hubAddress = f.hubAddress.trim();
  return {
    hub_device_id: f.hubId,
    wg_interface: f.iface,
    name: f.name.trim(),
    public_key: f.publicKey,
    ...(f.siteId != null ? { site_id: f.siteId } : {}),
    ...(endpoint ? { endpoint } : {}),
    ...(hubAddress ? { hub_address: hubAddress } : {}),
    ...(f.subnets?.length ? { subnets: f.subnets } : {}),
  };
}

// ─── What the guarded writes said ──────────────────────────────────────────────

/** Joins the server's message and a note of ours. */
const say = (message: string | undefined, note: string) => [message, note].filter(Boolean).join(' ');

/**
 * Whether POST /api/remote-sites kept the site, and what to say. `guardNote`
 * is Change Guard's outcome when it needs attention (guardOutcomeMessage's
 * warning), carried to the script step, as this form closes. A failed
 * follow-up or undo (the manager's own part after the hub's change) is an
 * error: the wizard doesn't go on as if the site were ready.
 */
export function createOutcome(
  res: Pick<RemoteSiteCreateResponse, 'message' | 'remote_site' | 'script' | 'warnings' | 'follow_up_failed' | 'undo_failed'>,
  guardNote: string | null,
): { kept: true; warnings: string[] } | { kept: false; tone: 'warn' | 'bad'; message: string } {
  if (res.undo_failed) {
    return { kept: false, tone: 'bad', message: say(res.message, "Change Guard is putting the hub back, but MikroMan couldn't forget the site. "
      + 'Remove it under Remote sites if it is listed, then try again.') };
  }
  if (res.follow_up_failed) {
    return { kept: false, tone: 'bad', message: say(res.message, "The peer was added on the hub, but MikroMan couldn't finish recording the site, "
      + "so its script isn't shown. Remove the site under Remote sites if it is listed, then try again.") };
  }
  if (res.remote_site && res.script) return { kept: true, warnings: [...(res.warnings ?? []), ...(guardNote ? [guardNote] : [])] };
  return { kept: false, tone: 'warn', message: res.message };
}

/**
 * How turning on forwarding went: `good` only when it stands and the hub's
 * jump host was found or made; `bad` when the manager's part failed after
 * it; `warn` when Change Guard is putting the hub back.
 */
export function forwardingOutcome(res: RemoteSiteForwardingResponse): { tone: 'good' | 'warn' | 'bad'; message: string; warnings: string[] } {
  const warnings = res.warnings ?? [];
  if (res.undo_failed) {
    return { tone: 'bad', warnings, message: say(res.message, "Change Guard is putting the hub's SSH settings back, but MikroMan couldn't undo its own part. "
      + "Check the hub's jump host under Security & Access → Credentials → Jump Hosts.") };
  }
  if (res.follow_up_failed) {
    return { tone: 'bad', warnings, message: say(res.message, "SSH forwarding is on, but the hub's jump host couldn't be made or set up, "
      + "so sites can't be reached through it yet. Turn it on again to retry.") };
  }
  if (res.guard?.auto_reverting) return { tone: 'warn', warnings, message: res.message };
  return { tone: 'good', warnings, message: res.message };
}

/** Whether a removal is done (the site is gone), and what to say. */
export function removeOutcome(res: RemoteSiteRemoveResponse): { done: boolean; tone: 'good' | 'warn' | 'bad'; message: string } {
  if (res.undo_failed) {
    return { done: false, tone: 'bad', message: say(res.message, "Change Guard is putting the hub back, but MikroMan couldn't undo its own part. "
      + "Check the site's status, then remove it again.") };
  }
  if (res.follow_up_failed) {
    return { done: false, tone: 'bad', message: say(res.message, "The peer is gone from the hub, but the site couldn't be removed here. Remove it again.") };
  }
  if (res.peer === 'kept' || res.peer === 'unknown') return { done: false, tone: 'warn', message: res.message };
  return { done: true, tone: 'good', message: res.message };
}

/**
 * Why adding the router failed. `gone`: the site was removed meanwhile (404),
 * so the form stops; `retry`: another add of it is running (409
 * already_adding), so trying again shortly may work.
 */
export function addFailure(err: unknown): { message: string; gone: boolean; retry: boolean } {
  const r = (err as { response?: { status?: number; data?: { code?: string } } })?.response;
  if (r?.status === 404) {
    return { gone: true, retry: false, message: "This remote site was removed meanwhile, so its router can't be added. Close this and connect it again." };
  }
  if (r?.status === 409 && r.data?.code === 'already_adding') {
    // The server's words say when to try again (an add that timed out holds the site until it ends).
    return { gone: false, retry: true, message: apiErrorMessage(err, 'This site is already being added as a device. Try again in a moment.') };
  }
  // The router's login through the hub didn't answer in time (site_unreachable), or a proxy gave up first.
  if (r?.status === 504) {
    const data: unknown = r.data;
    const error = data && typeof data === 'object' ? (data as { error?: unknown }).error : undefined;
    return { gone: false, retry: true, message: typeof error === 'string' && error ? error
      : "MikroMan didn't answer in time while logging in to the site router through the hub. Check that the site router's firewall "
        + "accepts API and SSH from the hub's tunnel address above its drop rules (the script places that rule), then try Add again." };
  }
  return { gone: false, retry: false, message: apiErrorMessage(err, 'Couldn’t add the router') };
}

// ─── Step 3: the script ───────────────────────────────────────────────────────

/** The script builder's input: the server's values plus the private key made in this browser. */
export function scriptInput(values: RemoteSiteScriptValues, privateKey: string): RemoteSiteScriptInput {
  return {
    tunnelAddress: values.tunnelAddress,
    hubPublicKey: values.hubPublicKey,
    hubEndpoint: values.hubEndpoint,
    hubPort: values.hubPort,
    hubTunnelAddress: values.hubTunnelAddress,
    ...(values.subnets?.length ? { subnets: values.subnets } : {}),
    privateKey,
  };
}

/** The .rsc download's name. */
export function scriptFileName(siteName: string): string {
  const slug = siteName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug ? `mtm-remote-site-${slug}.rsc` : 'mtm-remote-site.rsc';
}

/** A write the wizard is waiting for: adding the site's peer on the hub, or its router as a device. */
export type WizardPending = 'create' | 'add' | null;

/**
 * Said before closing while something would be lost: the script, with its
 * private key, exists only in this window, or a write is still running
 * (closing doesn't stop it, and a peer added after the dialog closed has a
 * key nobody will see). Null when nothing is lost.
 */
export function closeWarning(step: WizardStep, hasKey: boolean, pending: WizardPending): string | null {
  if (pending === 'create') {
    return "MikroMan is still adding the site's peer on the hub, and closing doesn't stop that. "
      + "The peer may still be added, but the script with this router's private key would never be shown: you would have to remove "
      + 'the site and start over. Close anyway?';
  }
  if (pending === 'add') {
    return "MikroMan is still adding the site router as a device, and closing doesn't stop that. "
      + 'Check the Devices list in a moment. Close anyway?';
  }
  if (step !== 'script' || !hasKey) return null;
  return "The script has this router's private key and is shown only now: MikroMan doesn't keep it. "
    + 'Close anyway? You can resume waiting for the site later, but to see a script again you will have to remove the site and start over.';
}

// ─── Step 4: waiting for the handshake ────────────────────────────────────────

/** Seconds as "12s", "3m 5s", "2h 5m". */
export function formatAgo(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ''}`;
  const m = Math.floor((s % 3600) / 60);
  return `${Math.floor(s / 3600)}h${m ? ` ${m}m` : ''}`;
}

export interface StatusView {
  tone: 'wait' | 'good' | 'bad';
  label: string;
  detail: string;
}

/** How a site's status reads. A changed or missing peer shows the server's reason. */
export function statusView(s: RemoteSiteStatus): StatusView {
  switch (s.state) {
    case 'connected': {
      const when = s.last_handshake_sec !== null ? `Last handshake ${formatAgo(s.last_handshake_sec)} ago${s.endpoint ? ` from ${s.endpoint}` : ''}.` : '';
      const next = s.ready_to_add ? 'Ready to add.' : s.has_device ? 'Added as a device.' : '';
      return { tone: 'good', label: 'Connected', detail: [when, next].filter(Boolean).join(' ') };
    }
    case 'changed':
      return { tone: 'bad', label: 'Peer changed on the hub', detail: s.reason ?? '' };
    case 'missing':
      return { tone: 'bad', label: 'Peer missing on the hub', detail: `${s.reason ?? "The hub has no peer with this site's key."} Remove the site and connect it again.` };
    case 'expired':
      return { tone: 'bad', label: 'Expired', detail: s.reason ?? "The script wasn't run in time, so its peer was removed from the hub. Remove the site and start over." };
    default:
      if (s.last_handshake_sec !== null) {
        return {
          tone: 'wait', label: 'Waiting for a handshake',
          detail: s.reason ?? `The last one was ${formatAgo(s.last_handshake_sec)} ago. Check the site router can reach the hub.`,
        };
      }
      return {
        tone: 'wait', label: 'Waiting for the first handshake',
        detail: s.reason ?? 'Run the script on the site router. This checks the hub every few seconds.',
      };
  }
}

// ─── Step 5: adding the router ────────────────────────────────────────────────

export interface LoginForm {
  name: string;
  presetId: number | null;
  username: string;
  password: string;
  /** Blank: API-SSL first, then the plain API, as Add Device does. */
  apiPort: string;
}

const TUNNEL_PORTS = REMOTE_SITE_DEFAULTS.apiPorts;
const PORTS_ALLOWED = `The API login uses port ${TUNNEL_PORTS.api} (API) or ${TUNNEL_PORTS.apiSsl} (API-SSL); `
  + `the tunnel also opens ${TUNNEL_PORTS.ssh}, but only for SSH.`;

/** What the Add step says about ports: the site router is reached only on those its firewall rule opens. */
export const ADD_PORTS_NOTE = `The script's firewall rule lets the hub reach the site router on TCP ${TUNNEL_PORTS.api} (API), `
  + `${TUNNEL_PORTS.apiSsl} (API-SSL) and ${TUNNEL_PORTS.ssh} (SSH) only, so the API port must be ${TUNNEL_PORTS.api} or ${TUNNEL_PORTS.apiSsl}.`;

const throughTunnel = (port: number) => port === TUNNEL_PORTS.api || port === TUNNEL_PORTS.apiSsl;

/**
 * Why the login can't be sent, or null. `presetPort`: the chosen preset's API
 * port (null: none, so API-SSL then the plain API are tried). The site router
 * is reached only on the ports the script's firewall rule opens (R6).
 */
export function loginErrors(f: LoginForm, presetPort: number | null = null): string | null {
  if (!f.name.trim()) return 'Name the device.';
  if (f.presetId === null && (!f.username.trim() || !f.password)) return 'Pick a credential preset, or enter a username and password.';
  if (f.presetId === null) {
    const bad = portFieldError(f.apiPort, 'API port');
    if (bad) return bad;
    const port = f.apiPort.trim();
    if (port && !throughTunnel(Number(port))) {
      return `API port ${port} can't be used for the site router. ${PORTS_ALLOWED} Use ${TUNNEL_PORTS.api} or ${TUNNEL_PORTS.apiSsl}, or leave it blank.`;
    }
    return null;
  }
  if (presetPort !== null && !throughTunnel(presetPort)) {
    return `The preset's API port, ${presetPort}, can't be used for the site router. ${PORTS_ALLOWED} `
      + `Enter the login here instead, with ${TUNNEL_PORTS.api}, ${TUNNEL_PORTS.apiSsl} or a blank port.`;
  }
  return null;
}

/** POST /api/remote-sites/:id/add's body: a preset, or a login. */
export function addBody(f: LoginForm): RemoteSiteAddBody {
  const base = { name: f.name.trim(), device_type: 'router' as const };
  if (f.presetId !== null) return { ...base, credential_preset_id: f.presetId };
  const port = f.apiPort.trim();
  return { ...base, api_username: f.username.trim(), api_password: f.password, ...(port ? { api_port: Number(port) } : {}) };
}

// ─── The steps ────────────────────────────────────────────────────────────────

export type WizardStep = 'hub' | 'site' | 'script' | 'wait' | 'add' | 'done';

export const WIZARD_STEPS: { id: Exclude<WizardStep, 'done'>; label: string }[] = [
  { id: 'hub', label: 'Hub' },
  { id: 'site', label: 'Site' },
  { id: 'script', label: 'Script' },
  { id: 'wait', label: 'Handshake' },
  { id: 'add', label: 'Add' },
];

/** A site as the wizard keeps it: as listed, or as POST /api/remote-sites returns it (no names). */
export type WizardSite = Omit<RemoteSite, 'hub_name' | 'device_name' | 'state' | 'devices_behind'>
  & Partial<Pick<RemoteSite, 'hub_name' | 'device_name' | 'state' | 'devices_behind'>>;

/**
 * The script's one change to something it didn't make, the hub's address on
 * the API, API-SSL and SSH allowed lists, which removing the site leaves on
 * its router (R2). Null when the site's hub address can't be read.
 */
export function removeServiceNote(hubTunnelAddress: string): RemoteSiteObject | null {
  try {
    return remoteSiteServiceObject(hubTunnelAddress);
  } catch {
    return null;
  }
}

/**
 * Whether a site expired (S10): it didn't connect in time, so its peer was
 * taken off the hub. As listed, or as its latest status says.
 */
export function siteExpired(site: WizardSite, status?: RemoteSiteStatus | null): boolean {
  return site.expired_at != null || site.state === 'expired' || status?.state === 'expired';
}

/**
 * What the Remote sites list offers for a site: `resume` waiting for its
 * handshake, `start_over` (remove it, then connect it again) once it
 * expired, nothing once its router is added.
 */
export function siteAction(site: WizardSite, status?: RemoteSiteStatus | null): 'resume' | 'start_over' | null {
  if (site.has_device || status?.has_device) return null;
  return siteExpired(site, status) ? 'start_over' : 'resume';
}

/** The Remote sites list's chip for a site whose expiry keeps failing; its reason is the chip's title. */
export const EXPIRY_FAILING_CHIP = "Couldn't remove its hub peer yet — retrying";

/**
 * Why a site's expiry keeps failing (S10): its time is up, but its peer
 * couldn't be taken off the hub in three tries or more, so an old script
 * could still connect. From its latest status, else as listed; null when it
 * isn't failing, or once it expired or its router was added.
 */
export function expiryFailingReason(site: WizardSite, status?: RemoteSiteStatus | null): string | null {
  if (siteExpired(site, status) || site.has_device || status?.has_device) return null;
  const latest = status ?? site;
  return latest.expiry_failing ? latest.expiry_failing_reason : null;
}

/** Whether removing a site offers Review changes: not for an expired one, whose peer is already off the hub. */
export const removeOffersReview = (expired: boolean): boolean => !expired;

/** Where the wizard is. No key here: the private key lives only in the modal's own state. */
export interface WizardState {
  step: WizardStep;
  hub: { deviceId: number; iface: string } | null;
  site: WizardSite | null;
  /** The server's script values; null once resumed, as the key that went with them is gone. */
  script: RemoteSiteScriptValues | null;
  deviceId: number | null;
}

export type WizardAction =
  | { type: 'pickHub'; hub: NonNullable<WizardState['hub']> }
  | { type: 'back' }
  /** Only a kept site comes here (createOutcome); one that wasn't stays on the site form. */
  | { type: 'created'; site: WizardSite; script: RemoteSiteScriptValues }
  | { type: 'scriptDone' }
  | { type: 'toAdd'; status: RemoteSiteStatus }
  | { type: 'added'; deviceId: number }
  | { type: 'restart' };

/**
 * A new wizard, or one resuming a site: at the handshake, or done when it is
 * already added (`deviceId` null when its router is in a site the account
 * can't see).
 */
export function initialWizard(resume?: WizardSite): WizardState {
  if (!resume) return { step: 'hub', hub: null, site: null, script: null, deviceId: null };
  return {
    step: resume.has_device ? 'done' : 'wait',
    hub: { deviceId: resume.hub_device_id, iface: resume.wg_interface },
    site: resume,
    script: null,
    deviceId: resume.device_id,
  };
}

export function wizardReducer(s: WizardState, a: WizardAction): WizardState {
  switch (a.type) {
    case 'pickHub':
      return s.step === 'hub' ? { ...s, step: 'site', hub: a.hub } : s;
    case 'created':
      return s.step === 'site' ? { ...s, step: 'script', site: a.site, script: a.script } : s;
    case 'scriptDone':
      return s.step === 'script' ? { ...s, step: 'wait' } : s;
    case 'toAdd':
      return s.step === 'wait' && a.status.ready_to_add ? { ...s, step: 'add' } : s;
    case 'added':
      return { ...s, step: 'done', deviceId: a.deviceId, site: s.site && { ...s.site, device_id: a.deviceId, has_device: true } };
    case 'back':
      // Never back to the site form once the site exists: going on from there would add a second one.
      if (s.step === 'site') return { ...s, step: 'hub' };
      if (s.step === 'wait' && s.script) return { ...s, step: 'script' };
      if (s.step === 'add') return { ...s, step: 'wait' };
      return s;
    case 'restart':
      return { ...initialWizard(), hub: s.hub };
  }
}
