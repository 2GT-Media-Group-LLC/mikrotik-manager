import { useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, Copy, Download, ShieldAlert } from 'lucide-react';
import type { RemoteSiteScriptValues } from '../../services/api';
import type { RemoteSiteObject } from '../../utils/remoteSiteScript';
import { scriptFileName } from '../../utils/remoteSiteWizard';
import type { SiteKeys } from '../../utils/remoteSiteKeys';
import { copyScript, downloadScript, type SaveResult } from '../../utils/remoteSiteScriptSave';
import { Notice, Warnings } from './parts';

/**
 * Step 3: the one script to paste into the site router's terminal. It holds
 * the router's private key, made in this browser: shown here, from memory,
 * and never sent or stored, so it can't be shown again later.
 */
export default function ScriptStep({ siteName, values, keys, message, warnings, onDone }: {
  siteName: string;
  values: RemoteSiteScriptValues;
  /** The site's key pair: its private key goes into the script, and nowhere else. */
  keys: SiteKeys;
  message?: string;
  warnings?: string[];
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  // Ticked by the user only: a copy or download that seemed to work may not have.
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const text = useRef<HTMLTextAreaElement>(null);

  const built = useMemo((): { script: string; objects: RemoteSiteObject[]; error: string | null } => {
    try {
      return { ...keys.script(values), error: null };
    } catch (e) {
      return { script: '', objects: [], error: (e as Error).message };
    }
  }, [values, keys]);

  /** Say what failed and select the script, so it can be copied by hand. */
  const after = (r: SaveResult) => {
    if (r.ok) { setSaveError(''); return; }
    setSaveError(r.message);
    text.current?.focus();
    text.current?.select();
  };
  const copy = async () => {
    const r = await copyScript(built.script, navigator.clipboard);
    after(r);
    if (r.ok) { setCopied(true); setTimeout(() => setCopied(false), 1500); }
  };
  const download = () => after(downloadScript(built.script, scriptFileName(siteName)));

  return (
    <div className="p-5 space-y-4">
      {message && <Notice tone="good">{message}</Notice>}
      <Warnings items={warnings} />

      <div className="flex items-start gap-2 p-3 rounded-lg border-2 border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-900/20" role="alert">
        <ShieldAlert className="w-5 h-5 text-red-600 dark:text-red-400 flex-shrink-0" />
        <div className="text-sm text-red-800 dark:text-red-300 space-y-1">
          <p className="font-semibold">This script contains the site router&apos;s private key.</p>
          <p>
            It is shown only now: the key was made in this browser and MikroMan doesn&apos;t keep it. Copy or
            download the script before you go on, and keep it as safe as a password. Without it, you&apos;ll have to
            remove the site and start over.
          </p>
        </div>
      </div>

      {built.error ? (
        <Notice tone="bad">Couldn&apos;t build the script: {built.error}</Notice>
      ) : (
        <>
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-medium text-gray-500 dark:text-slate-400">
                Paste into {siteName}&apos;s terminal (RouterOS 7). Safe to run twice.
              </span>
              <div className="flex gap-2">
                <button type="button" onClick={() => { void copy(); }} className="btn-secondary text-xs py-1 px-2 inline-flex items-center gap-1">
                  {copied ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />} {copied ? 'Copied' : 'Copy'}
                </button>
                <button type="button" onClick={download} className="btn-secondary text-xs py-1 px-2 inline-flex items-center gap-1">
                  <Download className="w-3.5 h-3.5" /> .rsc
                </button>
              </div>
            </div>
            <textarea ref={text} readOnly value={built.script} rows={14} spellCheck={false} wrap="off" aria-label="Site script"
              onFocus={(e) => e.currentTarget.select()}
              className="w-full text-xs font-mono bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg p-3 max-h-72 overflow-auto whitespace-pre resize-y text-gray-800 dark:text-slate-200" />
            {saveError && <Notice tone="warn" className="mt-2">{saveError}</Notice>}
          </div>

          <div>
            <h3 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-2">What it sets up on the site router</h3>
            <ul className="space-y-1.5">
              {built.objects.map((o) => (
                <li key={`${o.menu} ${o.match}`} className="text-xs text-gray-700 dark:text-slate-300">
                  <span className="mono font-medium">{o.menu}</span> — {o.description}
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-2">
              Apart from the hub&apos;s address on the <span className="mono">/ip service</span> allowed lists above, it
              changes only what carries its comment, and stops before changing anything when a name or comment it needs
              belongs to something else.
            </p>
          </div>
        </>
      )}

      <label className="flex items-start gap-2 p-2.5 rounded-lg border border-gray-200 dark:border-slate-700 cursor-pointer">
        <input type="checkbox" className="mt-0.5 w-4 h-4 rounded" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        <span className="text-sm text-gray-700 dark:text-slate-200">I have copied or downloaded the script</span>
      </label>

      <div className="flex justify-end gap-2 pt-1">
        <button type="button" className="btn-primary inline-flex items-center gap-2" disabled={!saved || !!built.error} onClick={onDone}>
          Wait for the handshake <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
