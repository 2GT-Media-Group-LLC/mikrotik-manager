import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, ChevronDown, ChevronRight, Eye, EyeOff, Loader2, Pencil, Plus, RefreshCw, Trash2, Wifi, X } from 'lucide-react';
import clsx from 'clsx';
import {
  sitesApi, siteWifiApi, type SiteWifiApView, type SiteWifiCellView, type SiteWifiNetworkView, type SiteWifiRadioView,
  type SiteWifiRequest, type SiteWifiWidth,
} from '../services/api';
import { useSiteStore } from '../store/siteStore';
import ReviewChangesButton from '../components/common/ReviewChangesButton';
import { useGuardedWrite, GuardedWriteUi } from '../components/ChangeGuardDialog';
import { networksOnBand, siteWifiErrors, ssidSwaps } from '../utils/siteWifi';

const errMsg = (e: unknown) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e as Error)?.message || 'That didn’t work';
const BAND_LABEL: Record<string, string> = { both: '2.4 + 5 GHz', '2ghz': '2.4 GHz', '5ghz': '5 GHz' };
const SECURITY_LABEL: Record<string, string> = { wpa: 'WPA', 'wpa-wpa2': 'WPA/WPA2', wpa2: 'WPA2', 'wpa2-wpa3': 'WPA2/WPA3', wpa3: 'WPA3' };
const SECURITY_HINT: Record<string, string> = {
  wpa: 'For old devices that can only do WPA: adds TKIP, which has been broken for years and isn\u2019t part of Wi-Fi 4, 5 or 6, so some newer devices may not work well on this network. Choose WPA2 unless a device needs this.',
  'wpa-wpa2': 'Lets in WPA-only devices too, by adding TKIP next to AES. TKIP has been broken for years and isn\u2019t part of Wi-Fi 4, 5 or 6, so some newer devices may not work well, and some older ones skip a network that offers WPA. Put WPA-only devices on a network of their own, and keep WPA2 for the rest.',
  'wpa3': 'Only devices that do WPA3 can join. Legacy-wireless APs have no WPA3, so they don’t get this network.',
};
const WIDTHS_2: SiteWifiWidth[] = ['20', '20/40'];
const WIDTHS_5: SiteWifiWidth[] = ['20', '20/40', '20/40/80', '20/40/80/160'];

const CELL: Record<SiteWifiCellView['state'], { label: string; cls: string }> = {
  ok:      { label: 'ok',        cls: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' },
  add:     { label: 'adds',      cls: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400' },
  update:  { label: 'changes',   cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400' },
  adopt:   { label: 'takes over', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400' },
  replace: { label: 'replaces SSID', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400' },
  blocked: { label: 'can’t',     cls: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400' },
};

function NetworkModal({ siteId, network, onClose }: { siteId: number; network?: SiteWifiNetworkView; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({
    ssid: network?.ssid ?? '',
    passphrase: '',
    band: network?.band ?? 'both',
    vlan: network?.vlan_id ? String(network.vlan_id) : '',
    security: network?.security ?? 'wpa2-wpa3',
  });
  const [show, setShow] = useState(false);
  const [touched, setTouched] = useState(false);
  const [failure, setFailure] = useState('');
  const errors = siteWifiErrors(form, !!network);
  const valid = Object.values(errors).every((e) => !e);
  const body = (): SiteWifiRequest => ({
    site_id: siteId, ssid: form.ssid, passphrase: form.passphrase, band: form.band,
    vlan_id: form.vlan.trim() ? Number(form.vlan) : null, security: form.security,
  });
  const save = useMutation({
    mutationFn: () => (network ? siteWifiApi.update(network.id, body()) : siteWifiApi.create(body())),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['site-wifi'] }); onClose(); },
    onError: (e) => setFailure(errMsg(e)),
  });
  const set = <K extends keyof typeof form>(k: K) => (v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const field = (e: string | null) => (touched && e ? <p className="text-[11px] text-red-600 dark:text-red-400 mt-1">{e}</p> : null);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card w-full max-w-md mx-4 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">{network ? `Edit ${network.ssid}` : 'New Network'}</h2>
          <button onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300" aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        <form className="p-5 space-y-4" onSubmit={(e) => { e.preventDefault(); setTouched(true); if (valid) save.mutate(); }}>
          <div>
            <label className="label">SSID</label>
            <input className="input" value={form.ssid} onChange={(e) => set('ssid')(e.target.value)} autoFocus />
            {field(errors.ssid)}
          </div>
          <div>
            <label className="label">Password</label>
            <div className="relative">
              <input className="input pr-9" type={show ? 'text' : 'password'} value={form.passphrase} autoComplete="new-password"
                onChange={(e) => set('passphrase')(e.target.value)} placeholder={network ? 'Leave empty to keep it' : ''} />
              <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'}>
                {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            {network?.passphrase && !form.passphrase && (
              <button type="button" className="text-[11px] text-blue-600 dark:text-blue-400 mt-1" onClick={() => { set('passphrase')(network.passphrase!); setShow(true); }}>Show the current one</button>
            )}
            {field(errors.passphrase)}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="label">Band</label>
              <select className="input" value={form.band} onChange={(e) => set('band')(e.target.value as SiteWifiRequest['band'])}>
                <option value="both">2.4 + 5 GHz</option>
                <option value="2ghz">2.4 GHz only</option>
                <option value="5ghz">5 GHz only</option>
              </select>
            </div>
            <div>
              <label className="label">Security</label>
              <select className="input" value={form.security} onChange={(e) => set('security')(e.target.value as SiteWifiRequest['security'])}>
                <option value="wpa">WPA (oldest devices)</option>
                <option value="wpa-wpa2">WPA/WPA2</option>
                <option value="wpa2">WPA2</option>
                <option value="wpa2-wpa3">WPA2/WPA3</option>
                <option value="wpa3">WPA3 (newest devices only)</option>
              </select>
            </div>
          </div>
          {SECURITY_HINT[form.security] && <p className="text-[11px] text-amber-700 dark:text-amber-400 -mt-2">{SECURITY_HINT[form.security]}</p>}
          <div>
            <label className="label">VLAN ID (optional)</label>
            <input className="input" inputMode="numeric" value={form.vlan} onChange={(e) => set('vlan')(e.target.value)} placeholder="None: the bridge's own network" />
            {field(errors.vlan)}
            <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-1">
              On an AP whose bridge filters VLANs, MikroMan adds the VLAN to its bridge, tagged on the ports already carrying VLANs. Elsewhere the SSID tags it itself.
            </p>
          </div>
          {failure && <p className="text-sm text-red-600 dark:text-red-400">{failure}</p>}
          <p className="text-xs text-gray-500 dark:text-slate-400">Saving changes the list only. Apply below writes it to the access points.</p>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary text-sm" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-primary text-sm inline-flex items-center gap-2" disabled={save.isPending}>
              {save.isPending && <Loader2 className="w-4 h-4 animate-spin" />}Save
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

const WIDTH_STATE: Record<'ok' | 'update' | 'blocked', { label: string; cls: string }> = {
  ok: CELL.ok, update: CELL.update, blocked: CELL.blocked,
};
const SETTING_LABEL: Record<'width' | 'channel' | 'dfs' | 'frequency', string> = { width: 'width', channel: 'channel', dfs: 'radar channels', frequency: '5.9 GHz channels' };
/** Signals for the weak-client cut-off, strongest first. */
const ROAM_SIGNALS = [-65, -70, -75, -80];

function Cells({ ap, networks }: { ap: SiteWifiApView; networks: SiteWifiNetworkView[] }) {
  if (!ap.cells) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {ap.radio_changes?.map((w) => (
        <span key={`w-${w.radio}-${w.setting}`} className={clsx('px-1.5 py-0.5 rounded text-[11px] font-medium whitespace-nowrap', WIDTH_STATE[w.state].cls)}
          title={w.note ?? `${w.radio}: ${w.current || 'not set'}${w.state === 'update' ? ` → ${w.want}` : ''}`}>
          {w.band === '2ghz' ? '2.4' : '5'} GHz {SETTING_LABEL[w.setting]}: {WIDTH_STATE[w.state].label}
        </span>
      ))}
      {/* A network going on the radio itself shows on its own chip below. */}
      {ap.primary?.filter((p) => p.state === 'blocked' || p.action === 'restore').map((p) => (
        <span key={`p-${p.radio}`} className={clsx('px-1.5 py-0.5 rounded text-[11px] font-medium whitespace-nowrap', WIDTH_STATE[p.state].cls)}
          title={p.note ?? `${p.radio}: ${p.from} → ${p.to || 'the SSID it had'}`}>
          {p.band === '2ghz' ? '2.4' : '5'} GHz own SSID: {p.state === 'blocked' ? 'can’t' : 'put back'}
        </span>
      ))}
      {ap.roam_rules?.map((r) => (
        <span key={`r-${r.networkId}`} className={clsx('px-1.5 py-0.5 rounded text-[11px] font-medium whitespace-nowrap', CELL[r.state].cls)}
          title="The access-list rule that disconnects a client of this network whose signal stays weak">
          {r.ssid} weak signal: {CELL[r.state].label}
        </span>
      ))}
      {networks.map((n) => {
        const cells = ap.cells!.filter((c) => c.networkId === n.id);
        if (cells.length === 0) return <span key={n.id} className="text-[11px] text-gray-400" title={`No ${BAND_LABEL[n.band]} radio`}>{n.ssid}: no radio</span>;
        return cells.map((c) => (
          <span key={`${n.id}-${c.radio}`} title={[c.iface ? `${c.iface} on ${c.radio}` : c.radio, ...c.notes].join('\n')}
            className={clsx('px-1.5 py-0.5 rounded text-[11px] font-medium whitespace-nowrap', CELL[c.state].cls)}>
            {n.ssid} {c.band === '2ghz' ? '2.4' : '5'}: {CELL[c.state].label}
          </span>
        ));
      })}
    </div>
  );
}

const widthLabel = (w: SiteWifiWidth) => `${w} MHz`;

/**
 * The site's radio and roaming settings: channel width and channels, set on
 * the radios its SSIDs are on, and what helps clients move between APs
 * without a controller.
 */
function RadioSettings({ siteId, radio, networks, canWrite }: { siteId: number; radio: SiteWifiRadioView; networks: SiteWifiNetworkView[]; canWrite: boolean }) {
  const qc = useQueryClient();
  // A network moved to the other band since it was chosen isn't in the select any more.
  const onBand = (id: number | null, band: '2ghz' | '5ghz') => (networksOnBand(networks, band).some((n) => n.id === id) ? id : null);
  const [form, setForm] = useState<SiteWifiRadioView>({
    ...radio, primary_2ghz: onBand(radio.primary_2ghz, '2ghz'), primary_5ghz: onBand(radio.primary_5ghz, '5ghz'),
  });
  const [failure, setFailure] = useState('');
  const changed = JSON.stringify(form) !== JSON.stringify(radio);
  const save = useMutation({
    mutationFn: () => siteWifiApi.saveRadio(siteId, form),
    onSuccess: () => { setFailure(''); qc.invalidateQueries({ queryKey: ['site-wifi'] }); },
    onError: (e) => setFailure(errMsg(e)),
  });
  const select = (band: '2.4 GHz' | '5 GHz', key: 'width_2ghz' | 'width_5ghz', options: SiteWifiWidth[]) => (
    <div>
      <label className="label" htmlFor={`width-${key}`}>{band} channel width</label>
      <select id={`width-${key}`} className="input" value={(key === 'width_2ghz' ? form.width_2ghz : form.width_5ghz) ?? ''} disabled={!canWrite}
        onChange={(e) => {
          const v = (e.target.value || null) as SiteWifiWidth | null;
          setForm((f) => (key === 'width_2ghz' ? { ...f, width_2ghz: v } : { ...f, width_5ghz: v }));
        }}>
        <option value="">Leave as it is</option>
        {options.map((w) => <option key={w} value={w}>{widthLabel(w)}{w === '20' ? ' (best for older devices)' : ''}</option>)}
      </select>
    </div>
  );
  const own = (label: '2.4 GHz' | '5 GHz', key: 'primary_2ghz' | 'primary_5ghz') => (
    <div>
      <label className="label" htmlFor={key}>{label} radios&rsquo; own SSID</label>
      <select id={key} className="input" value={(key === 'primary_2ghz' ? form.primary_2ghz : form.primary_5ghz) ?? ''} disabled={!canWrite}
        onChange={(e) => {
          const v = e.target.value ? Number(e.target.value) : null;
          setForm((f) => (key === 'primary_2ghz' ? { ...f, primary_2ghz: v } : { ...f, primary_5ghz: v }));
        }}>
        <option value="">Leave as it is</option>
        {networksOnBand(networks, key === 'primary_2ghz' ? '2ghz' : '5ghz').map((n) => <option key={n.id} value={n.id}>{n.ssid}</option>)}
      </select>
    </div>
  );
  const hint = 'text-[11px] text-gray-500 dark:text-slate-400 mt-1';
  return (
    <div className="card">
      <div className="p-4 border-b border-gray-200 dark:border-slate-700">
        <h2 className="font-semibold text-gray-900 dark:text-white">Radio Settings</h2>
        <p className="text-xs text-gray-500 dark:text-slate-400 mt-1 max-w-3xl">
          Channel width and channel are the radio&rsquo;s, not an SSID&rsquo;s: every SSID on a radio shares them. MikroMan sets them on each AP radio
          that carries this site&rsquo;s networks, so they change all the SSIDs on those radios. Older devices often only work on 20 MHz.
        </p>
      </div>
      <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-2xl">
        {select('2.4 GHz', 'width_2ghz', WIDTHS_2)}
        {select('5 GHz', 'width_5ghz', WIDTHS_5)}
        <div>
          <label className="label" htmlFor="channels-2ghz">2.4 GHz channel</label>
          <select id="channels-2ghz" className="input" value={form.channels_2ghz ?? ''} disabled={!canWrite}
            onChange={(e) => setForm((f) => ({ ...f, channels_2ghz: e.target.value === 'spread' ? 'spread' : null }))}>
            <option value="">Leave as it is</option>
            <option value="spread">Spread the APs over 1, 6 and 11</option>
          </select>
          <p className={hint}>The only 2.4 GHz channels that don&rsquo;t overlap. APs take them in turn, in name order.</p>
        </div>
        <div>
          <span className="label">5 GHz channels</span>
          <label className="flex items-start gap-2 text-sm mt-1">
            <input type="checkbox" className="mt-0.5" checked={form.avoid_dfs} disabled={!canWrite}
              onChange={(e) => setForm((f) => ({ ...f, avoid_dfs: e.target.checked }))} />
            <span>Avoid radar (DFS) channels
              <span className={clsx('block', hint)}>A radio on one has to move, and goes quiet for a minute, when it hears radar. Fewer channels to choose from. Off leaves the radios as they are.</span>
            </span>
          </label>
        </div>
      </div>

      <div className="px-4 pb-1 pt-2 border-t border-gray-200 dark:border-slate-700">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Radios&rsquo; Own SSID</h3>
        <p className="text-xs text-gray-500 dark:text-slate-400 mt-1 max-w-3xl">
          Each radio has one SSID of its own, often the factory one, and this site&rsquo;s networks go beside it. Choose a network to put it
          on the radio itself instead, so the old SSID goes off the air. Devices on the old SSID drop. MikroMan keeps what each radio had and
          puts it back if you change your mind. One AP can be left out in its row below.
        </p>
      </div>
      <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-2xl">
        {own('2.4 GHz', 'primary_2ghz')}
        {own('5 GHz', 'primary_5ghz')}
      </div>

      <div className="px-4 pb-1 pt-2 border-t border-gray-200 dark:border-slate-700">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Roaming</h3>
        <p className="text-xs text-gray-500 dark:text-slate-400 mt-1 max-w-3xl">
          Without a controller, APs can&rsquo;t hand a client to each other: RouterOS does fast roaming (802.11r) and &ldquo;move to that AP&rdquo;
          hints (802.11k/v) only between APs one router manages, which is CAPsMAN. Clients still roam by themselves; these help them do it sooner.
        </p>
      </div>
      <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-2xl">
        <div>
          <label className="label" htmlFor="roam-signal">Disconnect clients with a weak signal</label>
          <select id="roam-signal" className="input" value={form.roam_signal ?? ''} disabled={!canWrite}
            onChange={(e) => setForm((f) => ({ ...f, roam_signal: e.target.value ? Number(e.target.value) : null }))}>
            <option value="">Off</option>
            {ROAM_SIGNALS.map((v) => <option key={v} value={v}>Below {v} dBm{v === -75 ? ' (a good start)' : ''}</option>)}
          </select>
          <p className={hint}>
            A client that stays below it for 10 seconds is disconnected once, so it can join a nearer AP. A client that can only hear this AP
            joins it again. On the wifi package; set as an access-list rule per network.
          </p>
        </div>
        <div>
          <span className="label">Band steering</span>
          <label className="flex items-start gap-2 text-sm mt-1">
            <input type="checkbox" className="mt-0.5" checked={form.band_steering} disabled={!canWrite}
              onChange={(e) => setForm((f) => ({ ...f, band_steering: e.target.checked }))} />
            <span>Move dual-band clients to 5 GHz
              <span className={clsx('block', hint)}>For networks on both bands: 2.4 GHz waits before answering a dual-band client, so it finds 5 GHz first. On the wifi package.</span>
            </span>
          </label>
        </div>
      </div>

      <div className="px-4 pb-1 pt-2 border-t border-gray-200 dark:border-slate-700">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Advanced</h3>
        <p className="text-xs text-gray-500 dark:text-slate-400 mt-1 max-w-3xl">
          Both are off unless you choose them, because each one keeps some devices off the network without anything in the log.
          Config Health on each AP&rsquo;s page flags them too, on APs Site Wi-Fi doesn&rsquo;t manage.
        </p>
      </div>
      <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-2xl">
        <div>
          <span className="label">Fast roaming</span>
          <label className="flex items-start gap-2 text-sm mt-1">
            <input type="checkbox" className="mt-0.5" checked={form.fast_roaming} disabled={!canWrite}
              onChange={(e) => setForm((f) => ({ ...f, fast_roaming: e.target.checked }))} />
            <span>Offer fast roaming (802.11r)
              <span className={clsx('block', hint)}>
                Without CAPsMAN it only works between one AP&rsquo;s own radios, never from one AP to the next. Some older devices (smart plugs,
                cameras) see it offered and never try to join. Off turns it off on the site&rsquo;s SSIDs, also where it was set by hand. On the wifi package.
              </span>
            </span>
          </label>
        </div>
        <div>
          <span className="label">5.9 GHz channels</span>
          <label className="flex items-start gap-2 text-sm mt-1">
            <input type="checkbox" className="mt-0.5" checked={form.allow_unii4} disabled={!canWrite}
              onChange={(e) => setForm((f) => ({ ...f, allow_unii4: e.target.checked }))} />
            <span>Allow channels 169 to 177
              <span className={clsx('block', hint)}>
                Most phones and laptops can&rsquo;t use them, so an AP that picks one because it looks empty ends up with no 5 GHz clients.
                Off keeps 5 GHz radios that have them below 5.9 GHz; a channel list set by hand is left alone. On the wifi package.
              </span>
            </span>
          </label>
        </div>
      </div>
      {canWrite && (
        <div className="px-4 pb-4 flex items-center gap-3 flex-wrap">
          <button className="btn-primary text-sm inline-flex items-center gap-2" disabled={!changed || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="w-4 h-4 animate-spin" />}Save
          </button>
          {changed && <button className="btn-secondary text-sm" onClick={() => setForm(radio)}>Undo</button>}
          <span className="text-xs text-gray-500 dark:text-slate-400">Saving changes the settings only. Apply below writes them to the access points.</span>
        </div>
      )}
      {failure && <p className="px-4 pb-4 text-sm text-red-600 dark:text-red-400">{failure}</p>}
    </div>
  );
}

/**
 * Site Wi-Fi (1.2): the site's SSIDs, written by MTM onto every access point's
 * own radios, each AP on its own under Change Guard. MTM's own CAPsMAN-like
 * thing, without a controller (see backend utils/siteWifi).
 */
export default function SiteWifiPage() {
  const qc = useQueryClient();
  const guard = useGuardedWrite();
  const current = useSiteStore((s) => s.currentSiteId);
  const { data: sites = [] } = useQuery({ queryKey: ['sites'], queryFn: () => sitesApi.list().then((r) => r.data), staleTime: 60_000 });
  const [picked, setPicked] = useState<number | null>(null);
  const siteId = current ?? picked ?? sites.find((s) => s.is_default)?.id ?? sites[0]?.id ?? null;

  const list = useQuery({
    queryKey: ['site-wifi', siteId],
    queryFn: () => siteWifiApi.list(siteId!).then((r) => r.data),
    enabled: siteId != null,
  });
  const aps = useQuery({
    queryKey: ['site-wifi', siteId, 'aps'],
    queryFn: () => siteWifiApi.aps(siteId!).then((r) => r.data.aps),
    enabled: siteId != null,
    staleTime: 30_000,
  });
  const networks = list.data?.networks ?? [];
  const canWrite = !!list.data?.can_write;

  const [editing, setEditing] = useState<SiteWifiNetworkView | 'new' | null>(null);
  const [deleting, setDeleting] = useState<SiteWifiNetworkView | null>(null);
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const [running, setRunning] = useState<number | null>(null);
  const [done, setDone] = useState<Record<number, string>>({});
  const [failure, setFailure] = useState<{ id: number; text: string } | null>(null);

  const remove = useMutation({
    mutationFn: (id: number) => siteWifiApi.remove(id),
    onSuccess: () => { setDeleting(null); qc.invalidateQueries({ queryKey: ['site-wifi'] }); },
  });

  const keepOwn = useMutation({
    mutationFn: ({ id, keep }: { id: number; keep: boolean }) => siteWifiApi.keepPrimary(id, keep),
    onSuccess: () => { setFailure(null); qc.invalidateQueries({ queryKey: ['site-wifi', siteId, 'aps'] }); },
    onError: (e, v) => setFailure({ id: v.id, text: `${nameOf(v.id)}: ${errMsg(e)}` }),
  });

  const all = aps.data ?? [];
  const pending = all.filter((a) => !a.error && !a.blocked && (a.steps?.length ?? 0) > 0);
  const nameOf = (id: number) => all.find((a) => a.id === id)?.name ?? `device ${id}`;

  const swaps = ssidSwaps(pending);
  const ownSsidChosen = list.data?.radio.primary_2ghz != null || list.data?.radio.primary_5ghz != null;
  /** Replacing a radio's own SSID drops everyone on it for good, so it asks first. */
  const start = (ids: number[]) => {
    const lines = ssidSwaps(pending.filter((a) => ids.includes(a.id)));
    if (lines.length && !confirm(`Replace ${lines.length === 1 ? 'this SSID' : `these ${lines.length} SSIDs`}?\n\n${lines.join('\n')}\n\n`
      + 'Devices on the old SSID drop, and can’t come back unless they know the new one.')) return;
    void run(ids);
  };

  /** Apply to each AP in turn; stop at the first that fails or needs a decision. */
  const run = async (ids: number[], confirmFirst = false) => {
    setFailure(null);
    for (const [i, id] of ids.entries()) {
      setRunning(id);
      try {
        const res = await siteWifiApi.apply(id, confirmFirst && i === 0);
        guard.onSuccess(res);
        setDone((d) => ({ ...d, [id]: [res.data.message, ...(res.data.warnings ?? [])].join(' ') }));
      } catch (e) {
        guard.onError(() => { void run(ids.slice(i), true); }, (err) => setFailure({ id, text: `${nameOf(id)}: ${errMsg(err)}` }))(e);
        break;
      }
    }
    setRunning(null);
    qc.invalidateQueries({ queryKey: ['site-wifi', siteId, 'aps'] });
  };

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2"><Wifi className="w-6 h-6" />Site Wi-Fi</h1>
          <p className="text-sm text-gray-500 dark:text-slate-400 mt-1 max-w-3xl">
            The site&rsquo;s SSIDs, set once and written onto every access point&rsquo;s own radios. Each AP keeps a normal
            local setup, so Wi-Fi carries on if MikroMan is down. No controller needed.
          </p>
        </div>
        {current == null && sites.length > 1 && (
          <select className="input w-auto" value={siteId ?? ''} onChange={(e) => setPicked(Number(e.target.value))} aria-label="Site">
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
      </div>

      {/* Networks and Radio settings side by side on a wide screen (Rich):
          the Networks list is short, and stacked it left a band of empty page. */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
      <div className="card">
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700">
          <h2 className="font-semibold text-gray-900 dark:text-white">Networks</h2>
          {canWrite && <button className="btn-primary text-sm inline-flex items-center gap-1.5" onClick={() => setEditing('new')}><Plus className="w-4 h-4" />Add network</button>}
        </div>
        {list.isLoading ? (
          <div className="p-6 text-sm text-gray-400 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Loading…</div>
        ) : networks.length === 0 ? (
          <p className="p-6 text-sm text-gray-500 dark:text-slate-400">No networks yet. Add the SSIDs every access point in this site should have.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-gray-500 dark:text-slate-400 border-b border-gray-100 dark:border-slate-700">
                <th className="px-4 py-2 font-medium">SSID</th><th className="px-4 py-2 font-medium">Band</th>
                <th className="px-4 py-2 font-medium">VLAN</th><th className="px-4 py-2 font-medium">Security</th><th />
              </tr></thead>
              <tbody>
                {networks.map((n) => (
                  <tr key={n.id} className="border-b border-gray-50 dark:border-slate-700/50 last:border-0">
                    <td className="px-4 py-2 font-medium text-gray-900 dark:text-white">{n.ssid}</td>
                    <td className="px-4 py-2 text-gray-600 dark:text-slate-300">{BAND_LABEL[n.band]}</td>
                    <td className="px-4 py-2 text-gray-600 dark:text-slate-300">{n.vlan_id ?? <span className="text-gray-400">none</span>}</td>
                    <td className="px-4 py-2 text-gray-600 dark:text-slate-300">{SECURITY_LABEL[n.security]}</td>
                    <td className="px-4 py-2 text-right whitespace-nowrap">
                      {canWrite && deleting?.id === n.id ? (
                        <span className="inline-flex items-center gap-2 text-xs">
                          Remove from the list?
                          <button className="text-red-600 dark:text-red-400 font-medium" onClick={() => remove.mutate(n.id)} disabled={remove.isPending}>Remove</button>
                          <button className="text-gray-500" onClick={() => setDeleting(null)}>Keep</button>
                        </span>
                      ) : canWrite && (
                        <span className="inline-flex gap-1">
                          <button className="p-1 text-gray-400 hover:text-blue-600" onClick={() => setEditing(n)} aria-label={`Edit ${n.ssid}`}><Pencil className="w-4 h-4" /></button>
                          <button className="p-1 text-gray-400 hover:text-red-600" onClick={() => setDeleting(n)} aria-label={`Remove ${n.ssid}`}><Trash2 className="w-4 h-4" /></button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {list.data && siteId != null && (
        <RadioSettings key={`${siteId}-${JSON.stringify(list.data.radio)}`} siteId={siteId} radio={list.data.radio} networks={networks} canWrite={canWrite} />
      )}
      </div>

      <div className="card">
        <div className="flex items-center justify-between gap-2 p-4 border-b border-gray-200 dark:border-slate-700 flex-wrap">
          <h2 className="font-semibold text-gray-900 dark:text-white">Access Points</h2>
          <div className="flex items-center gap-2">
            <button className="btn-secondary text-sm inline-flex items-center gap-1.5" onClick={() => aps.refetch()} disabled={aps.isFetching || running != null}>
              <RefreshCw className={clsx('w-4 h-4', aps.isFetching && 'animate-spin')} />Check again
            </button>
            {canWrite && pending.length > 0 && (
              <button className="btn-primary text-sm inline-flex items-center gap-1.5" disabled={running != null || aps.isFetching}
                onClick={() => start(pending.map((a) => a.id))}>
                {running != null && <Loader2 className="w-4 h-4 animate-spin" />}
                Apply to {pending.length === 1 ? pending[0].name : `${pending.length} access points`}
              </button>
            )}
          </div>
        </div>
        {canWrite && pending.length > 0 && (
          <p className="px-4 pt-3 text-xs text-amber-700 dark:text-amber-400 flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            Apply changes each AP&rsquo;s SSIDs, its radios&rsquo; width and channels and its weak-signal rules if the radio settings say so, and,
            for a network with a VLAN, its bridge VLAN table (open an AP to see exactly what).
            APs are changed one at a time under Change Guard: one that stops answering is put back, and the rest wait.
          </p>
        )}
        {canWrite && swaps.length > 0 && (
          <p className="px-4 pt-2 text-xs text-amber-700 dark:text-amber-400 flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            {swaps.length === 1 ? 'One radio changes its own SSID' : `${swaps.length} radios change their own SSID`}. Devices on the old SSID drop, and can&rsquo;t come back unless they know the new one.
          </p>
        )}
        {failure && <p className="px-4 pt-3 text-sm text-red-600 dark:text-red-400">{failure.text}</p>}
        {(running ?? failure?.id) != null && <div className="px-4 pt-3"><GuardedWriteUi state={guard} deviceId={(running ?? failure?.id)!} deviceName={nameOf((running ?? failure?.id)!)} pending={running != null} /></div>}
        {aps.isLoading ? (
          <div className="p-6 text-sm text-gray-400 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Reading the access points…</div>
        ) : all.length === 0 ? (
          <p className="p-6 text-sm text-gray-500 dark:text-slate-400">No access points in this site.</p>
        ) : (
          <div className="divide-y divide-gray-100 dark:divide-slate-700/50">
            {all.map((a) => {
              const n = a.steps?.length ?? 0;
              const isOpen = !!open[a.id];
              return (
                <div key={a.id} className="p-4 space-y-2">
                  <div className="flex items-start gap-3 flex-wrap">
                    <button className="flex items-center gap-1.5 text-left min-w-[12rem]" onClick={() => setOpen((o) => ({ ...o, [a.id]: !isOpen }))} disabled={!!a.error}>
                      {a.error ? <span className="w-4" /> : isOpen ? <ChevronDown className="w-4 h-4 text-gray-400" /> : <ChevronRight className="w-4 h-4 text-gray-400" />}
                      <span>
                        <span className="font-medium text-gray-900 dark:text-white">{a.name}</span>
                        <span className="block text-[11px] text-gray-500 dark:text-slate-400">
                          {a.model}{a.pkg && ` · ${a.pkg === 'wifi' ? (a.qcom_ac ? 'wifi-qcom-ac' : 'wifi') : 'legacy wireless'}`}
                          {a.bridge && ` · ${a.bridge}, VLAN filtering ${a.filtering ? 'on' : 'off'}`}
                        </span>
                      </span>
                    </button>
                    <div className="flex-1 min-w-[12rem]">
                      {a.error ? <span className="text-xs text-gray-500 dark:text-slate-400">{a.error}</span>
                        : a.blocked ? <span className="text-xs text-red-600 dark:text-red-400">{a.blocked}</span>
                        : <Cells ap={a} networks={networks} />}
                    </div>
                    <div className="text-xs whitespace-nowrap">
                      {done[a.id] && n === 0 ? <span className="text-green-600 dark:text-green-400 inline-flex items-center gap-1"><Check className="w-3.5 h-3.5" />Done</span>
                        : a.error || a.blocked ? null
                        : n === 0 ? <span className="text-green-600 dark:text-green-400 inline-flex items-center gap-1"><Check className="w-3.5 h-3.5" />Up to date</span>
                        : running === a.id ? <span className="text-blue-600 inline-flex items-center gap-1"><Loader2 className="w-3.5 h-3.5 animate-spin" />Applying…</span>
                        : <span className="text-amber-700 dark:text-amber-400">{n} change{n === 1 ? '' : 's'}</span>}
                    </div>
                  </div>
                  {isOpen && !a.error && (
                    <div className="ml-6 space-y-2">
                      {a.cautions?.map((c) => <p key={c} className="text-xs text-amber-700 dark:text-amber-400 flex items-start gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />{c}</p>)}
                      {a.radio_changes?.filter((w) => w.state === 'blocked').map((w) => (
                        <p key={`w-${w.radio}-${w.setting}`} className="text-xs text-red-600 dark:text-red-400">{w.note}</p>
                      ))}
                      {a.primary?.filter((p) => p.state === 'blocked').map((p) => <p key={`p-${p.radio}`} className="text-xs text-red-600 dark:text-red-400">{p.note}</p>)}
                      {a.cells?.filter((c) => c.state === 'blocked').map((c) => (
                        <p key={`${c.networkId}-${c.radio}`} className="text-xs text-red-600 dark:text-red-400">
                          {networks.find((x) => x.id === c.networkId)?.ssid} on {c.radio}: {c.notes.join(' ')}
                        </p>
                      ))}
                      {n > 0 && (
                        <ol className="list-decimal ml-5 text-xs text-gray-600 dark:text-slate-300 space-y-0.5">{a.steps!.map((s, j) => <li key={j}>{s}</li>)}</ol>
                      )}
                      {done[a.id] && <p className="text-xs text-green-600 dark:text-green-400">{done[a.id]}</p>}
                      {canWrite && (ownSsidChosen || a.keep_primary) && (
                        <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-slate-300">
                          <input type="checkbox" checked={!!a.keep_primary} disabled={running != null || keepOwn.isPending || aps.isFetching}
                            onChange={(e) => keepOwn.mutate({ id: a.id, keep: e.target.checked })} />
                          Keep this access point&rsquo;s own SSIDs on its radios
                        </label>
                      )}
                      {canWrite && n > 0 && !a.blocked && (
                        <div className="flex items-center gap-2 flex-wrap">
                          <button className="btn-primary text-xs inline-flex items-center gap-1.5" disabled={running != null} onClick={() => start([a.id])}>
                            {running === a.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}Apply to {a.name}
                          </button>
                          <ReviewChangesButton className="text-xs" deviceName={a.name} disabled={running != null} request={() => siteWifiApi.apply(a.id)} />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {editing && siteId != null && <NetworkModal siteId={siteId} network={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
