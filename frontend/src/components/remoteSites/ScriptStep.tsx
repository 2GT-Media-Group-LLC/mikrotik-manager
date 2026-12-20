import { useMemo, useState } from 'react';
import { ArrowRight, Check, Copy, Download, ShieldAlert } from 'lucide-react';
import type { RemoteSiteScriptValues } from '../../services/api';
import { buildRemoteSiteScript, remoteSiteScriptObjects } from '../../utils/remoteSiteScript';
import { scriptFileName, scriptInput } from '../../utils/remoteSiteWizard';
import { Notice, Warnings } from './parts';

/**
 * Step 3: the one script to paste into the site router's terminal. It holds
 * the router's private key, made in this browser: shown here, from memory,
 * and never sent or stored, so it can't be shown again later.
 */
export default function ScriptStep({ siteName, values, privateKey, message, warnings, onDone }: {
  siteName: string;
  values: RemoteSiteScriptValues;
  privateKey: string;
  message?: string;
  warnings?: string[];
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);

  const built = useMemo(() => {
    try {
      const input = scriptInput(values, privateKey);
      return { script: buildRemoteSiteScript(input), objects: remoteSiteScriptObjects(input), error: null };
    } catch (e) {
      return { script: '', objects: [], error: (e as Error).message };
    }
  }, [values, privateKey]);

  const copy = () => {
    navigator.clipboard.writeText(built.script).then(() => { setCopied(true); setSaved(true); setTimeout(() => setCopied(false), 1500); });
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([built.script], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url; a.download = scriptFileName(siteName); a.click();
    URL.revokeObjectURL(url);
    setSaved(true);
  };

  return (
    <div className="p-5 space-y-4">
      {message && <Notice tone="good">{message}</Notice>}
      <Warnings items={warnings} />

      <div className="flex items-start gap-2 p-3 rounded-lg border-2 border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-900/20" role="alert">
        <ShieldAlert className="w-5 h-5 text-red-600 dark:text-red-400 flex-shrink-0" />
        <div className="text-sm text-red-800 dark:text-red-300 space-y-1">
          <p className="font-semibold">This script contains the site router&apos;s private key.</p>
          <p>
            It is shown only now: the key was made in this browser and MikroTik Manager doesn&apos;t keep it. Copy or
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
                <button type="button" onClick={copy} className="btn-secondary text-xs py-1 px-2 inline-flex items-center gap-1">
                  {copied ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />} {copied ? 'Copied' : 'Copy'}
                </button>
                <button type="button" onClick={download} className="btn-secondary text-xs py-1 px-2 inline-flex items-center gap-1">
                  <Download className="w-3.5 h-3.5" /> .rsc
                </button>
              </div>
            </div>
            <pre className="text-xs font-mono bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg p-3 max-h-72 overflow-auto whitespace-pre select-all"
              aria-label="Site script" tabIndex={0}>{built.script}</pre>
          </div>

          <div>
            <h3 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-2">What it sets up on the site router</h3>
            <ul className="space-y-1.5">
              {built.objects.map((o) => (
                <li key={o.menu} className="text-xs text-gray-700 dark:text-slate-300">
                  <span className="mono font-medium">{o.menu}</span> — {o.description}
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-2">
              It changes only what carries its comment, and stops before changing anything when a name or comment it
              needs belongs to something else.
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
