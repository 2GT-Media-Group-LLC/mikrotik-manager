import { CalendarClock } from 'lucide-react';
import TimedChangesList from '../components/TimedChangesList';

/** Timed changes (#580): every port change the switches will put back, and how the last ones went. */
export default function TimedChangesPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
          <CalendarClock className="w-5 h-5 text-blue-500" /> Timed Changes
        </h1>
        <p className="text-sm text-gray-600 dark:text-slate-300 mt-1 max-w-3xl">
          Port changes set to change back at a time. The switch does it by itself, from a one-time
          scheduler entry, so it happens even if this manager is down. Afterwards the manager checks
          the port is back as it was, and alerts if it isn&apos;t.
        </p>
      </div>
      <div className="card p-4">
        <TimedChangesList />
      </div>
    </div>
  );
}
