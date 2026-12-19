import { useState } from 'react';
import ReviewChangesButton from '../components/common/ReviewChangesButton';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Shield, RefreshCw, AlertTriangle, Power, Plus, Pencil, Trash2,
  ChevronDown, ChevronRight, Key, Copy, Check, X, Lock, Eye, RotateCw,
} from 'lucide-react';
import clsx from 'clsx';
import { networkServicesApi, devicesApi } from '../services/api';
import { liveRefetch, type LiveRow } from '../utils/liveFreshness';
import { useCanWrite } from '../hooks/useCanWrite';
import { useGuardedWrite, GuardedWriteUi } from '../components/ChangeGuardDialog';
import { apiErrorMessage } from '../utils/apiError';
import { rosDurationSeconds } from '../utils/rosDuration';
import ListInput from '../components/common/ListInput';
import { isIpOrPrefix, splitList } from '../utils/ipPrefix';
import { Link } from 'react-router-dom';
import DeviceTypePill from '../components/devices/DeviceTypePill';
import TagChips, { type TagLike } from '../components/devices/TagChips';
import { generateWgKeyPair, type WgKeyPair } from '../utils/wireguardKeys';
import { buildClientConf, endpointWithPort } from '../utils/wireguardClientConf';
import ClientConfigPanel from '../components/wireguard/ClientConfigPanel';
import { FilterBar, FilterSegment } from '../components/common/FilterBar';

type NS = Record<string, string>;

// ─── helpers ─────────────────────────────────────────────────────────────────

function truncateKey(key: string): string {
  if (!key || key.length <= 16) return key;
  return `${key.slice(0, 8)}…${key.slice(-6)}`;
}

function formatBytes(bytes: string): string {
  const n = parseInt(bytes);
  if (!n || isNaN(n)) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => { navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}
      className="p-1 rounded text-gray-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
      title="Copy"
    >
      {copied ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />}
    </button>
  );
}

// ─── Interface form modal ─────────────────────────────────────────────────────

interface IfaceFormProps {
  deviceId: number;
  existing?: NS;
  onClose: () => void;
}

function IfaceForm({ deviceId, existing, onClose }: IfaceFormProps) {
  const qc = useQueryClient();
  const [name, setName]             = useState(existing?.['name'] || '');
  const [listenPort, setListenPort] = useState(existing?.['listen-port'] || '13231');
  const [mtu, setMtu]               = useState(existing?.['mtu'] || '1420');
  const [disabled, setDisabled]     = useState(existing?.['disabled'] === 'true');

  const saveRequest = () => {
      const body: NS = { name, 'listen-port': listenPort, mtu, disabled: disabled ? 'yes' : 'no' };
      return existing?.['.id']
        ? networkServicesApi.updateWireGuardInterface(deviceId, existing['.id'], body)
        : networkServicesApi.addWireGuardInterface(deviceId, body);
    };
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: saveRequest,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ns-wireguard', deviceId] });
      // So a device that just got its first interface moves out of "Without
      // interfaces" without needing a manual page refresh.
      qc.invalidateQueries({ queryKey: ['network-services-overview'] });
      onClose();
    },
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-2xl w-full max-w-sm">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 dark:border-slate-700">
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
            {existing ? 'Edit' : 'Add'} WireGuard Interface
          </h3>
          <button onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Name *</label>
            <input className="input w-full" value={name} onChange={e => setName(e.target.value)} placeholder="wireguard1" disabled={!!existing} />
            {!existing && <p className="mt-0.5 text-xs text-gray-400">RouterOS will auto-generate a key pair.</p>}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Listen Port</label>
              <input className="input w-full" type="number" value={listenPort} onChange={e => setListenPort(e.target.value)} placeholder="13231" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">MTU</label>
              <input className="input w-full" type="number" value={mtu} onChange={e => setMtu(e.target.value)} placeholder="1420" />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button role="switch" aria-checked={!disabled} onClick={() => setDisabled(v => !v)}
              className={clsx('relative inline-flex h-5 w-9 flex-shrink-0 rounded-full border-2 border-transparent transition-colors', !disabled ? 'bg-blue-600' : 'bg-gray-300 dark:bg-slate-600')}>
              <span className={clsx('pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform', !disabled ? 'translate-x-4' : 'translate-x-0')} />
            </button>
            <span className="text-sm text-gray-700 dark:text-slate-200">Enabled</span>
          </div>
        </div>
        <div className="px-5 pb-4 flex items-center gap-3">
          <button onClick={() => save.mutate()} disabled={!name || save.isPending}
            className="flex items-center gap-1.5 px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg disabled:opacity-50 transition-colors">
            <Check className="w-3.5 h-3.5" />{save.isPending ? 'Saving…' : 'Save'}
          </button>
          <ReviewChangesButton request={saveRequest} onApply={() => save.mutate()} applyLabel="Save" disabled={!name || save.isPending} />
          <button onClick={onClose} className="text-sm text-gray-500 hover:text-gray-700">Cancel</button>
          {save.isError && <span className="text-xs text-red-500">{apiErrorMessage(save.error)}</span>}
        </div>
      </div>
    </div>
  );
}

// ─── Peer form modal ──────────────────────────────────────────────────────────

interface PeerFormProps {
  deviceId: number;
  ifaceName: string;
  existing?: NS;
  onClose: () => void;
  /** For building the new peer's own client .conf — the server side of it. */
  serverPublicKey?: string;
  listenPort?: string;
  deviceAddress?: string;
}

function PeerForm({ deviceId, ifaceName, existing, onClose, serverPublicKey, listenPort, deviceAddress }: PeerFormProps) {
  const qc = useQueryClient();
  const [pubKey, setPubKey]         = useState(existing?.['public-key'] || '');
  const [allowedAddr, setAllowedAddr] = useState<string[]>(splitList(existing?.['allowed-address'] || ''));
  const [endpointAddr, setEndpointAddr] = useState(existing?.['endpoint-address'] || '');
  const [endpointPort, setEndpointPort] = useState(existing?.['endpoint-port'] && existing['endpoint-port'] !== '0' ? existing['endpoint-port'] : '');
  // RouterOS reports a duration ("25s"), which a number box can't show, so the
  // field looked empty and saving it cleared the setting (#206).
  const [keepalive, setKeepalive]   = useState(String(rosDurationSeconds(existing?.['persistent-keepalive']) ?? ''));
  const [presharedKey, setPresharedKey] = useState('');
  // Responder (#651): the router waits for this peer to connect and never
  // dials it, for a peer behind NAT or on an address that changes.
  const wasResponder = existing?.['responder'] === 'true';
  const [responder, setResponder] = useState(wasResponder);

  // A client key pair generated in the browser, so the resulting .conf/QR can
  // be shown once it's saved — never sent anywhere but into this peer and
  // this screen. Opt-in and off by default (review #445): the private key
  // ends up stored on the router itself, readable by anyone with read access
  // to it, and responder/client-* aren't on every RouterOS 7 build.
  const [generateClient, setGenerateClient] = useState(false);
  const [genKeys, setGenKeys] = useState<WgKeyPair | null>(null);
  const [clientDns, setClientDns] = useState('');
  // Where the client reaches this router: what's saved for the peer, else the
  // management address to start from. Not the peer's own endpoint, which is the client's.
  const [clientEndpointHost, setClientEndpointHost] = useState(existing?.['client-endpoint'] || deviceAddress || '');
  const [clientAllowedIps, setClientAllowedIps] = useState('0.0.0.0/0, ::/0');
  const [resultConf, setResultConf] = useState<string | null>(null);

  const effectivePubKey = generateClient && genKeys ? genKeys.publicKey : pubKey;

  const saveRequest = () => {
      const body: NS = {
        interface: ifaceName,
        'public-key': effectivePubKey,
        'allowed-address': allowedAddr.join(','),
      };
      // When editing, an emptied field is sent as '' so it is cleared on the
      // device; it used to be left out and the old value stayed (P2-10). The
      // preshared key is the exception: its box is always blank, meaning keep.
      const opt = (key: string, value: string) => {
        if (value) Object.assign(body, { [key]: value });
        else if (existing) Object.assign(body, { [key]: '' });
      };
      opt('endpoint-address', endpointAddr);
      // RouterOS wants a number here and uses 0 for "no endpoint"; an empty
      // value made every edit of a peer without one fail.
      if (endpointPort && endpointPort !== '0') body['endpoint-port'] = endpointPort;
      else if (existing) body['endpoint-port'] = '0';
      // RouterOS rejects an empty keepalive; 0 is how it's turned off.
      if (keepalive) body['persistent-keepalive'] = `${keepalive}s`;
      else if (existing) body['persistent-keepalive'] = '0';
      if (presharedKey) body['preshared-key'] = presharedKey;
      // Sent only when it changes, so a RouterOS build without the setting can
      // still save every other peer.
      if (!(generateClient && genKeys) && responder !== wasResponder) body['responder'] = responder ? 'yes' : 'no';

      // Stored on the router the same way this fleet's existing peers were
      // (via WinBox's own peer wizard), so "View" keeps working on this peer
      // later, not just right after creating it.
      if (generateClient && genKeys) {
        body['private-key'] = genKeys.privateKey;
        body['responder'] = 'yes';
        body['client-address'] = allowedAddr.join(',');
        body['client-dns'] = clientDns;
        // RouterOS keeps the port in client-endpoint ("vpn.example.com:13231").
        body['client-endpoint'] = endpointWithPort(clientEndpointHost, listenPort);
        if (keepalive) body['client-keepalive'] = `${keepalive}s`;
        if (clientAllowedIps && clientAllowedIps !== '0.0.0.0/0, ::/0') body['client-allowed-address'] = clientAllowedIps;
      }

      return existing?.['.id']
        ? networkServicesApi.updateWireGuardPeer(deviceId, existing['.id'], body)
        : networkServicesApi.addWireGuardPeer(deviceId, body);
    };
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: saveRequest,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ns-wireguard', deviceId] });
      if (generateClient && genKeys && serverPublicKey) {
        setResultConf(buildClientConf({
          privateKey: genKeys.privateKey,
          address: allowedAddr.join(', '),
          dns: clientDns || undefined,
          serverPublicKey,
          endpoint: endpointWithPort(clientEndpointHost, listenPort) || undefined,
          allowedIps: clientAllowedIps,
          keepaliveSeconds: keepalive || undefined,
        }));
      } else {
        onClose();
      }
    },
  });

  if (resultConf) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
        <div className="bg-white dark:bg-slate-800 rounded-xl shadow-2xl w-full max-w-2xl">
          <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 dark:border-slate-700">
            <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Peer Created</h3>
            <button onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300"><X className="w-4 h-4" /></button>
          </div>
          <div className="p-5 space-y-3">
            <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
              Save this now. You can open it again anytime from this peer&apos;s &quot;View&quot; action.
            </p>
            <ClientConfigPanel conf={resultConf} fileName={`${ifaceName}-peer.conf`} />
          </div>
          <div className="px-5 pb-4">
            <button onClick={onClose} className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg">Done</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-2xl w-full max-w-lg">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 dark:border-slate-700">
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
            {existing ? 'Edit' : 'Add'} Peer — {ifaceName}
          </h3>
          <button onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-5 space-y-4">
          <div>
            <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-slate-300">
              <input type="checkbox" checked={generateClient} onChange={e => { setGenerateClient(e.target.checked); if (e.target.checked && !genKeys) setGenKeys(generateWgKeyPair()); }} />
              Generate a client key pair now (shows a ready .conf / QR once saved)
            </label>
            <p className="mt-0.5 ml-5 text-xs text-gray-400">
              The private key is generated here and then stored on the router itself (not sent anywhere else) — anyone with
              read access to the router can see it. Needs RouterOS 7 with the WireGuard responder fields; older builds will
              refuse the save.
              {existing && ' Turning this on for an existing peer replaces its key — the device using the old one will need the new config.'}
            </p>
          </div>
          {generateClient && genKeys ? (
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-gray-600 dark:text-slate-300">Client Public Key (generated)</label>
                <button type="button" onClick={() => setGenKeys(generateWgKeyPair())} title="Regenerate" className="p-1 text-gray-400 hover:text-blue-600"><RotateCw className="w-3.5 h-3.5" /></button>
              </div>
              <code className="block text-xs font-mono text-gray-700 dark:text-slate-300 break-all bg-gray-50 dark:bg-slate-900 rounded p-2">{genKeys.publicKey}</code>
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Peer Public Key *</label>
              <input className="input w-full font-mono text-xs" value={pubKey} onChange={e => setPubKey(e.target.value)} placeholder="base64-encoded WireGuard public key" />
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Allowed Addresses *</label>
            <ListInput value={allowedAddr} onChange={setAllowedAddr} ariaLabel="Allowed addresses"
              validate={(e) => (isIpOrPrefix(e) ? null : `${e} isn't an IP address or prefix`)}
              placeholder="10.0.0.2/32 or 0.0.0.0/0" />
            <p className="mt-0.5 text-xs text-gray-400">Addresses or prefixes this peer may use. Press Enter after each.</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Endpoint Address</label>
              <input className="input w-full" value={endpointAddr} onChange={e => setEndpointAddr(e.target.value)} placeholder="peer.example.com or IP" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Endpoint Port</label>
              <input className="input w-full" type="number" value={endpointPort} onChange={e => setEndpointPort(e.target.value)} placeholder="51820" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Persistent Keepalive (s)</label>
              <input className="input w-full" type="number" value={keepalive} onChange={e => setKeepalive(e.target.value)} placeholder="25" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Preshared Key</label>
              <input className="input w-full font-mono text-xs" value={presharedKey} onChange={e => setPresharedKey(e.target.value)} placeholder="Optional" type="password" />
            </div>
          </div>
          <div>
            <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-slate-300">
              <input type="checkbox" checked={responder || (generateClient && !!genKeys)} disabled={generateClient && !!genKeys}
                onChange={e => setResponder(e.target.checked)} />
              Responder: wait for this peer to connect
            </label>
            <p className="mt-0.5 ml-5 text-xs text-gray-400">
              The router answers this peer but never dials it. For a peer behind NAT or on an address that changes; the peer
              keeps the tunnel up with its own keepalive. Needs a RouterOS 7 build with the WireGuard responder setting.
              {generateClient && genKeys && ' Always on for a client generated here.'}
            </p>
          </div>
          {generateClient && genKeys && (
            <div className="space-y-3 pt-2 border-t border-gray-100 dark:border-slate-700">
              <p className="text-xs font-medium text-gray-500 dark:text-slate-400">Client config (goes into its .conf, not the router&apos;s own settings)</p>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Client Endpoint Host</label>
                  <input className="input w-full" value={clientEndpointHost} onChange={e => setClientEndpointHost(e.target.value)} placeholder="vpn.example.com" />
                  <p className="mt-0.5 text-xs text-gray-400">Where the client reaches this router — check it, it may differ from the management address.</p>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Client DNS</label>
                  <input className="input w-full" value={clientDns} onChange={e => setClientDns(e.target.value)} placeholder="Optional" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Client Allowed IPs</label>
                <input className="input w-full font-mono text-xs" value={clientAllowedIps} onChange={e => setClientAllowedIps(e.target.value)} placeholder="0.0.0.0/0, ::/0" />
                <p className="mt-0.5 text-xs text-gray-400">What the client routes through this tunnel. Narrow it to just your LAN/VLANs for a split tunnel.</p>
              </div>
            </div>
          )}
        </div>
        <div className="px-5 pb-4 flex items-center gap-3">
          <button onClick={() => save.mutate()} disabled={!effectivePubKey || allowedAddr.length === 0 || save.isPending}
            className="flex items-center gap-1.5 px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg disabled:opacity-50 transition-colors">
            <Check className="w-3.5 h-3.5" />{save.isPending ? 'Saving…' : 'Save Peer'}
          </button>
          <ReviewChangesButton request={saveRequest} onApply={() => save.mutate()} applyLabel="Save" disabled={!effectivePubKey || allowedAddr.length === 0 || save.isPending} />
          <button onClick={onClose} className="text-sm text-gray-500 hover:text-gray-700">Cancel</button>
          {save.isError && <span className="text-xs text-red-500">{apiErrorMessage(save.error)}</span>}
        </div>
      </div>
    </div>
  );
}

// ─── Peer config viewer (existing peers with a stored private key) ───────────

interface PeerConfigModalProps {
  peer: NS;
  serverPublicKey: string;
  listenPort: string;
  onClose: () => void;
}

function PeerConfigModal({ peer, serverPublicKey, listenPort, onClose }: PeerConfigModalProps) {
  const privateKey = peer['private-key'];
  const label = peer['comment'] || peer['name'] || 'peer';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-2xl w-full max-w-2xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 dark:border-slate-700">
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Client Config — {label}</h3>
          <button onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-600 dark:hover:text-slate-300"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-5">
          {privateKey ? (
            <ClientConfigPanel
              conf={buildClientConf({
                privateKey,
                address: peer['client-address'] || peer['allowed-address'] || '',
                dns: peer['client-dns'] || undefined,
                serverPublicKey,
                endpoint: endpointWithPort(peer['client-endpoint'] || '', listenPort) || undefined,
                allowedIps: peer['client-allowed-address'] || undefined,
                keepaliveSeconds: String(rosDurationSeconds(peer['client-keepalive'] || peer['persistent-keepalive']) ?? '') || undefined,
              })}
              fileName={`${label.replace(/[^a-z0-9_-]+/gi, '-')}.conf`}
            />
          ) : peer['dynamic'] === 'true' ? (
            <p className="text-sm text-gray-600 dark:text-slate-300">
              This peer is a dynamic entry — created and managed by the router&apos;s own Cloud/back-to-home-vpn service, not by a
              config you set. It can&apos;t be edited or given a replacement key here; it has no client `.conf` of its own to show.
            </p>
          ) : (
            <p className="text-sm text-gray-600 dark:text-slate-300">
              This peer has no private key stored on the router, so its client config can&apos;t be shown — only the public key it was
              created with. To get a downloadable config for it, edit the peer, turn on &quot;Generate a client key pair now&quot; and save:
              that replaces its key, so the device that used the old one will need the new config too.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────

/** One device's WireGuard interfaces and peers, as a card (#209). */
function DeviceWireGuardCard({ device }: { device: { id: number; name: string; device_type?: string; status?: string; tags?: TagLike[]; ip_address?: string | null } }) {
  const canWrite = useCanWrite();
  const qc = useQueryClient();
  const deviceId = device.id;
  const [expandedIface, setExpandedIface] = useState<string | null>(null);
  const [ifaceForm, setIfaceForm] = useState<NS | 'new' | null>(null);
  const [peerForm, setPeerForm] = useState<{ ifaceName: string; existing?: NS } | null>(null);
  const [viewPeer, setViewPeer] = useState<{ ifaceName: string; peer: NS } | null>(null);

  const { data: wg, isLoading, refetch, isFetching, error } = useQuery({
    queryKey: ['ns-wireguard', deviceId],
    queryFn: () => networkServicesApi.getWireGuard(deviceId).then(r => r.data),
    // Back To Home (/ip/cloud) is its own real WireGuard interface and one
    // peer per user under the hood, so it shows up here too unless filtered —
    // it has its own page now, so showing it here as well is just noise.
    select: (data) => ({
      ...data,
      interfaces: data.interfaces.filter((i) => i['name'] !== 'back-to-home-vpn'),
      peers: data.peers.filter((p) => p['interface'] !== 'back-to-home-vpn'),
    }),
  });

  // Turning off or deleting the tunnel the manager arrives through is predicted
  // as a lockout; confirming re-sends the change (outside review P2-8).
  const guard = useGuardedWrite();
  const [writeError, setWriteError] = useState('');
  const failed = (e: unknown) => setWriteError(apiErrorMessage(e, 'Operation failed'));
  const done = (res: unknown) => { qc.invalidateQueries({ queryKey: ['ns-wireguard', deviceId] }); setWriteError(''); guard.onSuccess(res); };

  const toggleIface = useMutation({
    mutationFn: ({ interfaceId, disabled, confirm }: { interfaceId: string; disabled: boolean; confirm?: boolean }) =>
      networkServicesApi.toggleWireGuard(deviceId, interfaceId, disabled, confirm),
    onSuccess: done,
  });

  const deleteIface = useMutation({
    mutationFn: ({ id, confirm }: { id: string; confirm?: boolean }) => networkServicesApi.deleteWireGuardInterface(deviceId, id, confirm),
    onSuccess: done,
  });
  const toggle = (interfaceId: string, disabled: boolean) => toggleIface.mutate({ interfaceId, disabled }, {
    onError: guard.onError(() => toggleIface.mutate({ interfaceId, disabled, confirm: true }, { onError: failed }), failed),
  });
  const removeIface = (id: string) => deleteIface.mutate({ id }, {
    onError: guard.onError(() => deleteIface.mutate({ id, confirm: true }, { onError: failed }), failed),
  });

  const deletePeer = useMutation({
    mutationFn: (id: string) => networkServicesApi.deleteWireGuardPeer(deviceId, id),
    onSuccess: done,
    // A failure used to vanish without a word.
    onError: failed,
  });

  // A quick on/off for one peer, same as Back To Home's: reversible, and
  // doesn't touch its key or anyone else's.
  const togglePeer = useMutation({
    mutationFn: ({ id, disabled }: { id: string; disabled: boolean }) =>
      networkServicesApi.updateWireGuardPeer(deviceId, id, { disabled: disabled ? 'yes' : 'no' }),
    onSuccess: done,
    onError: failed,
  });

  const peersForIface = (name: string) => (wg?.peers || []).filter(p => p['interface'] === name);
  // The tunnel and peer the manager reaches this device through (#205): marked,
  // and not offered for deletion or switching off.
  const mgmt = wg?.management ?? null;
  const isMgmtIface = (iface: NS) => !!mgmt && (iface['.id'] === mgmt.interface_id || iface['name'] === mgmt.interface);
  const carriesManager = (peer: NS) => !!mgmt && mgmt.peer_ids.includes(peer['.id']);

  return (
    <div className="card overflow-hidden">
      {/* Modals */}
      {ifaceForm && (
        <IfaceForm
          deviceId={deviceId}
          existing={ifaceForm === 'new' ? undefined : ifaceForm as NS}
          onClose={() => setIfaceForm(null)}
        />
      )}
      {peerForm && (() => {
        const iface = wg?.interfaces.find(i => i['name'] === peerForm.ifaceName);
        return (
          <PeerForm
            deviceId={deviceId}
            ifaceName={peerForm.ifaceName}
            existing={peerForm.existing}
            onClose={() => setPeerForm(null)}
            serverPublicKey={iface?.['public-key']}
            listenPort={iface?.['listen-port']}
            deviceAddress={device.ip_address || undefined}
          />
        );
      })()}
      {viewPeer && (() => {
        const iface = wg?.interfaces.find(i => i['name'] === viewPeer.ifaceName);
        return (
          <PeerConfigModal
            peer={viewPeer.peer}
            serverPublicKey={iface?.['public-key'] || ''}
            listenPort={iface?.['listen-port'] || ''}
            onClose={() => setViewPeer(null)}
          />
        );
      })()}

      {writeError && <div className="m-3 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-sm text-red-600 dark:text-red-400">{writeError}</div>}
      <GuardedWriteUi state={guard} deviceId={deviceId} deviceName={device.name}
        pending={toggleIface.isPending || deleteIface.isPending} />

      {/* Device header */}
      <div className="flex items-center gap-2 px-5 py-3 border-b border-gray-200 dark:border-slate-700">
        <DeviceTypePill type={device.device_type} />
        <Link to={`/devices/${device.id}`} className="cell-primary hover:underline">{device.name}</Link>
        <TagChips tags={device.tags} />
        {device.status !== 'online' && (
          <span className="inline-flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400"><AlertTriangle className="w-3.5 h-3.5" />offline</span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {canWrite && (
            <button onClick={() => setIfaceForm('new')}
              className="flex items-center gap-1 px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors">
              <Plus className="w-3 h-3" />New Interface
            </button>
          )}
          <button onClick={() => refetch()} disabled={isFetching} title="Refresh" aria-label="Refresh"
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-slate-300 disabled:opacity-50">
            <RefreshCw className={clsx('w-3.5 h-3.5', isFetching && 'animate-spin')} />
          </button>
        </div>
      </div>

      {isLoading && <div className="p-5 text-center text-sm text-gray-400 dark:text-slate-500">Loading…</div>}
      {error && (
        <div className="p-4 flex items-center gap-2 text-sm text-red-600 dark:text-red-400">
          <AlertTriangle className="w-4 h-4 flex-shrink-0" />Failed: {apiErrorMessage(error)}
        </div>
      )}

      {wg && wg.interfaces.length === 0 && !isLoading && (
        <div className="p-5 text-center text-sm text-gray-400 dark:text-slate-500">No WireGuard interfaces.</div>
      )}

      {wg && wg.interfaces.map(iface => {
        const id = iface['.id'] || '';
        const name = iface['name'] || id;
        const disabled = iface['disabled'] === 'true';
        const running = iface['running'] === 'true';
        const peers = peersForIface(name);
        const isExpanded = expandedIface === name;

        return (
          <div key={id || name} className="border-b last:border-b-0 border-gray-100 dark:border-slate-700/60">
            {/* Interface header */}
            <div className="flex items-center border-b border-gray-200 dark:border-slate-700">
              <button onClick={() => setExpandedIface(isExpanded ? null : name)}
                className="flex items-center gap-2 flex-1 px-5 py-3 text-left hover:bg-gray-50 dark:hover:bg-slate-800/40 transition-colors">
                {isExpanded ? <ChevronDown className="w-4 h-4 text-gray-400" /> : <ChevronRight className="w-4 h-4 text-gray-400" />}
                <Shield className="w-4 h-4 text-indigo-500 flex-shrink-0" />
                <span className="text-sm font-semibold text-gray-700 dark:text-slate-200">{name}</span>
                {iface['listen-port'] && <span className="text-xs text-gray-400 dark:text-slate-500">:{iface['listen-port']}</span>}
                {isMgmtIface(iface) && (
                  <span title={mgmt!.reason}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-indigo-100 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300">
                    <Lock className="w-3 h-3" /> Protected
                  </span>
                )}
              </button>

              <div className="flex items-center gap-2 px-3">
                <span className={clsx('inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium',
                  running && !disabled ? 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400'
                  : disabled ? 'bg-gray-100 dark:bg-slate-700 text-gray-500 dark:text-slate-400'
                  : 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400')}>
                  <span className={clsx('w-1.5 h-1.5 rounded-full', running && !disabled ? 'bg-green-500' : disabled ? 'bg-gray-400' : 'bg-amber-400')} />
                  {disabled ? 'Disabled' : running ? 'Running' : 'Stopped'}
                </span>
                {canWrite && id && !isMgmtIface(iface) && (
                  <>
                    <button onClick={() => toggle(id, !disabled)}
                      title={disabled ? 'Enable' : 'Disable'}
                      className={clsx('p-1.5 rounded-lg transition-colors',
                        disabled ? 'text-gray-400 hover:text-green-600 hover:bg-green-50 dark:hover:bg-green-900/20'
                        : 'text-green-600 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-900/20')}>
                      <Power className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={() => setIfaceForm(iface)} title="Edit"
                      className="p-1.5 rounded-lg text-gray-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors">
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={() => { if (confirm(`Delete WireGuard interface "${name}" and all its peers?`)) removeIface(id); }}
                      title="Delete"
                      className="p-1.5 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>

            {isMgmtIface(iface) && (
              <p className="px-5 py-2 text-xs text-indigo-800 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-900/20 flex items-start gap-1.5 border-b border-gray-200 dark:border-slate-700">
                <Lock className="w-3.5 h-3.5 mt-px flex-shrink-0" />
                <span>
                  {mgmt!.reason} This tunnel and its peers are shown read-only so the manager can&apos;t cut itself off.
                  Change them on the device itself (WinBox or the terminal).
                </span>
              </p>
            )}
            {isExpanded && (
              <div className="p-5 space-y-5">
                {/* Interface details */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {iface['public-key'] && (
                    <div className="sm:col-span-2">
                      <div className="text-xs text-gray-400 dark:text-slate-500 mb-1 flex items-center gap-1">
                        <Key className="w-3 h-3" /> Public Key
                      </div>
                      <div className="flex items-center gap-2">
                        <code className="text-xs font-mono text-gray-700 dark:text-slate-300 break-all flex-1">{iface['public-key']}</code>
                        <CopyButton text={iface['public-key']} />
                      </div>
                    </div>
                  )}
                  {iface['mtu'] && (
                    <div><div className="text-xs text-gray-400 dark:text-slate-500 mb-0.5">MTU</div><div className="text-sm text-gray-900 dark:text-white">{iface['mtu']}</div></div>
                  )}
                </div>

                {/* Peers */}
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">
                      Peers ({peers.length})
                    </h3>
                    {canWrite && !isMgmtIface(iface) && (
                      <button onClick={() => setPeerForm({ ifaceName: name })}
                        className="flex items-center gap-1 px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium rounded-lg transition-colors">
                        <Plus className="w-3 h-3" />Add Peer
                      </button>
                    )}
                  </div>

                  {peers.length === 0 ? (
                    <p className="text-sm text-gray-400 dark:text-slate-500">No peers configured.</p>
                  ) : (
                    <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-slate-700">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800/40">
                            <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">Public Key</th>
                            <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">Allowed Addresses</th>
                            <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">Endpoint</th>
                            <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">TX / RX</th>
                            <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">Last Handshake</th>
                            <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">State</th>
                            {canWrite && !isMgmtIface(iface) && <th className="px-3 py-2 text-right text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">Actions</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {peers.map((peer, i) => {
                            const peerDisabled = peer['disabled'] === 'true';
                            const peerConnected = !peerDisabled && !!peer['last-handshake'] && peer['last-handshake'] !== 'never';
                            return (
                            <tr key={peer['.id'] || i} className={clsx('border-b border-gray-100 dark:border-slate-800 transition-colors hover:bg-blue-50 dark:hover:bg-slate-700/40',
                              peerDisabled ? 'opacity-50' : i % 2 === 0 ? 'bg-white dark:bg-transparent' : 'bg-gray-50 dark:bg-slate-800/40')}>
                              <td className="px-3 py-2">
                                <div className="flex items-center gap-1">
                                  <code className="text-xs font-mono text-gray-700 dark:text-slate-300">{truncateKey(peer['public-key'] || '')}</code>
                                  {peer['public-key'] && <CopyButton text={peer['public-key']} />}
                                  {carriesManager(peer) && (
                                    <span title={mgmt!.peer_certain ? 'This peer carries the manager\u2019s connection to the device' : 'The manager\u2019s address couldn\u2019t be seen, so this peer may carry its connection'}
                                      className="ml-1 inline-flex items-center gap-0.5 px-1 py-0.5 rounded text-[10px] font-medium bg-indigo-100 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300">
                                      <Lock className="w-2.5 h-2.5" /> {mgmt!.peer_certain ? 'Manager' : 'Maybe manager'}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2 text-xs font-mono text-gray-600 dark:text-slate-300">{peer['allowed-address'] || '—'}</td>
                              <td className="px-3 py-2 text-xs text-gray-600 dark:text-slate-300">
                                {peer['endpoint-address'] ? `${peer['endpoint-address']}:${peer['endpoint-port'] || '?'}` : '—'}
                                {peer['responder'] === 'true' && (
                                  <span title="The router waits for this peer to connect and never dials it"
                                    className="ml-1.5 inline-flex px-1 py-0.5 rounded text-[10px] font-medium bg-gray-100 dark:bg-slate-700 text-gray-600 dark:text-slate-300">
                                    Responder
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-xs text-gray-500 dark:text-slate-400">
                                {(peer['tx'] || peer['rx']) ? `${formatBytes(peer['tx'] || '0')} / ${formatBytes(peer['rx'] || '0')}` : '—'}
                              </td>
                              <td className="px-3 py-2 text-xs text-gray-500 dark:text-slate-400">
                                {peer['last-handshake'] || '—'}
                              </td>
                              <td className="px-3 py-2">
                                <span className={clsx('inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium',
                                  peerDisabled ? 'bg-gray-100 dark:bg-slate-700 text-gray-500 dark:text-slate-400'
                                  : peerConnected ? 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400'
                                  : 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400')}>
                                  {peerDisabled ? 'Disabled' : peerConnected ? 'Active' : 'Never connected'}
                                </span>
                              </td>
                              {canWrite && !isMgmtIface(iface) && (() => {
                                const togglingThis = togglePeer.isPending && togglePeer.variables?.id === peer['.id'];
                                const deletingThis = deletePeer.isPending && deletePeer.variables === peer['.id'];
                                return (
                                <td className="px-3 py-2">
                                  <div className="flex items-center justify-end gap-1">
                                    <button onClick={() => togglePeer.mutate({ id: peer['.id'], disabled: !peerDisabled })}
                                      title={togglingThis ? 'Working…' : peerDisabled ? 'Enable' : 'Disable'}
                                      disabled={togglingThis}
                                      className={clsx('p-1.5 rounded-lg transition-colors disabled:opacity-50',
                                        peerDisabled ? 'text-gray-400 hover:text-green-600 hover:bg-green-50 dark:hover:bg-green-900/20'
                                        : 'text-green-600 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-900/20')}>
                                      <Power className={clsx('w-3.5 h-3.5', togglingThis && 'animate-spin')} />
                                    </button>
                                    <button onClick={() => setViewPeer({ ifaceName: name, peer })} title="View client config"
                                      className="p-1.5 rounded-lg text-gray-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors">
                                      <Eye className="w-3.5 h-3.5" />
                                    </button>
                                    <button onClick={() => setPeerForm({ ifaceName: name, existing: peer })} title="Edit"
                                      className="p-1.5 rounded-lg text-gray-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors">
                                      <Pencil className="w-3.5 h-3.5" />
                                    </button>
                                    <button onClick={() => { if (confirm('Delete this peer?')) deletePeer.mutate(peer['.id']); }}
                                      title={deletingThis ? 'Working…' : 'Delete'} disabled={deletingThis}
                                      className="p-1.5 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors disabled:opacity-50">
                                      <Trash2 className={clsx('w-3.5 h-3.5', deletingThis && 'animate-pulse')} />
                                    </button>
                                  </div>
                                </td>
                                );
                              })()}
                            </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Every device in the site at once (#209), the way CAPsMAN controllers show on
 * the Wireless page, instead of picking one device at a time. Devices with
 * WireGuard get a card; the rest are listed underneath with a way to add one.
 */
type WgCategory = 'with' | 'without' | 'unknown';

const WG_FILTERS: { key: 'all' | WgCategory; label: string; tone?: 'accent' | 'good' | 'warn' }[] = [
  { key: 'all', label: 'All', tone: 'accent' },
  { key: 'with', label: 'With interfaces', tone: 'good' },
  { key: 'without', label: 'Without interfaces', tone: 'warn' },
];

/**
 * A device with no WireGuard interface (or one the bulk overview couldn't
 * read) shown without `DeviceWireGuardCard`'s own query — that query opens a
 * live connection to the device, and mounting it for every device without an
 * interface would open one per device just to view this page.
 * "Without" is already known empty from the overview, so it gets the add
 * control directly, no extra click; "unknown" genuinely needs a fresh read,
 * so that one stays an explicit, one-click action.
 */
function EmptyWireGuardRow({ device, category, onAdd, onShowDetails }: {
  device: { id: number; name: string; device_type?: string; tags?: TagLike[] };
  category: 'without' | 'unknown';
  onAdd: () => void;
  onShowDetails: () => void;
}) {
  const canWrite = useCanWrite();
  return (
    <div className="card overflow-hidden flex items-center gap-2 px-5 py-3 hover:bg-gray-50 dark:hover:bg-slate-800/40 transition-colors">
      <DeviceTypePill type={device.device_type} />
      <Link to={`/devices/${device.id}`} className="cell-primary hover:underline">{device.name}</Link>
      <TagChips tags={device.tags} />
      <span className={clsx('flex items-center gap-1.5 text-xs font-medium',
        category === 'unknown' ? 'text-amber-700 dark:text-amber-400' : 'text-gray-500 dark:text-slate-400')}>
        <span className={clsx('w-1.5 h-1.5 rounded-full', category === 'unknown' ? 'bg-amber-400' : 'bg-gray-400')} />
        {category === 'unknown' ? 'Couldn’t be read' : 'No interfaces'}
      </span>
      {category === 'unknown' ? (
        <button onClick={onShowDetails} className="ml-auto text-xs text-blue-600 dark:text-blue-400 hover:underline">
          Show details
        </button>
      ) : canWrite && (
        <button onClick={onAdd}
          className="ml-auto flex items-center gap-1 px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors">
          <Plus className="w-3 h-3" />New Interface
        </button>
      )}
    </div>
  );
}

export default function NetworkServicesWireGuardPage() {
  const [filter, setFilter] = useState<'all' | WgCategory>('all');
  const [addingFor, setAddingFor] = useState<number | null>(null);
  const [expandedUnknown, setExpandedUnknown] = useState<Set<number>>(new Set());

  const { data: devices = [], isLoading: devicesLoading } = useQuery({
    queryKey: ['devices'],
    queryFn: () => devicesApi.list().then(r => r.data),
    staleTime: 60_000,
  });
  // How many WireGuard interfaces each device has, from the services overview.
  const { data: overview = [], isLoading: overviewLoading } = useQuery({
    queryKey: ['network-services-overview'],
    queryFn: () => networkServicesApi.overview().then(r => r.data as Record<string, unknown>[]),
    staleTime: 60_000,
    refetchInterval: (q) => liveRefetch(q.state.data as LiveRow[] | undefined),
  });
  const wgCount = new Map(overview.map((o) => [o.id as number, (o.wireguard as { total?: number } | null)?.total ?? null]));
  // No interface means nothing is in use there, same idea as Back To Home's
  // enabled/not-enabled split — one status axis, shown the same way.
  const categoryOf = (id: number): WgCategory => {
    const n = wgCount.get(id);
    return n === null ? 'unknown' : (n ?? 0) > 0 ? 'with' : 'without';
  };
  const listed = devices.filter((d) => wgCount.has(d.id));
  const counts: Record<WgCategory, number> = { with: 0, without: 0, unknown: 0 };
  for (const d of listed) counts[categoryOf(d.id)]++;

  const rank: Record<WgCategory, number> = { with: 0, without: 1, unknown: 2 };
  const visible = listed
    .filter((d) => filter === 'all' || categoryOf(d.id) === filter)
    .sort((a, b) => rank[categoryOf(a.id)] - rank[categoryOf(b.id)]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-gray-900 dark:text-white">WireGuard</h1>
        <p className="text-sm text-gray-500 dark:text-slate-400">WireGuard interfaces and peers on every device in this site</p>
      </div>

      {(devicesLoading || overviewLoading) && <div className="card p-8 text-center text-sm text-gray-400 dark:text-slate-500">Loading…</div>}

      {!devicesLoading && !overviewLoading && listed.length === 0 && (
        <div className="card p-8 text-center text-sm text-gray-400 dark:text-slate-500">No device in this site could be read.</div>
      )}

      {listed.length > 0 && (
        <FilterBar>
          <FilterSegment
            options={WG_FILTERS.map((f) => ({ value: f.key, label: `${f.label} (${f.key === 'all' ? listed.length : counts[f.key]})`, tone: f.tone }))}
            value={filter}
            onChange={setFilter}
          />
        </FilterBar>
      )}

      {addingFor != null && (
        <IfaceForm deviceId={addingFor} onClose={() => setAddingFor(null)} />
      )}

      <div className="space-y-3">
        {visible.map((d) => {
          const cat = categoryOf(d.id);
          if (cat === 'with' || expandedUnknown.has(d.id)) return <DeviceWireGuardCard key={d.id} device={d} />;
          return (
            <EmptyWireGuardRow key={d.id} device={d} category={cat}
              onAdd={() => setAddingFor(d.id)}
              onShowDetails={() => setExpandedUnknown((prev) => new Set(prev).add(d.id))} />
          );
        })}
        {visible.length === 0 && listed.length > 0 && (
          <div className="card p-8 text-center text-sm text-gray-400 dark:text-slate-500">No device matches this filter.</div>
        )}
      </div>
    </div>
  );
}
