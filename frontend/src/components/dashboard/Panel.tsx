import type { ReactNode } from 'react';
import DashboardCardLink from './DashboardCardLink';

/** Taller buttons where a finger does the pointing. */
export const TOUCH = '[@media(pointer:coarse)]:min-h-11';

export function Panel({ title, to, aside, className = '', children }: {
  title: string; to?: string; aside?: ReactNode; className?: string; children: ReactNode;
}) {
  return (
    <section className={`card flex min-w-0 flex-col px-5 pb-5 pt-3 ${className}`}>
      <div className="mb-2 flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {to ? <DashboardCardLink to={to} title={title} /> : <h2 className="text-[13px] font-semibold text-ink">{title}</h2>}
        {aside}
      </div>
      {children}
    </section>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => (
  <div className="flex min-h-20 flex-1 items-center justify-center text-[13px] text-ink-3">{children}</div>
);
