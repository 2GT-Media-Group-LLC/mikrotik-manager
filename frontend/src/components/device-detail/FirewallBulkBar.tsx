import { useState } from 'react';
import { ArrowUpDown, MessageSquare, Power, PowerOff, Trash2, X } from 'lucide-react';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { ruleSummary } from '../../utils/firewallSummary';

type Row = Record<string, string>;

export type BulkBody = {
  ids: string[]; action: 'enable' | 'disable' | 'delete' | 'move' | 'comment';
  position?: 'top' | 'bottom' | 'before'; destination?: string; comment?: string;
};

/**
 * What to do with the firewall rules ticked in the table (#591). Enable and
 * disable run at once; delete asks first; move and comment open a line below
 * to say where, or what, with Review changes beside the button.
 */
export default function FirewallBulkBar({ ids, rules, busy, deviceName, onRun, onReview, onClear }: {
  /** The ticked rules. */
  ids: string[];
  /** Every rule, in the device's order: where a block can be moved to. */
  rules: Row[];
  busy: boolean;
  deviceName?: string;
  onRun: (body: BulkBody) => void;
  onReview: (body: BulkBody) => Promise<unknown>;
  onClear: () => void;
}) {
  const [open, setOpen] = useState<'move' | 'comment' | null>(null);
  const [where, setWhere] = useState('top');
  const [comment, setComment] = useState('');
  const n = ids.length;
  const rulesWord = `${n} rule${n === 1 ? '' : 's'}`;
  const picked = new Set(ids);

  const moveBody = (): BulkBody => where === 'top' || where === 'bottom'
    ? { ids, action: 'move', position: where }
    : { ids, action: 'move', position: 'before', destination: where };
  const commentBody = (): BulkBody => ({ ids, action: 'comment', comment });
  const remove = () => {
    if (confirm(`Delete ${rulesWord} from the device?`)) {
      onRun({ ids, action: 'delete' });
    }
  };
  const toggle = (which: 'move' | 'comment') => setOpen((o) => (o === which ? null : which));

  return (
    <div className="sticky top-2 z-10 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-slate-800 shadow-sm text-xs">
      <div className="flex items-center gap-2 flex-wrap px-3 py-2">
        <span className="font-semibold text-blue-800 dark:text-blue-300 mr-1">{rulesWord} ticked</span>
        <button onClick={() => onRun({ ids, action: 'enable' })} disabled={busy} className="btn-secondary flex items-center gap-1.5 text-xs py-1">
          <Power className="w-3.5 h-3.5 text-green-600" /> Enable
        </button>
        <button onClick={() => onRun({ ids, action: 'disable' })} disabled={busy} className="btn-secondary flex items-center gap-1.5 text-xs py-1">
          <PowerOff className="w-3.5 h-3.5 text-gray-500" /> Disable
        </button>
        <button onClick={() => toggle('move')} disabled={busy} aria-expanded={open === 'move'}
          className="btn-secondary flex items-center gap-1.5 text-xs py-1">
          <ArrowUpDown className="w-3.5 h-3.5" /> Move…
        </button>
        <button onClick={() => toggle('comment')} disabled={busy} aria-expanded={open === 'comment'}
          className="btn-secondary flex items-center gap-1.5 text-xs py-1">
          <MessageSquare className="w-3.5 h-3.5" /> Comment…
        </button>
        <button onClick={remove} disabled={busy} className="btn-secondary flex items-center gap-1.5 text-xs py-1 text-red-600 dark:text-red-400">
          <Trash2 className="w-3.5 h-3.5" /> Delete
        </button>
        <button onClick={onClear} className="ml-auto flex items-center gap-1 text-gray-500 dark:text-slate-400 hover:text-gray-900 dark:hover:text-white">
          <X className="w-3.5 h-3.5" /> Untick all
        </button>
      </div>

      {open === 'move' && (
        <div className="flex items-center gap-2 flex-wrap px-3 py-2 border-t border-blue-200 dark:border-slate-700">
          <label htmlFor="fw-bulk-where" className="text-gray-600 dark:text-slate-300">Move them</label>
          <select id="fw-bulk-where" className="input text-xs py-1 w-auto max-w-[28rem]" value={where} onChange={(e) => setWhere(e.target.value)}>
            <option value="top">to the top</option>
            <option value="bottom">to the bottom</option>
            {rules.map((r, i) => (picked.has(r['.id']) || r.dynamic === 'true' ? null : (
              <option key={r['.id']} value={r['.id']}>
                before rule {i + 1}: {r.chain} {r.action}{r.comment ? ` (${r.comment})` : ` · ${ruleSummary(r)}`}
              </option>
            )))}
          </select>
          <span className="text-gray-500 dark:text-slate-400">They keep their order.</span>
          <div className="ml-auto flex items-center gap-2">
            <ReviewChangesButton className="text-xs py-1" deviceName={deviceName} applyLabel="Move" disabled={busy}
              request={() => onReview(moveBody())} onApply={() => { onRun(moveBody()); setOpen(null); }} />
            <button onClick={() => { onRun(moveBody()); setOpen(null); }} disabled={busy} className="btn-primary text-xs py-1">Move</button>
          </div>
        </div>
      )}

      {open === 'comment' && (
        <div className="flex items-center gap-2 flex-wrap px-3 py-2 border-t border-blue-200 dark:border-slate-700">
          <label htmlFor="fw-bulk-comment" className="text-gray-600 dark:text-slate-300">Comment</label>
          <input id="fw-bulk-comment" className="input text-xs py-1 flex-1 min-w-[12rem]" maxLength={255} value={comment}
            onChange={(e) => setComment(e.target.value)} placeholder="Leave empty to clear their comments" />
          <div className="flex items-center gap-2">
            <ReviewChangesButton className="text-xs py-1" deviceName={deviceName} applyLabel="Set comment" disabled={busy}
              request={() => onReview(commentBody())} onApply={() => { onRun(commentBody()); setOpen(null); }} />
            <button onClick={() => { onRun(commentBody()); setOpen(null); }} disabled={busy} className="btn-primary text-xs py-1">
              {comment.trim() ? 'Set comment' : 'Clear comments'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
