import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';

export default function DashboardCardLink({ to, title }: { to: string; title: string }) {
  return (
    <h2 className="text-[13px] font-semibold text-ink">
      <Link to={to} className="inline-flex min-h-6 items-center [@media(pointer:coarse)]:min-h-11 gap-1 rounded hover:underline underline-offset-2">
        {title}
        <ChevronRight className="size-3.5 shrink-0 text-ink-3" aria-hidden="true" />
      </Link>
    </h2>
  );
}
