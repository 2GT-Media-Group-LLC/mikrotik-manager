import type { ReactNode } from 'react';

export default function HelpDetails({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="max-w-md text-xs text-gray-600 dark:text-slate-300">
      <summary className="min-h-6 cursor-pointer py-1 font-medium text-blue-700 dark:text-blue-300">
        {label}
      </summary>
      <div className="mb-2 rounded-md bg-gray-50 p-2 dark:bg-slate-800/60">{children}</div>
    </details>
  );
}
