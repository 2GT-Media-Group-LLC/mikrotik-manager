import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { LifeBuoy, Upload, Loader2, Search, Download, AlertTriangle, FileText } from 'lucide-react';
import clsx from 'clsx';
import { devicesApi, supportFilesApi } from '../services/api';
import { parseSupout, type SupoutFile } from '../utils/supout';
import { useAdminIn } from '../hooks/useCanWrite';
import { formatBytes } from '../utils/formatBytes';

interface Opened extends SupoutFile { title: string; raw: Blob }

/** The matches of `term` in `text`, highlighted; plain text when there's no term. */
function Highlighted({ text, term }: { text: string; term: string }) {
  if (!term) return <>{text}</>;
  const parts = text.split(new RegExp(`(${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'));
  return <>{parts.map((p, i) => (i % 2 ? <mark key={i} className="bg-amber-200 dark:bg-amber-600/60 text-inherit rounded-sm">{p}</mark> : p))}</>;
}

/**
 * Support files (#483): open a RouterOS supout.rif, or make one on a device,
 * and read it here. A file opened from this computer is decoded in the
 * browser and never uploaded anywhere.
 */
export default function SupportFilesPage() {
  const [params, setParams] = useSearchParams();
  const [opened, setOpened] = useState<Opened | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(0);
  const [filter, setFilter] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const adminIn = useAdminIn();
  const { data: devices } = useQuery({ queryKey: ['devices'], queryFn: () => devicesApi.list().then((r) => r.data) });
  const eligible = useMemo(() => (devices ?? []).filter((d) => adminIn(d.site_id) && !d.ssh_only)
    .sort((a, b) => a.name.localeCompare(b.name)), [devices, adminIn]);
  const [deviceId, setDeviceId] = useState<number | null>(() => Number(params.get('device')) || null);

  const open = async (raw: Blob, title: string) => {
    setBusy('Decoding…'); setError('');
    try {
      const file = await parseSupout(await raw.text());
      setOpened({ ...file, title, raw });
      setSelected(0); setFilter('');
    } catch (e) {
      setError(`This file couldn't be read: ${(e as Error).message}`);
    } finally { setBusy(''); }
  };

  // Making one on a device: start, follow the job, collect.
  const [making, setMaking] = useState<number | null>(null);
  const { data: job } = useQuery({
    queryKey: ['support-file', making],
    queryFn: () => supportFilesApi.status(making!).then((r) => r.data),
    enabled: making != null,
    refetchInterval: 2_000,
  });
  useEffect(() => {
    if (making == null || !job) return;
    if (job.status === 'failed') { setError(job.error ?? 'The support file could not be made.'); setMaking(null); setBusy(''); }
    if (job.status === 'ready') {
      const id = making;
      setMaking(null);
      setBusy('Downloading…');
      supportFilesApi.file(id).then((r) => {
        const name = eligible.find((d) => d.id === id)?.name ?? `device ${id}`;
        return open(r.data, `${name}, ${new Date().toLocaleString()}`);
      }).catch(() => { setError('The finished file could not be collected. Make it again.'); setBusy(''); });
    }
  }, [job, making]); // eslint-disable-line react-hooks/exhaustive-deps

  const make = async () => {
    if (deviceId == null) return;
    setError(''); setOpened(null);
    try {
      await supportFilesApi.start(deviceId);
      setMaking(deviceId);
      setParams((p) => { const n = new URLSearchParams(p); n.set('device', String(deviceId)); return n; }, { replace: true });
    } catch (e) {
      setError((e as { response?: { data?: { error?: string } } }).response?.data?.error ?? 'It could not be started.');
    }
  };

  const save = () => {
    if (!opened) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(opened.raw);
    a.download = `${opened.title.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80)}-supout.rif`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  const term = filter.trim();
  const shown = useMemo(() => (opened?.sections ?? []).map((s, i) => ({ ...s, i, hits: term
    ? (s.text.toLowerCase().split(term.toLowerCase()).length - 1) + (s.name.toLowerCase().includes(term.toLowerCase()) ? 1 : 0) : 0 }))
    .filter((s) => !term || s.hits > 0), [opened, term]);
  // A search that leaves the open section out moves to the first section that matches.
  useEffect(() => {
    if (term && shown.length > 0 && !shown.some((s) => s.i === selected)) setSelected(shown[0].i);
  }, [term, shown, selected]);
  const current = opened?.sections[selected];

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <LifeBuoy className="w-5 h-5 text-blue-500" />
        <h1 className="text-xl font-semibold text-gray-900 dark:text-white">Support Files</h1>
      </div>
      <p className="text-sm text-gray-500 dark:text-slate-400 max-w-3xl">
        Read a RouterOS support file (supout.rif) here instead of sending it to MikroTik or a website. A file opened from
        this computer is decoded in your browser and never uploaded. Or make one on a device and open it in one step.
      </p>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="card p-4">
          <h2 className="text-sm font-semibold text-gray-800 dark:text-slate-100 mb-1">Open a support file</h2>
          <p className="text-xs text-gray-500 dark:text-slate-400 mb-3">From Winbox (Files → Make Supout.rif), or one someone sent you.</p>
          <input ref={fileInput} type="file" accept=".rif" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void open(f, f.name); e.target.value = ''; }} />
          <button className="btn-secondary flex items-center gap-2" onClick={() => fileInput.current?.click()} disabled={!!busy || making != null}>
            <Upload className="w-4 h-4" />Choose a .rif file
          </button>
        </div>
        <div className="card p-4">
          <h2 className="text-sm font-semibold text-gray-800 dark:text-slate-100 mb-1">Make one on a device</h2>
          <p className="text-xs text-gray-500 dark:text-slate-400 mb-3">
            RouterOS 7.13 or later. It&apos;s heavy work for the device: seconds on most, minutes on a slow one. The file is
            removed from the device once it&apos;s read. Needs the admin role in the device&apos;s site.
          </p>
          <div className="flex flex-wrap gap-2">
            <select className="input flex-1 min-w-[12rem]" value={deviceId ?? ''} onChange={(e) => setDeviceId(Number(e.target.value) || null)}
              disabled={making != null}>
              <option value="">Choose a device…</option>
              {eligible.map((d) => <option key={d.id} value={d.id}>{d.name}{d.ros_version ? ` (${d.ros_version})` : ''}</option>)}
            </select>
            <button className="btn-primary flex items-center gap-2" onClick={() => void make()} disabled={deviceId == null || making != null || !!busy}>
              {making != null ? <Loader2 className="w-4 h-4 animate-spin" /> : <LifeBuoy className="w-4 h-4" />}Make and open
            </button>
          </div>
          {making != null && <p className="text-xs text-gray-500 dark:text-slate-400 mt-2">{job?.step ?? 'Starting'}…</p>}
        </div>
      </div>

      {busy && <div className="text-sm text-gray-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />{busy}</div>}
      {error && <div className="text-sm text-red-600 dark:text-red-400 flex items-start gap-2"><AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />{error}</div>}

      {opened && (
        <div className="card overflow-hidden">
          <div className="px-4 py-3 border-b border-gray-200 dark:border-slate-700 flex flex-wrap items-center gap-3">
            <FileText className="w-4 h-4 text-gray-400" />
            <span className="text-sm font-semibold text-gray-800 dark:text-slate-100 truncate">{opened.title}</span>
            <span className="text-xs text-gray-400">{opened.sections.length} sections · {formatBytes(opened.sections.reduce((s, x) => s + x.bytes, 0))}</span>
            <div className="ml-auto flex items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-gray-400" />
                <input className="input pl-7 py-1 text-sm w-56" placeholder="Search every section" value={filter} onChange={(e) => setFilter(e.target.value)} />
              </div>
              <button className="btn-secondary flex items-center gap-1.5 text-sm" onClick={save} title="Save the .rif file to this computer">
                <Download className="w-4 h-4" />Save .rif
              </button>
            </div>
          </div>
          {opened.errors.length > 0 && (
            <div className="px-4 py-2 text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20">
              {opened.errors.join(' ')}
            </div>
          )}
          {opened.sections.length > 0 && (
            <div className="grid md:grid-cols-[16rem_minmax(0,1fr)] min-h-[32rem]">
              <div className="border-r border-gray-200 dark:border-slate-700 max-h-[70vh] overflow-y-auto">
                {shown.length === 0 && <div className="p-3 text-xs text-gray-400">No section mentions “{term}”.</div>}
                {shown.map((s) => (
                  <button key={s.i} onClick={() => setSelected(s.i)}
                    className={clsx('w-full text-left px-3 py-1.5 text-sm flex items-center gap-2 hover:bg-gray-50 dark:hover:bg-slate-700/40',
                      s.i === selected && 'bg-blue-50 dark:bg-slate-700/60 font-medium')}>
                    <span className="truncate flex-1 text-gray-800 dark:text-slate-200">{s.name}</span>
                    <span className="text-[11px] text-gray-400 flex-shrink-0">{term ? `${s.hits}×` : formatBytes(s.bytes)}</span>
                  </button>
                ))}
              </div>
              <div className="min-w-0">
                {current && (
                  <>
                    <div className="px-4 py-2 border-b border-gray-100 dark:border-slate-800 text-xs text-gray-500 dark:text-slate-400">
                      <span className="font-mono text-gray-700 dark:text-slate-200">{current.name}</span> · {formatBytes(current.bytes)}
                    </div>
                    <pre className="p-4 text-[12px] leading-5 font-mono whitespace-pre overflow-auto max-h-[66vh] text-gray-800 dark:text-slate-200">
                      <Highlighted text={current.text} term={term} />
                    </pre>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
