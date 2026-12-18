import { Link, useNavigate } from 'react-router-dom';
import type { UnifiConsoleView, UnifiDeviceView } from '../../services/api';
import { roleLabel } from '../../utils/snmpDevices';
import { stateLabel } from '../../utils/unifiDevices';
import { ROLE_ICON } from '../snmp/SnmpDeviceDetails';
import { GroupHeading, uptime } from '../snmp/SnmpDeviceGroup';

const pct = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v)}%`);

/**
 * The UniFi group of the Devices card (1.2): devices a UniFi console reports,
 * by role like SNMP devices. A row opens the device's page.
 */
export default function UnifiDeviceGroup({ devices, topBorder, consoles }: {
  devices: UnifiDeviceView[];
  topBorder: boolean;
  /** The consoles they come from, linked under the heading. */
  consoles?: UnifiConsoleView[];
}) {
  const navigate = useNavigate();
  if (!devices.length) return null;
  const head = 'table-header px-4 py-[10px] text-left';
  const cell = 'px-4 py-[12px]';
  const mono = { color: 'var(--ink-2)' };
  return (
    <div style={topBorder ? { borderTop: '1px solid var(--line)' } : undefined}>
      <GroupHeading label="UniFi" count={devices.length} note="From UniFi consoles" />
      {consoles && consoles.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1.5 text-[11.5px]" style={{ borderBottom: '1px solid var(--line-soft)', color: 'var(--ink-3)' }}>
          <span>Console{consoles.length === 1 ? '' : 's'}:</span>
          {consoles.map((c) => (
            <Link key={c.id} to={`/unifi-consoles/${c.id}`} className="underline hover:text-ink" title={c.last_error ? `Not answering: ${c.last_error}` : undefined}>
              {c.name || c.url.replace(/^https:\/\//, '')}{c.last_error ? ' (not answering)' : ''}
            </Link>
          ))}
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr style={{ borderBottom: '1px solid var(--line)' }}>
              <th className={head} style={{ width: 28 }}><span className="sr-only">Status</span></th>
              <th className={head}>Name</th>
              <th className={head}>Role</th>
              <th className={head}>Model</th>
              <th className={head}>IP</th>
              <th className={head}>Site</th>
              <th className={`${head} text-right`}>Clients</th>
              <th className={`${head} text-right`}>CPU</th>
              <th className={`${head} text-right`}>Memory</th>
              <th className={head}>Uptime</th>
              <th className={head}>Firmware</th>
            </tr>
          </thead>
          <tbody>
            {devices.map((d, i) => {
              const Icon = ROLE_ICON[d.role];
              const color = d.online ? 'var(--good)' : d.quiet ? 'var(--ink-4)' : 'var(--bad)';
              const title = d.online ? 'Online' : d.quiet ? `${stateLabel(d.state)} since it was added: no alerts until it's been online` : stateLabel(d.state);
              return (
                <tr
                  key={d.id}
                  className="cursor-pointer transition-colors"
                  style={{ borderBottom: i < devices.length - 1 ? '1px solid var(--line-soft)' : 'none' }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface-2)')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                  onClick={() => navigate(`/unifi-devices/${d.id}`)}
                >
                  <td className="pl-4 pr-0 py-[12px]">
                    <span title={title} style={{ width: 8, height: 8, borderRadius: 999, display: 'inline-block', background: color,
                      boxShadow: d.online ? `0 0 0 2px ${color}33, 0 0 8px ${color}88` : 'none' }} />
                  </td>
                  <td className={cell}><span className="cell-primary nowrap-compact">{d.name}</span></td>
                  <td className={cell}>
                    <span className="inline-flex items-center gap-1 text-[11.5px]" style={mono}><Icon className="w-3.5 h-3.5" />{roleLabel(d.role)}</span>
                  </td>
                  <td className={cell}><span className="mono text-[11.5px] truncate-compact block" style={{ ...mono, maxWidth: '14rem' }}>{d.model ?? '—'}</span></td>
                  <td className={cell}><span className="mono text-[11.5px]" style={mono}>{d.ip ?? '—'}</span></td>
                  <td className={cell}><span className="text-[11.5px]" style={{ color: 'var(--ink-3)' }}>{d.site_name ?? `#${d.site_id}`}</span></td>
                  <td className={`${cell} text-right`}><span className="mono text-[11.5px]" style={mono}>{d.online ? d.clients : '—'}</span></td>
                  <td className={`${cell} text-right`}><span className="mono text-[11.5px]" style={mono}>{pct(d.stats?.cpuPct)}</span></td>
                  <td className={`${cell} text-right`}><span className="mono text-[11.5px]" style={mono}>{pct(d.stats?.memPct)}</span></td>
                  <td className={cell}><span className="mono text-[11.5px]" style={{ color: 'var(--ink-3)' }}>{uptime(d.stats?.uptimeSec)}</span></td>
                  <td className={cell}>
                    <span className="mono text-[11.5px]" style={mono}>{d.firmware ?? '—'}</span>
                    {d.firmware_updatable && <span className="ml-1.5 text-[10.5px] px-1.5 py-0.5 rounded" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>update</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
