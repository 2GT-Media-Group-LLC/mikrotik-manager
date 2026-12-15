import { useNavigate } from 'react-router-dom';
import type { GatewayView } from '../../services/api';
import { displayName, makeModel, roleLabel, snmpStatus, type SnmpStatus } from '../../utils/snmpDevices';
import { ROLE_ICON } from './SnmpDeviceDetails';

const DOT: Record<SnmpStatus, string> = { online: 'var(--good)', offline: 'var(--bad)', paused: 'var(--ink-4)', unknown: 'var(--ink-4)' };
const DOT_TITLE: Record<SnmpStatus, string> = { online: 'Answering', offline: 'Not answering', paused: 'Not read (turned off)', unknown: 'Not read yet' };

export function uptime(sec: number | null | undefined): string {
  if (sec == null) return '—';
  const d = Math.floor(sec / 86_400); const h = Math.floor((sec % 86_400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

const pct = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v)}%`);

/** A group's heading row inside the Devices card: "MikroTik · 12". */
export function GroupHeading({ label, count, note }: { label: string; count: number; note?: string }) {
  return (
    <div className="flex items-baseline gap-2 px-4 py-2" style={{ background: 'var(--surface-2)', borderBottom: '1px solid var(--line)' }}>
      <h2 className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ink-2)' }}>{label}</h2>
      <span className="mono text-[11px]" style={{ color: 'var(--ink-4)' }}>{count}</span>
      {note && <span className="text-[11px] truncate" style={{ color: 'var(--ink-4)' }}>{note}</span>}
    </div>
  );
}

/**
 * The SNMP-connected group of the Devices card (#607): other makes' devices
 * read over SNMP, with the columns SNMP gives. A row opens its device page.
 */
export default function SnmpDeviceGroup({ devices, topBorder }: { devices: GatewayView[]; topBorder: boolean }) {
  const navigate = useNavigate();
  if (!devices.length) return null;
  const head = 'table-header px-4 py-[10px] text-left';
  // Clients, when an access point here reports them (its maker's MIB).
  const wifi = devices.some((g) => g.status?.wireless);
  return (
    <div style={topBorder ? { borderTop: '1px solid var(--line)' } : undefined}>
      <GroupHeading label="SNMP-connected" count={devices.length} note="Other makes, read over SNMP" />
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr style={{ borderBottom: '1px solid var(--line)' }}>
              <th className={head} style={{ width: 28 }}><span className="sr-only">Status</span></th>
              <th className={head}>Name</th>
              <th className={head}>Role</th>
              <th className={head}>Make / Model</th>
              <th className={head}>IP</th>
              <th className={head}>Site</th>
              {wifi && <th className={`${head} text-right`}>Clients</th>}
              <th className={`${head} text-right`}>CPU</th>
              <th className={`${head} text-right`}>Memory</th>
              <th className={head}>Uptime</th>
            </tr>
          </thead>
          <tbody>
            {devices.map((g, i) => {
              const st = snmpStatus(g);
              const Icon = ROLE_ICON[g.role ?? 'gateway'];
              const mm = makeModel(g);
              return (
                <tr
                  key={g.id}
                  className="cursor-pointer transition-colors"
                  style={{ borderBottom: i < devices.length - 1 ? '1px solid var(--line-soft)' : 'none' }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface-2)')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                  onClick={() => navigate(`/snmp-devices/${g.id}`)}
                >
                  <td className="pl-4 pr-0 py-[12px]">
                    <span title={g.last_error ? `${DOT_TITLE[st]}: ${g.last_error}` : DOT_TITLE[st]}
                      style={{ width: 8, height: 8, borderRadius: 999, display: 'inline-block', background: DOT[st],
                        boxShadow: st === 'online' ? `0 0 0 2px ${DOT[st]}33, 0 0 8px ${DOT[st]}88` : 'none' }} />
                  </td>
                  <td className="px-4 py-[12px]"><span className="cell-primary nowrap-compact">{displayName(g)}</span></td>
                  <td className="px-4 py-[12px]">
                    <span className="inline-flex items-center gap-1 text-[11.5px]" style={{ color: 'var(--ink-2)' }}><Icon className="w-3.5 h-3.5" />{roleLabel(g.role)}</span>
                  </td>
                  <td className="px-4 py-[12px]">
                    <span className="mono text-[11.5px] truncate-compact block" style={{ color: 'var(--ink-2)', maxWidth: '14rem' }} title={g.status?.system.description || mm || undefined}>{mm || '—'}</span>
                  </td>
                  <td className="px-4 py-[12px]"><span className="mono text-[11.5px]" style={{ color: 'var(--ink-2)' }}>{g.address}</span></td>
                  <td className="px-4 py-[12px]"><span className="text-[11.5px]" style={{ color: 'var(--ink-3)' }}>{g.sites.map((s) => s.name ?? `#${s.id}`).join(', ')}</span></td>
                  {wifi && <td className="px-4 py-[12px] text-right"><span className="mono text-[11.5px]" style={{ color: 'var(--ink-2)' }}>{g.status?.wireless?.clients ?? '—'}</span></td>}
                  <td className="px-4 py-[12px] text-right"><span className="mono text-[11.5px]" style={{ color: 'var(--ink-2)' }}>{pct(g.status?.cpuPct)}</span></td>
                  <td className="px-4 py-[12px] text-right"><span className="mono text-[11.5px]" style={{ color: 'var(--ink-2)' }}>{pct(g.status?.memPct)}</span></td>
                  <td className="px-4 py-[12px]"><span className="mono text-[11.5px]" style={{ color: 'var(--ink-3)' }}>{uptime(g.status?.system.uptimeSec)}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
