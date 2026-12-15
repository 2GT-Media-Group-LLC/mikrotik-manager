import { useState } from 'react';
import SwitchPortDiagram from './SwitchPortDiagram';
import { PORT_COLOR_MODES, type PortColorMode } from './portColorStrip';
import type { Device } from '../../types';

const COLORS_KEY = 'faceplates.colors';
/** Each faceplate reads its device live: past this many, the rest wait for a click. */
const FIRST = 12;

const readColors = (): PortColorMode => {
  const v = localStorage.getItem(COLORS_KEY);
  return PORT_COLOR_MODES.some((m) => m.mode === v) ? v as PortColorMode : 'vlans';
};

/**
 * The Devices page's Faceplates view (#631): the devices the list's filters
 * leave, one faceplate above the other, all colored one way (remembered in
 * this browser). Ports are selected and changed as on each device's Ports tab.
 */
export default function FaceplateStack({ devices, snmpLeftOut }: { devices: Device[]; snmpLeftOut: number }) {
  const [colors, setColors] = useState<PortColorMode>(readColors);
  const [all, setAll] = useState(false);
  const color = (m: PortColorMode) => { setColors(m); localStorage.setItem(COLORS_KEY, m); };
  const shown = all ? devices : devices.slice(0, FIRST);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <span className="mono text-[11px] flex items-center gap-2" style={{ color: 'var(--ink-3)' }}>
          Port colors
          <span role="radiogroup" aria-label="Port colors" style={{ display: 'flex', border: '1px solid var(--line)', borderRadius: 6, padding: 1 }}>
            {PORT_COLOR_MODES.map(({ mode, label, title }) => (
              <button key={mode} type="button" role="radio" aria-checked={colors === mode} title={title} onClick={() => color(mode)}
                className="mono text-[11px]"
                style={{ padding: '1px 7px', borderRadius: 4, border: 0, cursor: 'pointer',
                  background: colors === mode ? 'var(--accent)' : 'transparent', color: colors === mode ? '#fff' : 'var(--ink-3)' }}>
                {label}
              </button>
            ))}
          </span>
        </span>
        <span className="mono text-[11px]" style={{ color: 'var(--ink-4)' }}>
          {devices.length} device{devices.length === 1 ? '' : 's'}
          {snmpLeftOut > 0 && ` · ${snmpLeftOut} read over SNMP, which ${snmpLeftOut === 1 ? 'has' : 'have'} no faceplate`}
          {' · double-click a port to configure it'}
        </span>
      </div>
      {devices.length === 0 ? (
        <div className="card p-8 text-center text-sm" style={{ color: 'var(--ink-3)' }}>No MikroTik devices match your filters.</div>
      ) : shown.map((d) => (
        <SwitchPortDiagram key={d.id} deviceId={d.id} deviceName={d.name} deviceModel={d.model} stacked colorOverride={colors} />
      ))}
      {!all && devices.length > FIRST && (
        <div className="flex justify-center print:hidden">
          <button type="button" className="btn-secondary text-sm" onClick={() => setAll(true)}>
            Show the other {devices.length - FIRST}
          </button>
        </div>
      )}
    </div>
  );
}
