import type { ReactNode } from 'react';
import { AlertCircle, AlertTriangle, Check, CheckCircle, Info } from 'lucide-react';
import clsx from 'clsx';
import { WIZARD_STEPS, type WizardStep } from '../../utils/remoteSiteWizard';

export const hint = 'text-[11px] text-gray-500 dark:text-slate-400 mt-1';
export const fieldError = 'text-[11px] text-red-600 dark:text-red-400 mt-1';

const TONES = {
  info: { box: 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-300', Icon: Info },
  warn: { box: 'bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300', Icon: AlertTriangle },
  bad: { box: 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 text-red-700 dark:text-red-400', Icon: AlertCircle },
  good: { box: 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800 text-green-800 dark:text-green-300', Icon: CheckCircle },
} as const;
const TONE = new Map(Object.entries(TONES)) as Map<keyof typeof TONES, (typeof TONES)[keyof typeof TONES]>;

/** A boxed message, as the other modals show errors and warnings. */
export function Notice({ tone, children, className }: { tone: keyof typeof TONES; children: ReactNode; className?: string }) {
  const { box, Icon } = TONE.get(tone) ?? TONES.info;
  return (
    <div className={clsx('flex items-start gap-2 p-3 border rounded-lg text-sm', box, className)}>
      <Icon className="w-4 h-4 flex-shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0 space-y-1">{children}</div>
    </div>
  );
}

/** Warnings a response carried, one line each. */
export function Warnings({ items }: { items?: string[] }) {
  if (!items?.length) return null;
  return (
    <Notice tone="warn">
      {items.map((w) => <p key={w}>{w}</p>)}
    </Notice>
  );
}

/** Hub · Site · Script · Handshake · Add, with the current step marked. */
export function StepIndicator({ step }: { step: WizardStep }) {
  const at = step === 'done' ? WIZARD_STEPS.length : WIZARD_STEPS.findIndex((s) => s.id === step);
  return (
    <ol className="flex flex-wrap items-center gap-x-1 gap-y-1 px-5 pt-4 text-xs" aria-label="Steps">
      {WIZARD_STEPS.map((s, i) => (
        <li key={s.id} className="flex items-center gap-1" aria-current={i === at ? 'step' : undefined}>
          {i > 0 && <span className="w-4 h-px bg-gray-300 dark:bg-slate-600 mx-0.5" />}
          <span className={clsx('w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-semibold',
            i < at ? 'bg-green-600 text-white'
              : i === at ? 'bg-blue-600 text-white'
                : 'bg-gray-200 text-gray-500 dark:bg-slate-700 dark:text-slate-400')}>
            {i < at ? <Check className="w-3 h-3" /> : i + 1}
          </span>
          <span className={clsx(i === at ? 'font-medium text-gray-900 dark:text-white' : 'text-gray-500 dark:text-slate-400')}>{s.label}</span>
        </li>
      ))}
    </ol>
  );
}
