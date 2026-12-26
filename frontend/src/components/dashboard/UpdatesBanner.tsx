import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpCircle, ChevronDown, X } from 'lucide-react';
import type { Device } from '../../types';

/** Device names listed before "and N more" (#303). */
const NAMES = 6;

function Names({ kind, devices, version }: { kind: string; devices: Device[]; version: (d: Device) => string | undefined }) {
  if (devices.length === 0) return null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 [@media(pointer:coarse)]:gap-y-6">
      <span className="font-medium text-ink">{kind}</span>
      {devices.slice(0, NAMES).map((d) => (
        <Link key={d.id} to={`/devices/${d.id}?tab=firmware`} className="underline decoration-line underline-offset-4 [@media(pointer:coarse)]:py-3 hover:decoration-current">
          {d.name}{version(d) && ` (${version(d)})`}
        </Link>
      ))}
      {devices.length > NAMES && <Link to="/firmware" className="underline underline-offset-4">and {devices.length - NAMES} more</Link>}
    </div>
  );
}

/** One line for the updates waiting; the devices are a click away. */
export default function UpdatesBanner({ devices }: { devices: Device[] }) {
  const [dismissed, setDismissed] = useState<number[]>([]);
  const waiting = devices.filter((d) => !dismissed.includes(d.id));
  const ros = waiting.filter((d) => d.firmware_update_available);
  const boot = waiting.filter((d) => d.routerboard_upgrade_available);
  if (ros.length === 0 && boot.length === 0) return null;
  const counts = [ros.length && `RouterOS on ${ros.length}`, boot.length && `RouterBOOT on ${boot.length}`].filter(Boolean).join(', ');

  return (
    <div className="card flex items-start gap-2 py-1.5 pl-4 pr-1.5 text-[13px] text-ink-2">
      <details className="group min-w-0 flex-1">
        <summary className="flex min-h-8 cursor-pointer [@media(pointer:coarse)]:min-h-11 list-none items-center gap-2 rounded [&::-webkit-details-marker]:hidden">
          <ArrowUpCircle className="size-4 shrink-0 text-warn" aria-hidden="true" />
          <span className="min-w-0"><span className="font-semibold text-ink">Updates available</span> <span className="ml-1">{counts}</span></span>
          <ChevronDown className="size-3.5 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="space-y-1.5 pb-2 pl-6 pt-1">
          <Names kind="RouterOS" devices={ros} version={(d) => d.latest_ros_version} />
          <Names kind="RouterBOOT" devices={boot} version={(d) => d.upgrade_firmware_version} />
        </div>
      </details>
      <Link to="/firmware" className="inline-flex min-h-8 shrink-0 [@media(pointer:coarse)]:min-h-11 items-center rounded-md px-2.5 font-medium text-accent hover:underline">Upgrade</Link>
      <button type="button" aria-label="Hide updates" title="Hide until you reload"
        onClick={() => setDismissed((ids) => [...ids, ...ros.map((d) => d.id), ...boot.map((d) => d.id)])}
        className="flex size-8 shrink-0 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink">
        <X className="size-4" />
      </button>
    </div>
  );
}
