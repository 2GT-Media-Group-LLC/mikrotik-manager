import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { backupsApi, type RestoreSkippedLine } from '../../services/api';
import { RSC_SECTIONS, splitRsc, sectionSummary, type RscSectionKey } from '../../utils/rscSections';

export interface RestoreChoice {
  /** Undefined: the whole backup. */
  sections?: RscSectionKey[];
  skip_existing: boolean;
}

/** Sections not ticked by default: tied to the hardware the backup came from (#560). */
const OFF_BY_DEFAULT: RscSectionKey[] = ['hardware'];

/**
 * What to restore (#560, #561): the backup's sections, each ticked or not,
 * and whether to skip what already exists instead of stopping there. The
 * sections come from the backup itself; a backup this account can't read
 * (one with passwords, for a non-admin) is restored whole.
 */
export function RestoreOptions({ backupId, onChange }: { backupId: number; onChange: (c: RestoreChoice) => void }) {
  const { data, isError } = useQuery({
    queryKey: ['backup-content', backupId],
    queryFn: () => backupsApi.content(backupId).then((r) => r.data),
    retry: false,
  });
  const summary = useMemo(() => (data ? sectionSummary(splitRsc(data.content)) : null), [data]);
  const present = useMemo(() => RSC_SECTIONS.filter((s) => summary?.has(s.key)), [summary]);
  // Your choice once you've ticked something; until then, everything but the hardware.
  const [chosen, setChosen] = useState<Set<RscSectionKey> | null>(null);
  const ticked = useMemo(() => chosen
    ?? (present.length ? new Set(present.map((s) => s.key).filter((k) => !OFF_BY_DEFAULT.includes(k))) : null), [chosen, present]);
  const [skip, setSkip] = useState(true);
  useEffect(() => {
    const all = ticked && present.every((s) => ticked.has(s.key));
    onChange({ sections: ticked && !all ? [...ticked] : undefined, skip_existing: skip });
  }, [ticked, skip, present]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (k: RscSectionKey) => {
    const n = new Set(ticked ?? []);
    if (n.has(k)) n.delete(k); else n.add(k);
    setChosen(n);
  };

  return (
    <div className="space-y-3 text-sm">
      {present.length > 0 && ticked && (
        <fieldset>
          <legend className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">What to restore</legend>
          <div className="grid sm:grid-cols-2 gap-x-4 gap-y-1">
            {present.map((s) => (
              <label key={s.key} className="flex items-start gap-2" title={s.description}>
                <input type="checkbox" className="mt-0.5" checked={ticked.has(s.key)} onChange={() => toggle(s.key)} />
                <span className="text-gray-800 dark:text-slate-200">
                  {s.label} <span className="text-xs text-gray-400">({summary!.get(s.key)!.lines})</span>
                </span>
              </label>
            ))}
          </div>
          {present.some((s) => OFF_BY_DEFAULT.includes(s.key)) && (
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
              Disks and board settings start unticked: they describe the hardware the backup came from, and a disk
              partition RouterOS won&apos;t recreate stops a restore.
            </p>
          )}
          {ticked.size === 0 && <p className="text-xs text-red-500 mt-1">Tick at least one section.</p>}
        </fieldset>
      )}
      {isError && <p className="text-xs text-gray-500 dark:text-slate-400">This backup is restored whole: its contents need the admin role to read.</p>}
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-0.5" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
        <span>
          <span className="text-gray-800 dark:text-slate-200">Skip what already exists</span>
          <span className="block text-xs text-gray-500 dark:text-slate-400">
            Each command runs on its own, so one that fails (an object that&apos;s already there) is skipped and listed, and
            the rest still runs. What&apos;s missing is added; what exists keeps its current settings. Off, the restore
            stops at the first command that fails.
          </span>
        </span>
      </label>
    </div>
  );
}

/** The commands a restore skipped, and why. */
export function SkippedLines({ skipped }: { skipped: RestoreSkippedLine[] }) {
  if (!skipped.length) return null;
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-xs font-medium">Skipped ({skipped.length})</summary>
      <ul className="mt-1 max-h-60 overflow-y-auto text-xs font-mono space-y-1">
        {skipped.map((s) => (
          <li key={s.line} className="break-all">
            <span className="text-gray-400">line {s.line}:</span> {s.command}
            {s.error && <span className="block pl-4 text-amber-700 dark:text-amber-400 font-sans">{s.error}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}
