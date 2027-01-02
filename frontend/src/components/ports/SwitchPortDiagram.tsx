import { usePrinting, PRINT_PAGE_PX } from '../../hooks/usePrinting';
import { useDateTimeFormat } from '../../hooks/useDateTimeFormat';
import { vlanRoleData, vlanRoleFormFrom, inheritedVlanRole, vlanRoleChanged, vlanRoleError, type VlanRoleForm, type PortVlanData } from '../../utils/portVlanForm';
import { portVlanSummary } from '../../utils/portVlanSummary';
import { bondMembers, bondColors, BOND_COLORS } from '../../utils/bondColors';
import { useContext, useState, useEffect, useMemo } from 'react';
import { useRememberedRange } from '../../hooks/useRememberedRange';
import ReviewChangesButton from '../common/ReviewChangesButton';
import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, X, Check, AlertCircle, Activity, Link2, Trash2, Network, Users, Wifi, ShieldCheck, AlertTriangle, LayoutGrid, ExternalLink, Zap, CalendarClock, Tag } from 'lucide-react';
import { defaultRevertAt, revertAtError, revertAtIso } from '../../utils/timedChange';
import { devicesApi, metricsApi, portTagsApi, vlanColorsApi, bridgeColorsApi, type PortErrorSummary, type OpticStatus } from '../../services/api';
import { speedBand, speedLegend } from '../../utils/portSpeedColors';
import { portKind, type PortKind, type PortVlanMode } from '../../utils/portVlanMode';
import { PortColorContext, PortColorStrip, PortKindLetter, PORT_COLOR_MODES, PORT_KINDS, PORT_KIND_TITLE, DOT1X_COLOR, dot1xMoved, type StripTag, type PortColorMode } from './portColorStrip';
import { portVlans, portHorizon, vlanColorMap, type PortVlans } from '../../utils/portVlanColors';
import { VlanColorSwatch, BridgeColorSwatch } from './LegendColorSwatch';
import PortTagsModal from './PortTagsModal';
import { chartTooltip } from '../common/chartTooltip';
import FloatingWindow from '../common/FloatingWindow';
import { useCanWrite } from '../../hooks/useCanWrite';
import ChangeGuardDialog, { guardOutcomeMessage, LockoutVerdictDialog, lockoutVerdictOf, type GuardResult, type LockoutVerdict } from '../ChangeGuardDialog';
import type { SwitchPort, Vlan, TrafficPoint, PortMonitorData, PortClient } from '../../types';
import { classifyPort, emptyCageNote, portBasis, portSortKey } from '../../utils/portClass';
import { parseVlanList, toggleVlan, formatVlanList } from '../../utils/vlanList';
import { changeErrorText } from '../../utils/changeError';
import {
  staggerBlocks, chunkRows, resolveColumns, plateColumns, plateScale, TILE_PX, PORTS_TILE_PX,
  DENSITY_OPTIONS, parseDensity, densityLabel, type Density, type StaggerBlock,
} from '../../utils/faceplateLayout';
import { lookupModelLayout, resolveEvenOnTop, arrangeSfp, stackCages, cageTiles } from '../../utils/faceplateModels';
import FrontPanel, { type PanelPortView } from './FrontPanel';
import { frontPanelFor, panelScale, placeOnPanel } from '../../utils/frontPanels';
import PortGlyph, { glyphKind, moduleFace, moduleMedia, GLYPH_WIDTH, GLYPH_SCALE } from './PortGlyph';
import { useThemeStore } from '../../store/themeStore';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Legend,
} from 'recharts';
import { formatDistanceToNow } from 'date-fns';
import clsx from 'clsx';
import { portMtuError, portMtuMax } from '../../utils/mtu';
import { formatBitRate } from '../../utils/trafficUnits';

/** Move-dialog targets that aren't bridge names (#258). */
const NEW_BRIDGE = '\u0000new';
const NO_BRIDGE = '\u0000none';


interface Props {
  deviceId: number;
  deviceName?: string;
  /** For remembering which row the odd ports are on, per model (#277). */
  deviceModel?: string | null;
  autoOpenBridge?: string;
  onBridgeOpened?: () => void;
  /**
   * One of several faceplates stacked on a page (#631): just the faceplate,
   * headed by the device's name, without the port table; the page picks the
   * port colors for all of them.
   */
  stacked?: boolean;
  colorOverride?: PortColorMode;
}

interface PortEditForm {
  disabled: boolean;
  comment: string;
  /** As typed; sent only when it differs from the port's MTU. */
  mtu: string;
  poe_out: 'auto-on' | 'forced-on' | 'off' | '';
  fec_mode: 'clause-74' | 'clause-91' | 'off' | '';
  tx_flow_control: 'on' | 'off' | 'auto' | '';
  rx_flow_control: 'on' | 'off' | 'auto' | '';
  auto_negotiation: boolean | null; // null = no change
  speed: string;
  vlan_mode: PortVlanMode;
  pvid: number;
  tagged_vlans: string; // comma-separated string
}

interface CreateTrunkForm {
  name: string;
  mode: '802.3ad' | 'balance-xor' | 'active-backup';
  lacp_rate: 'slow' | 'fast';
  transmit_hash_policy: 'layer2' | 'layer2+3' | 'layer3+4' | '';
  mtu: string;
  min_links: string;
}

interface BondEditForm {
  mode: '802.3ad' | 'balance-xor' | 'active-backup';
  lacp_rate: 'slow' | 'fast';
  transmit_hash_policy: 'layer2' | 'layer2+3' | 'layer3+4' | '';
  mtu: string;
  min_links: string;
  members: string[];
}

function portState(port: SwitchPort): 'up' | 'down' | 'disabled' {
  if (port.disabled) return 'disabled';
  if (port.running) return 'up';
  return 'down';
}

/** One line for a port's tooltip: what its error counters did this hour (#249). */
function portErrorLine(e: PortErrorSummary): string {
  const parts = [
    e.hour.fcs ? `FCS ${e.hour.fcs}` : '', e.hour.align ? `alignment ${e.hour.align}` : '',
    e.hour.overflow ? `overflow ${e.hour.overflow}` : '', e.hour.other ? `other ${e.hour.other}` : '',
  ].filter(Boolean);
  const errs = parts.length ? `errors this hour: ${parts.join(', ')} (${e.rate_per_min}/min now${e.overflow_per_min ? `, overflow ${e.overflow_per_min}/min` : ''})` : '';
  const flaps = e.hour.link_downs ? `link down ${e.hour.link_downs}× this hour` : '';
  return [errs, flaps].filter(Boolean).join('; ');
}

/** The bond a faceplate tile belongs to: a member port, or the bond itself. */
interface TileBond { name: string; color: string; member: boolean }

/** What a port shows wherever it's drawn: its state, the color of a problem, and its tooltip. */
function portLook(port: SwitchPort, { bond, watts, poe, errors, optic, vlanKind, side, unused }: {
  bond?: TileBond; watts?: number; poe?: boolean; errors?: PortErrorSummary; optic?: OpticStatus; vlanKind: PortKind | null;
  /** One socket of a combo port, and whether it's the one not in use. */
  side?: 'sfp' | 'copper'; unused?: boolean;
}) {
  const state = unused && port.running && !port.disabled ? 'down' : portState(port);
  // Errors outrank the up/down colors: a port can be up and failing (#249).
  // Optics losing light count the same way (red past the threshold, yellow halfway).
  const tone = unused ? null : errors?.state === 'alert' || optic?.state === 'alert' ? 'var(--bad)'
    : errors?.state === 'errors' || optic?.state === 'watch' ? 'var(--warn)' : null;
  const problems = [errors?.state ? portErrorLine(errors) : '', optic?.state && optic.reason ? `optic: ${optic.reason}` : '']
    .filter(Boolean).join('; ');
  const moduleNote = port.sfp_present && side !== 'copper'
    ? ` · module: ${[port.sfp_vendor, port.sfp_connector].filter(Boolean).join(', ') || port.sfp_type || 'present'}` : '';
  const title = `${port.name}${port.comment || port.bridgeInfo?.config_json?.comment ? ` — ${port.comment || port.bridgeInfo?.config_json?.comment}` : ''}${port.link_rate || port.speed ? ` · ${port.link_rate || port.speed}` : ''}${watts && watts > 0 ? ` · ${watts.toFixed(1)}W PoE` : poe ? ' · PoE, not powering anything' : ''}${moduleNote}${vlanKind ? ` · ${vlanKind} port` : ''}${problems ? ` · ${problems}` : ''}${bond?.member ? ` · in bond ${bond.name}` : ''}`;
  return { state, tone, title };
}

function PortTile({
  port, selected, hovered, bond, watts, poe, errors, optic, wholeCage, label,
  onClick, onMouseEnter, onMouseLeave, onDoubleClick,
}: {
  port: SwitchPort; selected: boolean; hovered: boolean; bond?: TileBond; watts?: number; poe?: boolean;
  errors?: PortErrorSummary; optic?: OpticStatus;
  /** A QSFP cage shown as one port: drawn as the whole cage, not a lane. */
  wholeCage?: boolean;
  /** Shown under the port in place of its own label: "Q1" for a whole cage. */
  label?: string;
  onClick: (e: React.MouseEvent) => void;
  onMouseEnter: () => void; onMouseLeave: () => void; onDoubleClick: () => void;
}) {
  const vlanKind = useContext(PortColorContext).kindsByPort?.[port.name] ?? null;
  const { state, tone: errTone, title } = portLook(port, { bond, watts, poe, errors, optic, vlanKind });
  const bg = selected ? 'var(--accent)' : state === 'up' ? 'var(--port-up-bg)' : state === 'down' ? 'var(--port-down-bg)' : 'var(--surface-3)';
  const border = bond && !selected ? bond.color : selected ? 'var(--accent)' : state === 'up' ? 'var(--port-up-border)' : state === 'down' ? 'var(--port-down-border)' : 'var(--line)';
  const textColor = selected ? '#ffffff' : state === 'up' ? 'var(--good)' : state === 'down' ? 'var(--bad)' : 'var(--ink-4)';
  const ledBg = selected ? '#ffffff' : state === 'up' ? 'var(--good)' : 'transparent';
  const portStyle = useThemeStore((s) => s.portStyle);
  // A bond's ports sit in a box shaded in the bond's color, so they read as one link.
  const bondShade = bond && !selected ? `color-mix(in srgb, ${bond.color} 18%, transparent)` : undefined;
  if (portStyle === 'ports') {
    // Drawn ports (#412): the jack or cage, with its label under it. Selection
    // tints the whole tile, so it stays distinct from "up", which is also the accent.
    const kind = glyphKind(port, wholeCage);
    return (
      <div
        onClick={onClick} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave} onDoubleClick={onDoubleClick}
        title={title}
        style={{
          minWidth: Math.round(GLYPH_WIDTH[kind] * GLYPH_SCALE) + 2, padding: '1px 1px 2px', borderRadius: 6, flexShrink: 0, cursor: 'pointer',
          display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
          background: selected ? 'color-mix(in srgb, var(--accent) 22%, transparent)' : bondShade,
          boxShadow: selected ? '0 0 0 1.5px var(--accent)' : bond ? `0 0 0 1.5px ${bond.color}` : undefined,
          opacity: hovered ? 0.8 : 1, transition: 'opacity 0.1s',
        }}
      >
        <PortGlyph kind={kind} state={state} tone={errTone} watts={watts} poe={poe} module={moduleFace(port, kind)} />
        <PortColorStrip port={port.name} link={port} width={Math.round(GLYPH_WIDTH[kind] * GLYPH_SCALE) - 8} />
        <span style={{
          fontFamily: 'Geist Mono, monospace', fontSize: 11, fontWeight: 600, lineHeight: 1,
          color: selected || state === 'up' ? 'var(--ink)' : 'var(--ink-4)',
        }}>{label ?? classifyPort(port).label}<PortKindLetter kind={vlanKind} style={{ marginLeft: 3 }} /></span>
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, flexShrink: 0 }}>
    <div
      onClick={onClick}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onDoubleClick={onDoubleClick}
      title={title}
      style={{
        width: 46, height: 46, borderRadius: 4, position: 'relative', flexShrink: 0,
        background: bg, border: errTone && !selected ? `2px solid ${errTone}` : `${bond && !selected ? 2 : 1}px solid ${border}`,
        boxShadow: bondShade ? `0 0 0 3px ${bondShade}` : undefined,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        cursor: 'pointer', color: textColor,
        fontFamily: 'Geist Mono, monospace', fontSize: 10, fontWeight: 600,
        opacity: hovered ? 0.8 : 1, transition: 'opacity 0.1s',
      }}
    >
      <div style={{
        position: 'absolute', top: 4, right: 4, width: 5, height: 5, borderRadius: 999,
        background: ledBg,
        boxShadow: state === 'up' && !selected ? '0 0 6px var(--accent)' : 'none',
      }} />
      {errTone && (
        <div aria-label="Port problem" style={{
          position: 'absolute', top: 2, left: 3, fontSize: 9, fontWeight: 800, lineHeight: 1,
          color: selected ? '#ffffff' : errTone,
        }}>!</div>
      )}
      <span>{label ?? classifyPort(port).label}</span>
      <PortKindLetter kind={vlanKind} style={{ position: 'absolute', bottom: 3, right: 4, fontSize: 9, color: selected ? '#ffffff' : undefined }} />
      {watts && watts > 0 ? (
        <span style={{
          position: 'absolute', bottom: 2, left: 0, right: 0, textAlign: 'center',
          fontSize: 7, fontWeight: 700, color: selected ? '#fff' : '#f59e0b',
          lineHeight: 1, letterSpacing: 0,
        }}>
          {watts.toFixed(0)}W
        </span>
      ) : null}
    </div>
    <PortColorStrip port={port.name} link={port} width={42} />
    </div>
  );
}


/**
 * Shown when configuring a bond's member port. RouterOS treats the bond as the
 * interface for everything above the link: it's the bridge port, it carries the
 * VLANs, and VLAN interfaces and addresses go on it. The member keeps only its
 * physical settings.
 */
function BondMemberNote({ port, bond, color, onOpenBond }: { port: string; bond: string; color: string; onOpenBond: () => void }) {
  return (
    <div className="flex items-start gap-2 p-3 rounded-lg" style={{ background: `color-mix(in srgb, ${color} 12%, transparent)`, border: `1px solid color-mix(in srgb, ${color} 45%, transparent)` }}>
      <Link2 className="w-4 h-4 flex-shrink-0 mt-0.5" style={{ color }} />
      <div className="text-sm text-gray-700 dark:text-slate-300 space-y-2">
        <p>
          <span className="font-mono">{port}</span> is a member of bond <span className="font-mono font-semibold">{bond}</span>.
          Its VLANs, bridge settings and addresses belong on the bond, not here. Only the link settings below apply to this port.
        </p>
        <button type="button" className="btn-secondary text-xs" onClick={onOpenBond}>Configure {bond}</button>
      </div>
    </div>
  );
}

/**
 * A bond's VLANs, in the bond dialogs. The bond is the bridge port, so this is
 * where its VLANs are set, never on the members. A new bond takes over its
 * members' bridge and VLANs; a bond in no bridge has none to set.
 */
function BondVlanSection({ bridge, form, setForm, vlans, creating = false }: {
  bridge: string | null;
  form: VlanRoleForm;
  setForm: (fn: (f: VlanRoleForm) => VlanRoleForm) => void;
  vlans: Vlan[];
  creating?: boolean;
}) {
  return (
    <div>
      <h4 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-2">
        VLAN Configuration
      </h4>
      {!bridge ? (
        <p className="text-sm text-gray-500 dark:text-slate-400">
          {creating
            ? "None of these ports is in a bridge, so the bond won't be either. To give it VLANs, select it after creating it and use Move to bridge."
            : "This bond isn't in a bridge, so it has no VLANs. Select it on the faceplate and use Move to bridge first."}
        </p>
      ) : (
        <>
          <p className="text-xs text-gray-400 dark:text-slate-500 mb-3">
            {creating
              ? <>The bond joins bridge <span className="font-mono">{bridge}</span> in its members&apos; place and takes over their VLANs. Leave it at No change to keep those.</>
              : <>On bridge <span className="font-mono">{bridge}</span>. VLANs are set here, on the bond, not on its member ports.</>}
          </p>
          <VlanRoleFields form={form} set={setForm} vlans={vlans} what="bond" />
        </>
      )}
    </div>
  );
}

/**
 * A VLAN ID: one the switch has, or any other typed in (#579). With MVRP a
 * VLAN only exists on a switch once some port uses it, so the list can't be
 * the only choice. A VLAN that isn't there yet is added to the bridge on save.
 */
function VlanIdPicker({ value, onChange, vlans, disabled, withDefault = false, label }: {
  value: number;
  onChange: (id: number) => void;
  vlans: Vlan[];
  disabled?: boolean;
  /** List 1 as "1 (default)" even when the switch has no row for it. */
  withDefault?: boolean;
  label: string;
}) {
  const known = vlans.filter((v) => !withDefault || v.vlan_id !== 1);
  const listed = (withDefault && value === 1) || known.some((v) => v.vlan_id === value);
  const [other, setOther] = useState(!listed);
  const bad = other && !(Number.isInteger(value) && value >= 1 && value <= 4094);
  return (
    <>
      <select
        className="input"
        aria-label={label}
        disabled={disabled}
        value={other ? 'other' : String(value)}
        onChange={(e) => {
          if (e.target.value === 'other') { setOther(true); return; }
          setOther(false);
          onChange(parseInt(e.target.value));
        }}
      >
        {withDefault && <option value="1">1 (default)</option>}
        {known.map((v) => (
          <option key={v.vlan_id} value={String(v.vlan_id)}>
            {v.vlan_id} — {v.name || `VLAN ${v.vlan_id}`}
          </option>
        ))}
        <option value="other">Other VLAN ID…</option>
      </select>
      {other && (
        <>
          <input
            className={clsx('input font-mono mt-2', bad && 'border-red-400')}
            type="number"
            min={1}
            max={4094}
            disabled={disabled}
            aria-label={`${label}, VLAN ID`}
            placeholder="1-4094"
            value={Number.isNaN(value) ? '' : value}
            onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
          />
          <p className={clsx('text-xs mt-1', bad ? 'text-red-600 dark:text-red-400' : 'text-gray-400')}>
            {bad
              ? 'Enter a VLAN ID from 1 to 4094.'
              : known.some((v) => v.vlan_id === value) || value === 1
                ? 'This VLAN is on the switch.'
                : 'Not on this switch yet: it is added to the bridge when saved.'}
          </p>
        </>
      )}
    </>
  );
}

/** A port change the switch puts back by itself at a set time (#580). */
function ChangeBackFields({ value, set, error }: {
  value: { on: boolean; at: string };
  set: (v: { on: boolean; at: string }) => void;
  error: string | null;
}) {
  return (
    <div className="mt-3 rounded-lg border border-gray-200 dark:border-slate-700 p-3">
      <label className="flex items-center gap-2 text-sm cursor-pointer">
        <input type="checkbox" className="w-3.5 h-3.5" checked={value.on} onChange={(e) => set({ ...value, on: e.target.checked })} />
        <CalendarClock className="w-4 h-4 text-gray-400" /> Change back at a set time
      </label>
      {value.on && (
        <div className="mt-2">
          <input
            type="datetime-local"
            className={clsx('input', error && 'border-red-400')}
            aria-label="Change back at"
            value={value.at}
            onChange={(e) => set({ ...value, at: e.target.value })}
          />
          <p className={clsx('text-xs mt-1', error ? 'text-red-600 dark:text-red-400' : 'text-gray-400')}>
            {error ?? 'The switch puts this port\'s VLAN settings back by itself at that time (your browser\'s time), from a one-time scheduler entry, so it happens even if this manager is down. See Timed Changes.'}
          </p>
        </div>
      )}
    </div>
  );
}

/** A bridge port's VLAN role: access, hybrid, trunk or left alone. Shared by ports and bonds. */
function VlanRoleFields({ form, set, vlans, what = 'port' }: {
  form: VlanRoleForm;
  set: (fn: (f: VlanRoleForm) => VlanRoleForm) => void;
  vlans: Vlan[];
  what?: 'port' | 'bond';
}) {
  return (
    <>
      <div className="space-y-3">
        <div>
          <label className="label">Mode</label>
          <select
            className="input"
            value={form.vlan_mode}
            onChange={(e) =>
              set((f) => ({
                ...f,
                vlan_mode: e.target.value as VlanRoleForm['vlan_mode'],
              }))
            }
          >
            <option value="none">— No change —</option>
            <option value="access">Access (single untagged VLAN)</option>
            <option value="hybrid">Hybrid (tagged VLANs, plus an untagged native VLAN)</option>
            <option value="trunk">Trunk (tagged VLANs only)</option>
          </select>
        </div>

        {form.vlan_mode === 'access' && (
          <div>
            <label className="label">Access VLAN (PVID)</label>
            <VlanIdPicker
              label="Access VLAN"
              value={form.pvid}
              vlans={vlans}
              onChange={(pvid) => set((f) => ({ ...f, pvid }))}
            />
            <p className="text-xs text-gray-400 mt-1">
              {what === 'bond' ? 'The bond' : 'The port'} will be an untagged member of this VLAN
            </p>
          </div>
        )}

        {form.vlan_mode === 'trunk' && (
          <p className="text-xs text-gray-400">
            {`Untagged devices on this ${what} are dropped. Choose Hybrid to put them in a native VLAN.`}
          </p>
        )}

        {(form.vlan_mode === 'hybrid' || form.vlan_mode === 'trunk') && (
          <>
            {form.vlan_mode === 'hybrid' && <div>
              <label className="label">Native VLAN (PVID — untagged)</label>
              <VlanIdPicker
                label="Native VLAN"
                withDefault
                value={form.pvid}
                vlans={vlans}
                onChange={(pvid) => set((f) => ({ ...f, pvid }))}
              />
              <p className="text-xs text-gray-400 mt-1">
                {`Untagged devices on this ${what} (anything that doesn't use VLANs) join this VLAN.`}
              </p>
            </div>}
            <div>
              <label className="label">Tagged VLANs</label>
              {/* Checkboxes for the VLANs this device knows (#165). The
                  native VLAN is greyed out: it is carried untagged, so
                  tagging it too would be a misconfiguration. */}
              <div className="flex flex-wrap gap-1.5 mb-2">
                {[...vlans].sort((a, b) => a.vlan_id - b.vlan_id).map((v) => {
                  // A trunk has no native VLAN, so any VLAN can be tagged.
                  const native = form.vlan_mode === 'hybrid' && v.vlan_id === form.pvid;
                  // RouterOS-generated names ("VLAN 100") only repeat the number.
                  const label = v.name && v.name.trim() !== `VLAN ${v.vlan_id}` ? v.name : '';
                  const on = !native && parseVlanList(form.tagged_vlans).includes(v.vlan_id);
                  return (
                    <label
                      key={v.vlan_id}
                      title={native ? 'Native VLAN (PVID), carried untagged' : v.name || `VLAN ${v.vlan_id}`}
                      className={clsx(
                        'flex items-center gap-1.5 px-2 py-1 rounded border text-xs select-none',
                        native ? 'opacity-40 cursor-not-allowed border-gray-200 dark:border-slate-700'
                          : on ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/30 cursor-pointer'
                          : 'border-gray-200 dark:border-slate-700 cursor-pointer'
                      )}
                    >
                      <input
                        type="checkbox"
                        className="w-3.5 h-3.5"
                        checked={on}
                        disabled={native}
                        onChange={() =>
                          set((f) => ({ ...f, tagged_vlans: toggleVlan(f.tagged_vlans, v.vlan_id) }))
                        }
                      />
                      <span className="mono">{v.vlan_id}</span>
                      {label && <span className="text-gray-500 dark:text-slate-400">{label}</span>}
                    </label>
                  );
                })}
              </div>
              <input
                className="input font-mono"
                value={form.tagged_vlans}
                onChange={(e) =>
                  set((f) => ({ ...f, tagged_vlans: e.target.value }))
                }
                placeholder="e.g. 10,20,100-110"
              />
              <div className="text-xs text-gray-400 mt-1">
                The same list as text, for copying between switches. Ranges like 100-110
                are accepted. VLANs not listed above are created on the bridge when saved.
              </div>
            </div>
          </>
        )}
      </div>
    </>
  );
}

interface QsfpCage {
  key: string;
  label: string;
  /** Actual breakout lane ports (empty for single-mode cages). */
  lanes: SwitchPort[];
  /** Set when the cage is a single non-broken-out QSFP port; renders as one box. */
  singlePort?: SwitchPort;
}

/** Group QSFP ports into cage objects.
 *  - Breakout (qsfp28-1-1..4): real lanes with individual statuses; a 40G/100G module
 *    using the whole cage draws as its one running lane (cageTiles).
 *  - Single mode (qsfp28-1): one cage holding the single real port.
 */
function groupQsfpCages(ports: SwitchPort[]): { cages: QsfpCage[]; individual: SwitchPort[] } {
  const lanesByKey = new Map<string, SwitchPort[]>();
  for (const port of ports) {
    // Keyed on the factory name, so a renamed lane stays in its cage (#146).
    const id = classifyPort(port);
    if (id.kind === 'qsfp-lane' && id.cageKey) {
      if (!lanesByKey.has(id.cageKey)) lanesByKey.set(id.cageKey, []);
      lanesByKey.get(id.cageKey)!.push(port);
    }
  }

  const cageKeys = new Set([...lanesByKey.keys()].filter(k => lanesByKey.get(k)!.length > 1));
  const laneNames = new Set<string>();
  const cages: QsfpCage[] = [];

  for (const key of cageKeys) {
    const lanes = lanesByKey.get(key)!.sort(
      (a, b) => (classifyPort(a).lane ?? 0) - (classifyPort(b).lane ?? 0)
    );
    lanes.forEach(p => laneNames.add(p.name));
    // qsfp28-1 or, for QSFP+ on a CRS3xx, qsfpplus1.
    const cageNum = key.match(/(\d+)$/)?.[1] ?? '?';
    cages.push({ key, label: `Q${cageNum}`, lanes });
  }

  const remaining = ports.filter(p => !laneNames.has(p.name));

  // Single-mode QSFP ports (no lane suffix) → synthetic cage
  for (const port of remaining.filter(p => classifyPort(p).kind === 'qsfp')) {
    const basis = portBasis(port);
    const cageNum = basis.match(/-(\d+)$/)?.[1] ?? '?';
    cages.push({ key: basis, label: `Q${cageNum}`, lanes: [], singlePort: port });
  }

  cages.sort((a, b) =>
    parseInt(a.key.match(/-(\d+)$/)?.[1] ?? '0') - parseInt(b.key.match(/-(\d+)$/)?.[1] ?? '0')
  );

  return { cages, individual: remaining.filter(p => classifyPort(p).kind !== 'qsfp') };
}

const TRAFFIC_RANGES = ['1h', '3h', '6h', '12h', '24h'] as const;

function formatBps(val: number): string {
  if (val >= 1e9) return `${(val / 1e9).toFixed(2)} GB/s`;
  if (val >= 1e6) return `${(val / 1e6).toFixed(2)} MB/s`;
  if (val >= 1e3) return `${(val / 1e3).toFixed(1)} KB/s`;
  return `${Math.round(val)} B/s`;
}

/**
 * Bytes or bits per second on the port chart (#488). The data is bytes per
 * second either way; bits match WinBox and link speeds. The choice is
 * remembered in this browser. Until one is made, it follows Settings →
 * Appearance → Traffic graphs: bits with Rate, bytes with Volume (D546).
 */
type RateUnit = 'bytes' | 'bits';
const RATE_UNIT_KEY = 'port-traffic:unit';
function useRateUnit(): [RateUnit, (u: RateUnit) => void] {
  const trafficUnits = useThemeStore((s) => s.trafficUnits);
  const [chosen, setChosen] = useState<RateUnit | null>(() => {
    try {
      const v = localStorage.getItem(RATE_UNIT_KEY);
      return v === 'bits' || v === 'bytes' ? v : null;
    } catch { return null; }
  });
  const set = (u: RateUnit) => {
    setChosen(u);
    try { localStorage.setItem(RATE_UNIT_KEY, u); } catch { /* private mode */ }
  };
  return [chosen ?? (trafficUnits === 'rate' ? 'bits' : 'bytes'), set];
}
const formatRate = (bytesPerSecond: number, unit: RateUnit) =>
  unit === 'bits' ? formatBitRate(bytesPerSecond * 8) : formatBps(bytesPerSecond);

/** Number and unit on one line: recharts 3 sometimes wraps an axis label at its space. */
const noWrap = (label: string) => label.replace(/ /g, '\u00a0');

function PortTrafficGraph({
  deviceId, portName, range, onRangeChange,
}: {
  deviceId: number;
  portName: string;
  range: string;
  onRangeChange: (r: string) => void;
}) {
  const { formatTime } = useDateTimeFormat();
  const [unit, setUnit] = useRateUnit();
  const { data: rawTraffic = [], isLoading } = useQuery({
    queryKey: ['traffic', deviceId, portName, range],
    queryFn: () => metricsApi.interfaceTraffic(deviceId, portName, range).then((r) => r.data),
    refetchInterval: 60_000,
  });

  const compact = range === '1h' || range === '3h';
  const trafficData = (rawTraffic as TrafficPoint[]).map((p) => ({
    time: formatTime(new Date(p.time), {
      hour: '2-digit', minute: '2-digit',
      ...(compact ? {} : { month: 'short', day: 'numeric' }),
    }),
    rx: Math.round(p.rx),
    tx: Math.round(p.tx),
  }));

  // Errors and drops on their own scale (#402), so a few aren't flattened by the traffic.
  const { data: rawDrops = [] } = useQuery({
    queryKey: ['traffic-drops', deviceId, portName, range],
    queryFn: () => metricsApi.interfaceDrops(deviceId, portName, range).then((r) => r.data),
    refetchInterval: 60_000,
  });
  const dropData = rawDrops.map((p) => ({
    time: formatTime(new Date(p.time), { hour: '2-digit', minute: '2-digit', ...(compact ? {} : { month: 'short', day: 'numeric' }) }),
    errors: p.errors, drops: p.drops, queue: p.queue_drops,
  }));
  // Each point is a per-second rate over about a minute.
  const total = (k: 'errors' | 'drops' | 'queue') => Math.round(dropData.reduce((n, p) => n + p[k] * 60, 0));
  const totals = { errors: total('errors'), drops: total('drops'), queue: total('queue') };
  const anyDrops = totals.errors + totals.drops + totals.queue > 0;
  const perSec = (v: number) => (v >= 100 ? `${Math.round(v)}/s` : v >= 1 ? `${v.toFixed(1)}/s` : `${v.toFixed(2)}/s`);

  const rxPeak = trafficData.length > 0 ? Math.max(...trafficData.map(d => d.rx)) : 0;
  const txPeak = trafficData.length > 0 ? Math.max(...trafficData.map(d => d.tx)) : 0;

  return (
    <div className="card p-5 flex flex-col h-full">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3 shrink-0">
        <div>
          <div className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>
            {portName} · throughput
          </div>
          <div className="mono text-[11px] mt-[2px]" style={{ color: 'var(--ink-3)' }}>
            {range} · 30s buckets
          </div>
        </div>
        <div className="flex flex-wrap gap-[4px]">
          {/* Bytes or bits (#488): WinBox and link speeds use bits. */}
          {([['bytes', 'B/s', 'Bytes per second'], ['bits', 'bps', 'Bits per second, as WinBox and link speeds show']] as const).map(([u, label, title]) => (
            <button
              key={u}
              onClick={() => setUnit(u)}
              title={title}
              aria-pressed={unit === u}
              className="mono text-[11px] px-[8px] py-[4px] rounded-[5px] transition-colors"
              style={{
                background: unit === u ? 'var(--surface-3)' : 'transparent',
                color: unit === u ? 'var(--ink)' : 'var(--ink-3)',
                border: '1px solid var(--line)',
              }}
            >
              {label}
            </button>
          ))}
          <span className="w-[6px]" aria-hidden />
          {TRAFFIC_RANGES.map((r) => (
            <button
              key={r}
              onClick={() => onRangeChange(r)}
              className="mono text-[11px] px-[8px] py-[4px] rounded-[5px] transition-colors"
              style={{
                background: range === r ? 'var(--surface-3)' : 'transparent',
                color: range === r ? 'var(--ink)' : 'var(--ink-3)',
                border: '1px solid var(--line)',
              }}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      <div className="flex gap-6 mb-3 shrink-0">
        <div>
          <div className="mono text-[10px] uppercase tracking-widest" style={{ color: 'var(--ink-4)' }}>RX peak</div>
          <div className="mono num-tab text-[18px] font-semibold" style={{ color: 'var(--accent)' }}>{formatRate(rxPeak, unit)}</div>
        </div>
        <div>
          <div className="mono text-[10px] uppercase tracking-widest" style={{ color: 'var(--ink-4)' }}>TX peak</div>
          <div className="mono num-tab text-[18px] font-semibold" style={{ color: 'var(--violet)' }}>{formatRate(txPeak, unit)}</div>
        </div>
      </div>

      {isLoading ? (
        <div className="flex-1 min-h-[160px] flex items-center justify-center mono text-[12px]" style={{ color: 'var(--ink-4)' }}>
          Loading traffic data…
        </div>
      ) : trafficData.length === 0 ? (
        <div className="flex-1 min-h-[160px] flex items-center justify-center mono text-[12px]" style={{ color: 'var(--ink-4)' }}>
          No traffic data for {portName} in this range
        </div>
      ) : (
        // Positioned absolutely so the chart fills the card without its own
        // size feeding back into the row height: otherwise a taller neighbour
        // stretched it, and it never shrank back.
        <div className="flex-1 min-h-[160px] relative">
          <div className="absolute inset-0">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={trafficData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" opacity={0.5} />
              <XAxis dataKey="time" tick={{ fontSize: 10 }} interval="preserveStartEnd" />
              <YAxis tickFormatter={(v: number) => noWrap(formatRate(v, unit))} tick={{ fontSize: 10 }} width={72} />
              <Tooltip
                {...chartTooltip}
                formatter={(v) => formatRate(v as number, unit)}
              />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Line type="monotone" dataKey="rx" stroke="var(--accent)" name="RX" dot={false} strokeWidth={1.6} />
              <Line type="monotone" dataKey="tx" stroke="var(--violet)" name="TX" dot={false} strokeWidth={1.6} />
            </LineChart>
          </ResponsiveContainer>
          </div>
        </div>
      )}

      {trafficData.length > 0 && (
        <div className="mt-3 shrink-0">
          <div className="flex flex-wrap items-center gap-x-4 mono text-[12px]" style={{ color: 'var(--ink-2)' }}>
            <span className="uppercase tracking-widest text-[10px]" style={{ color: 'var(--ink-4)' }}>Errors &amp; drops · {range}</span>
            {/* Checked and clean says so, rather than leaving an empty space (#402). */}
            {!anyDrops ? (
              <span style={{ color: 'var(--good, #15803d)' }}>✓ 0 errors · 0 drops in this range</span>
            ) : (
              <>
                <span style={{ color: totals.errors ? 'var(--bad)' : undefined }}>{totals.errors.toLocaleString()} errors</span>
                <span style={{ color: totals.drops ? 'var(--warn)' : undefined }}>{totals.drops.toLocaleString()} drops</span>
                <span style={{ color: totals.queue ? 'var(--warn)' : undefined }}>{totals.queue.toLocaleString()} tx queue drops</span>
              </>
            )}
          </div>
          {anyDrops && (
            <div className="h-[90px] mt-1">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={dropData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" opacity={0.5} />
                  <XAxis dataKey="time" tick={{ fontSize: 10 }} interval="preserveStartEnd" />
                  <YAxis tickFormatter={(v: number) => perSec(v)} tick={{ fontSize: 10 }} width={72} />
                  <Tooltip {...chartTooltip} formatter={(v) => perSec(v as number)} />
                  <Line type="monotone" dataKey="errors" stroke="var(--bad)" name="Errors" dot={false} strokeWidth={1.4} />
                  <Line type="monotone" dataKey="drops" stroke="var(--warn)" name="Drops" dot={false} strokeWidth={1.4} />
                  <Line type="monotone" dataKey="queue" stroke="var(--violet)" name="TX queue drops" dot={false} strokeWidth={1.4} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function formatPps(val: number): string {
  if (val >= 1e6) return `${(val / 1e6).toFixed(2)} Mpps`;
  if (val >= 1e3) return `${(val / 1e3).toFixed(1)} Kpps`;
  return `${Math.round(val)} pps`;
}

function PortPacketGraph({
  deviceId, portName, range,
}: {
  deviceId: number;
  portName: string;
  range: string;
}) {
  const { formatTime } = useDateTimeFormat();
  const { data: rawPackets = [], isLoading } = useQuery({
    queryKey: ['packets', deviceId, portName, range],
    queryFn: () => metricsApi.interfacePackets(deviceId, portName, range).then((r) => r.data),
    refetchInterval: 60_000,
  });

  const compact = range === '1h' || range === '3h';
  const packetData = (rawPackets as TrafficPoint[]).map((p) => ({
    time: formatTime(new Date(p.time), {
      hour: '2-digit', minute: '2-digit',
      ...(compact ? {} : { month: 'short', day: 'numeric' }),
    }),
    rx: Math.round(p.rx),
    tx: Math.round(p.tx),
  }));

  return (
    <div className="card p-5 flex flex-col h-full">
      <div className="flex items-center gap-2 mb-4 shrink-0">
        <Activity className="w-4 h-4 text-purple-500" />
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
          {portName} — Packets/s
        </h3>
      </div>

      {isLoading ? (
        <div className="flex-1 min-h-[200px] flex items-center justify-center text-gray-400 dark:text-slate-500 text-sm">
          Loading packet data…
        </div>
      ) : packetData.length === 0 ? (
        <div className="flex-1 min-h-[200px] flex items-center justify-center text-gray-400 dark:text-slate-500 text-sm">
          No packet data yet for {portName} in the selected range
        </div>
      ) : (
        // Positioned absolutely so the chart fills the card without its own
        // size feeding back into the row height: otherwise a taller neighbour
        // stretched it, and it never shrank back.
        <div className="flex-1 min-h-[200px] relative">
          <div className="absolute inset-0">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={packetData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
              <XAxis dataKey="time" tick={{ fontSize: 10 }} interval="preserveStartEnd" />
              <YAxis tickFormatter={(v: number) => noWrap(formatPps(v))} tick={{ fontSize: 10 }} width={72} />
              <Tooltip
                {...chartTooltip}
                formatter={(v) => formatPps(v as number)}
              />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Line type="monotone" dataKey="rx" stroke="#8b5cf6" name="RX packets" dot={false} strokeWidth={2} />
              <Line type="monotone" dataKey="tx" stroke="#f59e0b" name="TX packets" dot={false} strokeWidth={2} />
            </LineChart>
          </ResponsiveContainer>
          </div>
        </div>
      )}
    </div>
  );
}


/** Light levels now against the port's usual level, and the past week (optics only). */
function OpticSection({ deviceId, portName, optic, dropDb, chartHeight = 110 }: {
  deviceId: number; portName: string; optic: OpticStatus; dropDb: number; chartHeight?: number;
}) {
  const { formatDateTime } = useDateTimeFormat();
  const { data: history = [] } = useQuery({
    queryKey: ['optic-history', deviceId, portName],
    queryFn: () => devicesApi.getOpticHistory(deviceId, portName, 7).then((r) => r.data),
    refetchInterval: 300_000,
  });
  const tone = optic.state === 'alert' ? 'var(--bad)' : optic.state === 'watch' ? 'var(--warn)' : 'var(--accent)';
  const dbm = (v: number | null) => (v === null ? '—' : `${v.toFixed(2)} dBm`);
  const row = (label: string, value: string, color?: string) => (
    <div key={label} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--line-soft)' }}>
      <span style={{ color: 'var(--ink-3)', fontSize: 12 }}>{label}</span>
      <span className="mono" style={{ color: color ?? 'var(--ink-2)', fontSize: 12, textAlign: 'right' }}>{value}</span>
    </div>
  );
  // Either direction counts (#249): weaker or stronger than usual.
  const dropColor = (d: number | null) => (d === null ? undefined : Math.abs(d) >= dropDb ? 'var(--bad)' : Math.abs(d) >= dropDb / 2 ? 'var(--warn)' : undefined);
  const vsUsual = (d: number) => (d === 0 ? 'same' : `${Math.abs(d).toFixed(1)} dB ${d > 0 ? 'below' : 'above'}`);
  const data = history.map((h) => ({
    time: formatDateTime(new Date(h.at), { year: undefined, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
    rx: h.rx_dbm, tx: h.tx_dbm,
  }));
  return (
    <>
      <div style={{ marginBottom: 8 }}>
        <span className="mono text-[10px] uppercase tracking-widest" style={{ color: tone }}>Light level</span>
      </div>
      {row('RX now', optic.rx_lanes.length > 1 ? `${dbm(optic.rx_dbm)} (weakest of ${optic.rx_lanes.length})` : dbm(optic.rx_dbm))}
      {row('RX usually', optic.usual_rx_dbm === null ? 'learning (first 3 h)' : dbm(optic.usual_rx_dbm))}
      {optic.rx_drop_db !== null && row('RX vs usual', vsUsual(optic.rx_drop_db), dropColor(optic.rx_drop_db))}
      {row('TX now', dbm(optic.tx_dbm))}
      {optic.tx_drop_db !== null && row('TX vs usual', vsUsual(optic.tx_drop_db), dropColor(optic.tx_drop_db))}
      {optic.rx_lanes.length > 1 && row('RX lanes', optic.rx_lanes.map((l) => l.toFixed(1)).join(' / '))}
      {optic.reason && (
        <p className="text-[11px] mt-2" style={{ color: tone }}>{optic.reason[0].toUpperCase() + optic.reason.slice(1)}.</p>
      )}
      {data.length > 1 && (
        <div style={{ height: chartHeight, marginTop: 8 }}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--line-soft)" />
              <XAxis dataKey="time" hide />
              <YAxis tick={{ fontSize: 10 }} domain={['auto', 'auto']} width={36}
                tickFormatter={(v: number) => v.toFixed(1)} />
              <Tooltip {...chartTooltip} formatter={(v) => (typeof v === 'number' ? `${v.toFixed(2)} dBm` : String(v))} />
              <Line type="monotone" dataKey="rx" name="RX" stroke="var(--accent)" dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line type="monotone" dataKey="tx" name="TX" stroke="var(--ink-3)" dot={false} strokeWidth={1} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
          <div className="mono text-[10px] text-center" style={{ color: 'var(--ink-4)' }}>past 7 days · RX (blue), TX (grey)</div>
        </div>
      )}
    </>
  );
}

function PortInfoCard({ deviceId, portName, port, errors, errorsPerMin = 10, flapsPerHour = 3, optic, dropDb = 3, vlan }: {
  deviceId: number; portName: string; port?: SwitchPort; errors?: PortErrorSummary; errorsPerMin?: number; flapsPerHour?: number;
  optic?: OpticStatus; dropDb?: number; vlan?: ReturnType<typeof portVlanSummary>;
}) {
  // The module's details and light levels open in a window of their own, so
  // this card stays the height of the graphs beside it.
  const [moduleWindow, setModuleWindow] = useState(false);
  const { data: monitor, isLoading } = useQuery({
    queryKey: ['port-monitor', deviceId, portName],
    queryFn: () => devicesApi.getPortMonitor(deviceId, portName).then((r) => r.data),
    refetchInterval: 15_000,
  });

  if (isLoading) {
    return (
      <div className="card p-5 flex items-center justify-center h-full min-h-[200px]">
        <RefreshCw className="w-4 h-4 animate-spin text-gray-400" />
      </div>
    );
  }

  // A bond or a port without monitor data still shows its name and VLANs.
  const d = (monitor as PortMonitorData | undefined) ?? ({} as PortMonitorData);
  const noPhysical = Object.keys(d).length === 0;

  // The port's own comment, or else the bridge port's, as in the port table.
  const bridgeComment = port?.bridgeInfo?.config_json?.comment;
  const identity = [
    { label: 'Name', value: portName },
    ...(port?.default_name && port.default_name !== portName ? [{ label: 'Default name', value: port.default_name, title: 'Factory name' }] : []),
    ...(port?.comment
      ? [{ label: 'Comment', value: port.comment }]
      : bridgeComment ? [{ label: 'Comment', value: bridgeComment, title: 'Comment on the bridge port (Bridge → Ports)' }] : []),
  ];

  // Diagnostics under either name: `sfp-rx-power` (MikroTik's manual) or plain
  // `rx-power` (a CRS520's QSFP28 optic on 7.24.5, #249).
  const ddm = (field: string): string | undefined => d[`sfp-${field}`] ?? d[field];
  const isSfp = d['sfp-module-present'] === 'true' || ddm('rx-power') !== undefined;

  const infoRow = (label: string, value: string | undefined, valueColor?: string) => {
    if (!value || value === '' || value === 'none' || value === '0') return null;
    const isStatus = label === 'Status';
    const statusColor = isStatus ? (value.includes('ok') || value === 'true' ? 'var(--good)' : value.includes('err') ? 'var(--bad)' : 'var(--ink-2)') : undefined;
    return (
      <div key={label} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--line-soft)' }}>
        <span style={{ color: 'var(--ink-3)', fontSize: 12 }}>{label}</span>
        <span className="mono" style={{ color: valueColor ?? statusColor ?? 'var(--ink-2)', fontSize: 12, textAlign: 'right' }}>{value}</span>
      </div>
    );
  };

  return (
    <div className="card p-4 overflow-y-auto">
      <div className="text-[13px] font-semibold mb-3" style={{ color: 'var(--ink)' }}>Port Info</div>

      <div>
        {identity.map((r) => (
          <div key={r.label} title={r.title} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '6px 0', borderBottom: '1px solid var(--line-soft)' }}>
            <span style={{ color: 'var(--ink-3)', fontSize: 12, flexShrink: 0 }}>{r.label}</span>
            <span className={r.label === 'Comment' ? undefined : 'mono'} style={{ color: 'var(--ink-2)', fontSize: 12, textAlign: 'right', overflowWrap: 'anywhere' }}>{r.value}</span>
          </div>
        ))}
        {infoRow('Status', d['status'])}
        {infoRow('Rate', d['rate'])}
        {infoRow('Full Duplex', d['full-duplex'])}
        {infoRow('Auto-Neg.', d['auto-negotiation'])}
        {infoRow('TX Flow Ctrl', d['tx-flow-control'])}
        {infoRow('RX Flow Ctrl', d['rx-flow-control'])}
        {infoRow('FEC Mode', d['fec-mode'])}
      </div>
      {noPhysical && !vlan && <p className="text-[11px] mt-2" style={{ color: 'var(--ink-3)' }}>No physical info available</p>}

      {vlan && (
        <>
          <div style={{ marginTop: 12, marginBottom: 8, paddingTop: 8, borderTop: '1px solid var(--line)' }}>
            <span className="mono text-[10px] uppercase tracking-widest" style={{ color: 'var(--accent)' }}>VLANs</span>
          </div>
          <div>
            {vlan.rows.map((r) => (
              <div key={r.label} title={r.title} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '6px 0', borderBottom: '1px solid var(--line-soft)' }}>
                <span style={{ color: 'var(--ink-3)', fontSize: 12, flexShrink: 0 }}>{r.label}</span>
                <span className="mono" style={{ color: 'var(--ink-2)', fontSize: 12, textAlign: 'right', overflowWrap: 'anywhere' }}>{r.value}</span>
              </div>
            ))}
          </div>
          {vlan.note && <p className="text-[11px] mt-2" style={{ color: 'var(--ink-3)' }}>{vlan.note}</p>}
        </>
      )}

      {errors && (errors.state || errors.hour.link_downs > 0) && (
        <>
          <div style={{ marginTop: 12, marginBottom: 8, paddingTop: 8, borderTop: '1px solid var(--line)' }}>
            <span className="mono text-[10px] uppercase tracking-widest"
              style={{ color: errors.state === 'alert' ? 'var(--bad)' : 'var(--warn)' }}>Errors, last hour</span>
          </div>
          <div>
            {infoRow('FCS', errors.hour.fcs ? String(errors.hour.fcs) : undefined)}
            {infoRow('Alignment', errors.hour.align ? String(errors.hour.align) : undefined)}
            {infoRow('Overflow', errors.hour.overflow ? String(errors.hour.overflow) : undefined)}
            {infoRow('Other', errors.hour.other ? String(errors.hour.other) : undefined)}
            {infoRow('Rate now', `${errors.rate_per_min}/min`, errors.rate_per_min >= errorsPerMin ? 'var(--bad)' : undefined)}
            {errors.overflow_per_min ? infoRow('Overflow now', `${errors.overflow_per_min}/min`, errors.congested ? 'var(--warn)' : undefined) : null}
            {infoRow('Link drops', errors.hour.link_downs ? String(errors.hour.link_downs) : undefined, errors.flapping ? 'var(--bad)' : undefined)}
          </div>
          <p className="text-[11px] mt-2" style={{ color: 'var(--ink-3)' }}>
            Bad frames on a link that stays up usually mean a failing optic, a dirty or damaged
            cable, or a problem at the far end. Red above {errorsPerMin}/min or {flapsPerHour} link drops an hour.
            Overflow is different: frames dropped because the port&apos;s receive buffer was full, which is
            congestion, not a bad link, and doesn&apos;t count towards the rate.
          </p>
        </>
      )}

      {(optic || isSfp) && (
        <div className="flex items-center justify-between gap-2"
          style={{ marginTop: 12, paddingTop: 8, borderTop: '1px solid var(--line)' }}>
          <span className="mono text-[10px] uppercase tracking-widest flex-shrink-0"
            style={{ color: optic?.state === 'alert' ? 'var(--bad)' : optic?.state === 'watch' ? 'var(--warn)' : 'var(--accent)' }}>
            SFP module
          </span>
          <span className="flex items-center gap-2 min-w-0 text-[11px]" style={{ color: 'var(--ink-3)' }}>
            <span className="mono truncate">
              {[d['sfp-vendor-part-number'],
                (optic?.rx_dbm ?? (ddm('rx-power') ? parseFloat(ddm('rx-power')!) : null)) != null
                  ? `RX ${(optic?.rx_dbm ?? parseFloat(ddm('rx-power')!)).toFixed(1)} dBm` : null,
              ].filter(Boolean).join(' · ')}
            </span>
            {optic?.state && (
              <span title={optic.reason ?? undefined} className="w-2 h-2 rounded-full flex-shrink-0"
                style={{ background: optic.state === 'alert' ? 'var(--bad)' : 'var(--warn)' }} />
            )}
            <button type="button" onClick={() => setModuleWindow(true)}
              className="inline-flex items-center gap-1 flex-shrink-0 hover:underline" style={{ color: 'var(--accent)' }}>
              Details <ExternalLink className="w-3 h-3" />
            </button>
          </span>
        </div>
      )}

      {moduleWindow && (
        <FloatingWindow
          title={`${portName} · SFP module${d['sfp-vendor-part-number'] ? ` · ${d['sfp-vendor-part-number']}` : ''}`}
          icon={<Activity className="w-4 h-4 flex-shrink-0" style={{ color: 'var(--accent)' }} />}
          onClose={() => setModuleWindow(false)}
          height={optic ? 680 : 520}
        >
      {optic && <OpticSection deviceId={deviceId} portName={portName} optic={optic} dropDb={dropDb} chartHeight={220} />}

      {isSfp && (
        <>
          <div style={{ marginTop: optic ? 16 : 0, marginBottom: 8 }}>
            <span className="mono text-[10px] uppercase tracking-widest" style={{ color: 'var(--accent)' }}>Module details</span>
          </div>
          <div className="space-y-0">
            {infoRow('Type', d['sfp-type'])}
            {infoRow('Connector', d['sfp-connector-type'])}
            {infoRow('Wavelength', d['sfp-wavelength'] ? `${d['sfp-wavelength']} nm` : undefined)}
            {infoRow('Vendor', d['sfp-vendor-name'])}
            {infoRow('Part #', d['sfp-vendor-part-number'])}
            {infoRow('Serial #', d['sfp-vendor-serial'])}
            {infoRow('Rev.', d['sfp-vendor-revision'])}
            {infoRow('Mfg. Date', d['sfp-manufacturing-date'])}
            {infoRow('Temperature', ddm('temperature') ? `${parseFloat(ddm('temperature')!)} °C` : undefined)}
            {infoRow('Supply Volt.', ddm('supply-voltage') ? `${parseFloat(ddm('supply-voltage')!)} V` : undefined)}
            {infoRow('TX Bias', ddm('tx-bias-current') ? `${parseFloat(ddm('tx-bias-current')!)} mA` : undefined)}
            {infoRow('TX Power', ddm('tx-power') ? `${ddm('tx-power')!.replace(/dBm/g, '')} dBm` : undefined)}
            {infoRow('RX Power', ddm('rx-power') ? `${ddm('rx-power')!.replace(/dBm/g, '')} dBm` : undefined)}
            {infoRow('Cable (Cu)', d['sfp-link-length-copper'] ? `${d['sfp-link-length-copper']} m` : undefined)}
            {infoRow('Cable (MM)', d['sfp-link-length-multimode'] ? `${d['sfp-link-length-multimode']} m` : undefined)}
            {infoRow('Cable (SM)', d['sfp-link-length-singlemode'] ? `${d['sfp-link-length-singlemode']} km` : undefined)}
          </div>
        </>
      )}
        </FloatingWindow>
      )}
    </div>
  );
}

// Table of client rows, reused for the connected list and the "view MAC table" disclosure.
function PortClientRows({ clients }: { clients: PortClient[] }) {
  const { formatDateTime } = useDateTimeFormat();
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800/40">
            <th className="px-4 py-2.5 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">Host / Vendor</th>
            <th className="px-4 py-2.5 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">MAC</th>
            <th className="px-4 py-2.5 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">IP</th>
            <th className="px-4 py-2.5 text-left text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">VLAN</th>
            <th className="px-4 py-2.5 text-right text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">Connected</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 dark:divide-slate-700/50">
          {clients.map((c, i) => {
            const name = c.custom_name || c.hostname;
            return (
              <tr key={c.mac_address}
                className={clsx('transition-colors hover:bg-blue-50/40 dark:hover:bg-slate-700/30',
                  i % 2 === 0 ? 'bg-white dark:bg-slate-900/20' : 'bg-gray-50 dark:bg-slate-800/40')}>
                <td className="px-4 py-2.5">
                  <Link to={`/clients/${encodeURIComponent(c.mac_address)}`}
                    className="font-medium text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1.5">
                    {c.client_type === 'wireless' && <Wifi className="w-3 h-3 flex-shrink-0" />}
                    {name || <span className="text-gray-400 dark:text-slate-500 italic">No hostname</span>}
                  </Link>
                  {c.vendor && <div className="text-xs text-gray-400 dark:text-slate-500 truncate">{c.vendor}</div>}
                </td>
                <td className="px-4 py-2.5 font-mono text-xs text-gray-600 dark:text-slate-400">{c.mac_address}</td>
                <td className="px-4 py-2.5 font-mono text-xs text-gray-600 dark:text-slate-400">{c.ip_address || '—'}</td>
                <td className="px-4 py-2.5 text-xs text-gray-500 dark:text-slate-400">
                  {c.vlan_id != null
                    ? <span className="px-1.5 py-0.5 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 rounded font-mono">{c.vlan_id}</span>
                    : '—'}
                </td>
                <td className="px-4 py-2.5 text-right text-xs text-gray-500 dark:text-slate-400"
                  title={c.first_seen ? formatDateTime(new Date(c.first_seen), { month: 'numeric', second: '2-digit' }) : undefined}>
                  {c.first_seen ? formatDistanceToNow(new Date(c.first_seen), { addSuffix: false }) : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// Clients on a single port. The bridge FDB lists every MAC reachable *through*
// a port, so on an uplink/trunk that's the whole network — not what's physically
// plugged in. We classify the port and only show genuinely-connected clients by
// default, with a disclosure to view the full MAC table.
function PortClientsCard({ deviceId, portName }: { deviceId: number; portName: string }) {
  const [showMacTable, setShowMacTable] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ['port-clients', deviceId, portName],
    queryFn: () => devicesApi.getPortClients(deviceId, portName).then((r) => r.data),
    refetchInterval: 30_000,
  });

  const { data: macTable } = useQuery({
    queryKey: ['port-clients-all', deviceId, portName],
    queryFn: () => devicesApi.getPortClients(deviceId, portName, true).then((r) => r.data),
    enabled: showMacTable,
  });

  const isUplink = data?.classification === 'uplink';
  const connected = data?.clients ?? [];

  return (
    <div className="card overflow-hidden">
      <div className="px-5 py-3 border-b border-gray-200 dark:border-slate-700 flex items-center gap-2">
        <Users className="w-4 h-4 text-blue-500" />
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
          Connected Clients
          <span className="ml-2 text-xs font-normal text-gray-400 dark:text-slate-500 font-mono">{portName}</span>
        </h3>
        {!isLoading && !isUplink && (
          <span className="ml-auto text-xs text-gray-400 dark:text-slate-500">
            {connected.length} device{connected.length !== 1 ? 's' : ''}
          </span>
        )}
      </div>

      {isLoading ? (
        <div className="p-6 text-center text-sm text-gray-400 dark:text-slate-500">
          <RefreshCw className="w-4 h-4 animate-spin inline mr-1" />Loading…
        </div>
      ) : isUplink ? (
        <div className="p-5 space-y-3">
          <div className="flex items-start gap-2.5">
            <Link2 className="w-4 h-4 text-amber-500 mt-0.5 flex-shrink-0" />
            <div className="text-sm">
              <div className="font-medium text-gray-800 dark:text-slate-200">This looks like an uplink / trunk port</div>
              <p className="text-gray-500 dark:text-slate-400 mt-0.5">
                {data?.reason}. The {data?.mac_count} MAC address{data?.mac_count !== 1 ? 'es' : ''} learned here are
                reachable <em>through</em> this port, not physically connected to it.
              </p>
            </div>
          </div>
          <button
            onClick={() => setShowMacTable(v => !v)}
            className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
          >
            {showMacTable ? 'Hide' : 'View'} MAC table ({data?.mac_count})
          </button>
          {showMacTable && (
            macTable
              ? <div className="-mx-5 -mb-5 border-t border-gray-100 dark:border-slate-700/60">
                  <div className="px-5 py-2 text-xs text-gray-400 dark:text-slate-500 bg-gray-50 dark:bg-slate-800/40">
                    Reachable via this port — not necessarily physically connected.
                  </div>
                  <PortClientRows clients={macTable.clients} />
                </div>
              : <div className="text-xs text-gray-400"><RefreshCw className="w-3 h-3 animate-spin inline mr-1" />Loading…</div>
          )}
        </div>
      ) : connected.length === 0 ? (
        <div className="p-6 text-center text-sm text-gray-400 dark:text-slate-500">
          No clients currently connected to this port.
        </div>
      ) : (
        <PortClientRows clients={connected} />
      )}
    </div>
  );
}

/** The faceplate card's side padding (26px each side) and the borders; the rack unit's own padding comes off separately. */
const FACEPLATE_CHROME_PX = 2 * 26 + 4;
export default function SwitchPortDiagram({ deviceId, deviceName, deviceModel, autoOpenBridge, onBridgeOpened, stacked = false, colorOverride }: Props) {
  const portStyle = useThemeStore((s) => s.portStyle);
  const { formatTime } = useDateTimeFormat();
  const queryClient = useQueryClient();
  const canWrite = useCanWrite();
  // PoE power-cycle (#291): which port is cycling, and how it went.
  const [poeBusy, setPoeBusy] = useState<string | null>(null);
  const [poeNote, setPoeNote] = useState<{ ok: boolean; text: string } | null>(null);
  const powerCycle = async (name: string) => {
    if (!confirm(`Power-cycle PoE on ${name}? The device it powers loses power for 5 seconds and restarts.`)) return;
    setPoeBusy(name); setPoeNote(null);
    const run = async (confirmManagement: boolean): Promise<void> => {
      try {
        const r = await devicesApi.poePowerCycle(deviceId, name, 5, confirmManagement);
        setPoeNote({ ok: true, text: r.data.message });
      } catch (e) {
        const d = (e as { response?: { status?: number; data?: { error?: string; needs_confirmation?: boolean } } }).response;
        if (d?.status === 409 && d.data?.needs_confirmation && confirm(`${d.data.error}\n\nPower-cycle it anyway?`)) return run(true);
        setPoeNote({ ok: false, text: d?.data?.error || 'Power-cycle failed' });
      }
    };
    await run(false);
    setPoeBusy(null);
  };
  const [selectedPorts, setSelectedPorts] = useState<Set<string>>(new Set());
  const [hoveredPort, setHoveredPort] = useState<string | null>(null);
  const [editingPort, setEditingPort] = useState<SwitchPort | null>(null);
  const [editingBridge, setEditingBridge] = useState<SwitchPort | null>(null);
  const [bridgeError, setBridgeError] = useState('');
  const [trafficRange, setTrafficRange] = useRememberedRange<string>('port-traffic', '1h');
  const [showCreateTrunkModal, setShowCreateTrunkModal] = useState(false);
  const [editingBond, setEditingBond] = useState<SwitchPort | null>(null);
  const [confirmDestroyBond, setConfirmDestroyBond] = useState<string | null>(null);
  const [guardNotice, setGuardNotice] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  // Moving ports between bridges (#258). The target is a bridge name, NEW_BRIDGE or NO_BRIDGE.
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState('');
  const [newBridgeName, setNewBridgeName] = useState('');
  const [moveError, setMoveError] = useState('');
  const [addressWarning, setAddressWarning] = useState<string[] | null>(null);
  const [confirmDeleteBridge, setConfirmDeleteBridge] = useState<string | null>(null);
  // Predicted lockout (409 + verdict) and the retry that re-sends with confirm_lockout.
  const [lockout, setLockout] = useState<{ verdict: LockoutVerdict; retry: () => void } | null>(null);
  const [editForm, setEditForm] = useState<PortEditForm>({
    disabled: false,
    comment: '',
    mtu: '1500',
    poe_out: '',
    fec_mode: '',
    tx_flow_control: '',
    rx_flow_control: '',
    auto_negotiation: null,
    speed: '',
    vlan_mode: 'none',
    pvid: 1,
    tagged_vlans: '',
  });
  const [saveError, setSaveError] = useState('');
  const [saveNotice, setSaveNotice] = useState('');
  // A timed change (#580): change the port's VLAN settings back at a set time.
  const [changeBack, setChangeBack] = useState<{ on: boolean; at: string }>({ on: false, at: '' });
  const [bondError, setBondError] = useState('');
  const [createTrunkForm, setCreateTrunkForm] = useState<CreateTrunkForm>({
    name: '',
    mode: '802.3ad',
    lacp_rate: 'slow',
    transmit_hash_policy: '',
    mtu: '',
    min_links: '',
  });
  const [bondEditForm, setBondEditForm] = useState<BondEditForm>({
    mode: '802.3ad',
    lacp_rate: 'slow',
    transmit_hash_policy: '',
    mtu: '',
    min_links: '',
    members: [],
  });
  // A bond's VLAN role (it's the bridge port, not its members), and what it was
  // when the dialog opened: only a change is sent.
  const NO_VLAN_ROLE: VlanRoleForm = { vlan_mode: 'none', pvid: 1, tagged_vlans: '' };
  const [bondVlanForm, setBondVlanForm] = useState<VlanRoleForm>(NO_VLAN_ROLE);
  const [bondVlanBefore, setBondVlanBefore] = useState<VlanRoleForm>(NO_VLAN_ROLE);
  // Creating: the bridge the bond will join (read when the dialog opens, since
  // the members leave it), and the bond's name once it exists.
  const [createBridge, setCreateBridge] = useState<string | null>(null);
  const [bondCreated, setBondCreated] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['ports', deviceId],
    queryFn: () => devicesApi.getPorts(deviceId).then((r) => r.data),
    refetchInterval: 30_000,
  });

  // Port tags (#590): this device's, the fleet's list, and what Port colors colors ports by.
  const { data: portTagData } = useQuery({
    queryKey: ['port-tags', deviceId],
    queryFn: () => devicesApi.getPortTags(deviceId).then((r) => r.data),
  });
  const { data: tagCatalogue } = useQuery({
    queryKey: ['port-tags'],
    queryFn: () => portTagsApi.list().then((r) => r.data),
  });
  // Colors picked for VLAN IDs (#590), the same on every device.
  const { data: vlanColorData } = useQuery({
    queryKey: ['vlan-colors'],
    queryFn: () => vlanColorsApi.list().then((r) => r.data),
  });
  const vlanColors = useMemo(() => vlanColorMap(vlanColorData?.colors), [vlanColorData]);
  // Colors picked for bridge names (#642), the same on every device.
  const { data: bridgeColorData } = useQuery({
    queryKey: ['bridge-colors'],
    queryFn: () => bridgeColorsApi.list().then((r) => r.data),
  });
  const bridgeColors = useMemo(() => new Map(Object.entries(bridgeColorData?.colors ?? {})), [bridgeColorData]);
  const [tagPorts, setTagPorts] = useState<string[] | null>(null);
  const colorMut = useMutation({
    mutationFn: (mode: PortColorMode) => devicesApi.setPortColors(deviceId, mode),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['port-tags', deviceId] }),
  });
  const colorMode: PortColorMode = colorOverride ?? portTagData?.mode ?? 'off';
  // The ports 802.1X runs on, read from the device only while ports are colored by it (#631).
  const { data: dot1x } = useQuery({
    queryKey: ['dot1x', deviceId],
    queryFn: () => devicesApi.getDot1x(deviceId).then((r) => r.data),
    enabled: colorMode === 'dot1x',
    staleTime: 60_000,
    retry: false,
  });
  const dot1xPorts = useMemo(() => (dot1x
    ? new Set(dot1x.servers.filter((sv) => sv['disabled'] !== 'true' && sv['interface']).map((sv) => sv['interface']))
    : undefined), [dot1x]);
  const tagsByPort = useMemo(() => {
    const byId = new Map((tagCatalogue?.tags ?? []).map((t) => [t.id, t]));
    const byPort: Record<string, StripTag[]> = {};
    for (const [port, ids] of Object.entries(portTagData?.ports ?? {})) {
      byPort[port] = ids.map((id) => byId.get(id)).filter((t): t is NonNullable<typeof t> => !!t).map((t) => ({ name: t.name, color: t.color }));
    }
    return byPort;
  }, [portTagData, tagCatalogue]);
  // The tags on this device's ports, for the legend.
  const deviceTags = useMemo(() => {
    const ids = new Set(Object.values(portTagData?.ports ?? {}).flat());
    return (tagCatalogue?.tags ?? []).filter((t) => ids.has(t.id)).map((t) => ({
      ...t, here: Object.values(portTagData?.ports ?? {}).filter((l) => l.includes(t.id)).length,
    }));
  }, [portTagData, tagCatalogue]);

  const { data: poeMetrics } = useQuery({
    queryKey: ['device-poe', deviceId],
    queryFn: () => metricsApi.devicePoe(deviceId).then((r) => r.data),
    refetchInterval: 30_000,
  });

  // Frame errors and link drops in the last hour (#249).
  const { data: portErrors } = useQuery({
    queryKey: ['interface-errors', deviceId],
    queryFn: () => devicesApi.getInterfaceErrors(deviceId).then((r) => r.data),
    refetchInterval: 30_000,
  });
  const portErrMap: Record<string, PortErrorSummary> = Object.fromEntries(
    (portErrors?.ports ?? []).map((p) => [p.interface, p])
  );

  // Optic light levels against each port's usual level.
  const { data: optics } = useQuery({
    queryKey: ['optics', deviceId],
    queryFn: () => devicesApi.getOptics(deviceId).then((r) => r.data),
    refetchInterval: 60_000,
  });
  const opticMap: Record<string, OpticStatus> = Object.fromEntries(
    (optics?.ports ?? []).map((o) => [o.interface, o])
  );

  const poeWattsMap = Object.fromEntries(
    (poeMetrics?.ports ?? []).map(p => [p.port, p.watts])
  );
  // Where PoE can be power-cycled (#291): the device's own list of PoE ports,
  // not just the ones with power readings (an idle port has none).
  const { data: poePortList } = useQuery({
    queryKey: ['poe-ports', deviceId],
    queryFn: () => devicesApi.getPoePorts(deviceId).then((r) => r.data.ports),
    staleTime: 300_000,
    retry: false,
  });
  const poeCapable = new Set<string>([...(poePortList ?? []).map((p) => p.name), ...Object.keys(poeWattsMap)]);

  // Auto-open bridge config panel when navigated from the VLANs tab warning
  useEffect(() => {
    if (!autoOpenBridge || !data?.ports) return;
    const bridgePort = data.ports.find((p) => p.name === autoOpenBridge);
    if (bridgePort) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setBridgeError('');
      setLockout(null);
      setEditingBridge(bridgePort);
      onBridgeOpened?.();
    }
  }, [autoOpenBridge, data?.ports]);

  // Link changes run under Change Guard now (outside review P2-8). A predicted
  // lockout reruns the whole save with the warning confirmed, so the VLAN step
  // that follows still happens.
  const updateInterfaceMutation = useMutation({
    meta: { inlineError: true },
    mutationFn: ({ name, updates }: { name: string; updates: Record<string, unknown> }) =>
      devicesApi.updateInterface(deviceId, name, updates),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['ports', deviceId] });
      queryClient.invalidateQueries({ queryKey: ['interfaces', deviceId] });
      const notice = guardOutcomeMessage((res?.data as { guard?: GuardResult } | undefined)?.guard, formatTime);
      if (notice?.tone === 'warn') setSaveNotice(notice.text);
    },
    onError: (err: unknown) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) {
        setLockout({ verdict, retry: () => { setLockout(null); void handleSave(true); } });
        return;
      }
      setSaveError(changeErrorText(err, 'Failed to update interface'));
    },
  });

  const updateVlanMutation = useMutation({
    meta: { inlineError: true },
    mutationFn: ({ name, data, confirm }: { name: string; data: PortVlanData; confirm?: boolean }) =>
      devicesApi.configurePortVlan(deviceId, name, confirm ? { ...data, confirm_lockout: true } : data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ports', deviceId] });
      setLockout(null);
    },
    onError: (err: unknown, vars) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) {
        setLockout({ verdict, retry: () => updateVlanMutation.mutate({ ...vars, confirm: true }) });
        return;
      }
      setSaveError(changeErrorText(err, 'Failed to apply VLAN config'));
    },
  });

  const createBondMutation = useMutation({
    mutationFn: (d: { name: string; mode: string; slaves: string[]; lacp_rate?: string; transmit_hash_policy?: string; mtu?: number; min_links?: number; confirm_lockout?: boolean }) =>
      devicesApi.createBond(deviceId, d),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ports', deviceId] });
      setBondError('');
      setLockout(null);
    },
    onError: (err: unknown) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) {
        // The whole create again, so the VLAN step that follows still happens.
        setLockout({ verdict, retry: () => { setLockout(null); void createBond(true); } });
        return;
      }
      setBondError(changeErrorText(err, 'Failed to create bond'));
    },
  });

  const updateBondMutation = useMutation({
    mutationFn: ({ name, d }: { name: string; d: { mode: string; slaves: string[]; lacp_rate?: string; transmit_hash_policy?: string; mtu?: number; min_links?: number; confirm_lockout?: boolean } }) =>
      devicesApi.updateBond(deviceId, name, d),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ports', deviceId] });
      setBondError('');
      setLockout(null);
    },
    onError: (err: unknown) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) {
        setLockout({ verdict, retry: () => { setLockout(null); void saveBond(true); } });
        return;
      }
      setBondError(changeErrorText(err, 'Failed to update bond'));
    },
  });

  // A bond's VLAN role, after the bond itself is saved or created.
  const bondVlanMutation = useMutation({
    meta: { inlineError: true },
    mutationFn: ({ name, data, confirm }: { name: string; data: PortVlanData; confirm?: boolean; fromCreate?: boolean }) =>
      devicesApi.configurePortVlan(deviceId, name, confirm ? { ...data, confirm_lockout: true } : data),
    onSuccess: (_res, vars) => {
      queryClient.invalidateQueries({ queryKey: ['ports', deviceId] });
      setLockout(null);
      if (vars.fromCreate) finishCreate();
      else setEditingBond(null);
    },
    onError: (err: unknown, vars) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) {
        setLockout({ verdict, retry: () => bondVlanMutation.mutate({ ...vars, confirm: true }) });
        return;
      }
      setBondError(`${vars.name} was saved, but its VLAN settings weren't: ${changeErrorText(err, 'the device refused them.')}`);
    },
  });

  const deleteBondMutation = useMutation({
    mutationFn: ({ name, confirm = false }: { name: string; confirm?: boolean }) =>
      devicesApi.deleteBond(deviceId, name, confirm),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['ports', deviceId] });
      setEditingBond(null);
      setConfirmDestroyBond(null);
      setBondError('');
      setLockout(null);
      // Report what the safety net did — especially "the device is restoring itself".
      const notice = guardOutcomeMessage((res?.data as { guard?: GuardResult })?.guard, formatTime);
      if (notice) {
        setGuardNotice(notice);
        if (notice.tone === 'ok') setTimeout(() => setGuardNotice(null), 6000);
      }
    },
    onError: (err: unknown, vars) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) {
        setLockout({ verdict, retry: () => deleteBondMutation.mutate({ name: vars.name, confirm: true }) });
        return;
      }
      setBondError(changeErrorText(err, 'Failed to delete bond'));
    },
  });

  const setBridgeVlanFilteringMutation = useMutation({
    mutationFn: ({ name, enabled, confirm = false }: { name: string; enabled: boolean; confirm?: boolean }) =>
      devicesApi.setBridgeVlanFiltering(deviceId, name, enabled, confirm),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ports', deviceId] });
      setBridgeError('');
      setLockout(null);
      // Update editingBridge locally so the toggle reflects the new state immediately
      setEditingBridge((b) => b ? {
        ...b,
        config_json: { ...(b.config_json ?? {}), 'vlan-filtering': setBridgeVlanFilteringMutation.variables?.enabled ? 'true' : 'false' },
      } : null);
    },
    onError: (err: unknown, vars) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) {
        setLockout({
          verdict,
          retry: () => setBridgeVlanFilteringMutation.mutate({ ...vars, confirm: true }),
        });
        return;
      }
      setBridgeError(changeErrorText(err, 'Failed to update VLAN filtering'));
    },
  });

  // After a change whose outcome is unknown: show what the device has now.
  const refreshPortsSoon = () => {
    queryClient.invalidateQueries({ queryKey: ['ports', deviceId] });
    setTimeout(() => queryClient.invalidateQueries({ queryKey: ['ports', deviceId] }), 15_000);
  };

  const showGuardNotice = (text: string, guard: GuardResult | undefined, warn = false) => {
    const g = guardOutcomeMessage(guard);
    const tone = warn || g?.tone === 'warn' ? 'warn' : 'ok';
    setGuardNotice({ tone, text: g?.tone === 'warn' ? `${text} ${g.text}` : text });
    if (tone === 'ok') setTimeout(() => setGuardNotice(null), 6000);
  };

  const moveBridgeMutation = useMutation({
    meta: { inlineError: true },
    mutationFn: (d: Parameters<typeof devicesApi.moveBridgePorts>[1]) => devicesApi.moveBridgePorts(deviceId, d),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['ports', deviceId] });
      queryClient.invalidateQueries({ queryKey: ['vlans', deviceId] });
      setMoveOpen(false);
      setSelectedPorts(new Set());
      setLockout(null);
      setAddressWarning(null);
      const r = res.data;
      // Read back from the device: the prediction in the dialog is only that.
      const cpu = Object.entries(r.offload ?? {}).filter(([, hw]) => !hw).map(([p]) => p);
      const one = cpu.length === 1;
      // On a slow switch where offload is expected, the flag can appear long
      // after the move; don't state "CPU" as a fact then (#258).
      const text = `${r.message}.` + (!cpu.length ? ''
        : r.offloadPending
          ? ` ${cpu.join(', ')} ${one ? 'isn’t' : 'aren’t'} reported as hardware switched yet. On a slow switch that can take a minute: check the Bridge column shortly.`
          : ` ${cpu.join(', ')} ${one ? 'is' : 'are'} switched by the CPU, not the switch chip.`);
      showGuardNotice(text, r.guard as GuardResult | undefined, cpu.length > 0);
    },
    onError: (err: unknown, vars) => {
      const verdict = lockoutVerdictOf(err);
      if (verdict) {
        setLockout({ verdict, retry: () => moveBridgeMutation.mutate({ ...vars, confirm_lockout: true }) });
        return;
      }
      const d = (err as { response?: { data?: { error?: string; code?: string; details?: string[] } } })?.response?.data;
      if (d?.code === 'ports_have_addresses') { setAddressWarning(d.details?.length ? d.details : [d.error ?? '']); return; }
      setMoveError(changeErrorText(err, 'Failed to move the ports'));
      refreshPortsSoon();
    },
  });

  const deleteBridgeMutation = useMutation({
    meta: { inlineError: true },
    mutationFn: ({ name, confirm = false }: { name: string; confirm?: boolean }) => devicesApi.deleteBridge(deviceId, name, confirm),
    onSuccess: (res, vars) => {
      queryClient.invalidateQueries({ queryKey: ['ports', deviceId] });
      setEditingBridge(null);
      setConfirmDeleteBridge(null);
      setLockout(null);
      showGuardNotice(`Bridge ${vars.name} deleted.`, (res?.data as { guard?: GuardResult } | undefined)?.guard);
    },
    onError: (err: unknown, vars) => {
      setConfirmDeleteBridge(null);
      const verdict = lockoutVerdictOf(err);
      if (verdict) {
        setLockout({ verdict, retry: () => deleteBridgeMutation.mutate({ ...vars, confirm: true }) });
        return;
      }
      setBridgeError(changeErrorText(err, 'Failed to delete the bridge'));
      refreshPortsSoon();
    },
  });

  const ports: SwitchPort[] = data?.ports ?? [];
  const vlans: Vlan[] = data?.vlans ?? [];

  // Bridge membership as RouterOS printed it (#258).
  const bridgeOf = (p: SwitchPort): string | null => p.bridgeInfo?.bridge || null;
  const hwOffloaded = (p: SwitchPort): boolean => p.bridgeInfo?.config_json?.['hw-offload'] === 'true';
  const dynamicBridgePort = (p: SwitchPort): boolean => p.bridgeInfo?.config_json?.['dynamic'] === 'true';

  const isBridge = (p: SwitchPort) => p.type === 'bridge';

  // Ordered by what the port *is* and where it sits on the chassis, via the
  // factory name. The numeric half of this previously read `p.name`, so a
  // renamed port sorted by whatever digits its new name happened to contain --
  // reported as "1, 8, 2, 7, 3, 4, 5, 6" (#146). portSortKey already existed and
  // was already tested; it simply was never wired in here.
  const sortedPorts = [...ports].sort((a, b) => {
    const ka = portSortKey(a);
    const kb = portSortKey(b);
    // Bridges and bonds are not physical ports and belong after them.
    const rank = (p: SwitchPort, k: number) => (isBridge(p) ? 3 : k);
    const ra = rank(a, ka[0]);
    const rb = rank(b, kb[0]);
    if (ra !== rb) return ra - rb;
    if (ka[1] !== kb[1]) return ka[1] - kb[1];
    return ka[2].localeCompare(kb[2], undefined, { numeric: true });
  });
  const anyComment = ports.some((p) => p.comment || p.bridgeInfo?.config_json?.comment);

  const isBond = (p: SwitchPort) => p.type === 'bond';
  const physicalPorts = sortedPorts.filter((p) => !isBridge(p) && !isBond(p));
  const bridgePorts   = sortedPorts.filter((p) => isBridge(p));
  const bondPorts     = sortedPorts.filter((p) => isBond(p));

  // Each member port → its bond, and each bond's color.
  const bondMemberMap = bondMembers(bondPorts);
  // Port colors by VLAN (#590): what each port carries, a bond's members taking the bond's.
  const vlanFilteringOf = (bridge: string): boolean | null => {
    const f = ports.find((b) => isBridge(b) && b.name === bridge)?.config_json?.['vlan-filtering'];
    return f == null ? null : f === 'true' || f === 'yes';
  };
  const vlansByPort: Record<string, PortVlans | null> = {};
  // Access, hybrid or trunk, as the letter on each port (#735).
  const kindsByPort: Record<string, PortKind | null> = {};
  for (const p of ports) {
    const owner = bondMemberMap.has(p.name) ? ports.find((b) => b.name === bondMemberMap.get(p.name)) : p;
    const info = owner?.bridgeInfo;
    vlansByPort[p.name] = info?.bridge ? portVlans(info, vlanFilteringOf(info.bridge)) : null;
    kindsByPort[p.name] = info?.bridge ? portKind(info, vlanFilteringOf(info.bridge)) : null;
  }
  const vlanNames = new Map(vlans.filter((v) => v.name && !/^vlan[\s_-]*\d+$/i.test(v.name.trim())).map((v) => [v.vlan_id, v.name as string]));
  // The VLANs on this device's ports, for the legend.
  const deviceVlans = [...new Set(Object.values(vlansByPort).flatMap((v) => (v ? [...(v.native != null ? [v.native] : []), ...v.tagged, ...(v.dot1x ? [v.dot1x.vlan] : [])] : [])))].sort((a, b) => a - b);
  // Ports whose device 802.1X put in another VLAN than the native one (#656), for the legend.
  const dot1xMovedCount = Object.values(vlansByPort).filter(dot1xMoved).length;
  // Port colors by bridge (#631): a bond's members are in the bond's.
  const bridgesByPort: Record<string, string | null> = {};
  for (const p of ports) {
    const owner = bondMemberMap.has(p.name) ? ports.find((b) => b.name === bondMemberMap.get(p.name)) : p;
    bridgesByPort[p.name] = owner?.bridgeInfo?.bridge || null;
  }
  const deviceBridges = [...new Set(Object.values(bridgesByPort).filter((b): b is string => !!b))].sort();
  const portColorCtx = { mode: colorMode, tagsByPort, vlansByPort, kindsByPort, vlanNames, vlanColors, bridgesByPort, bridgeColors, dot1xPorts };
  const bondColorMap = bondColors(bondPorts);
  const bondColor = (bond: string): string => bondColorMap.get(bond) ?? BOND_COLORS[0];
  // The port list's bond tag, in the bond's color, readable in both themes.
  const bondChip = (bond: string): React.CSSProperties => ({
    background: `color-mix(in srgb, ${bondColor(bond)} 16%, transparent)`,
    color: `color-mix(in srgb, ${bondColor(bond)} 70%, var(--ink))`,
  });
  const tileBond = (p: SwitchPort): TileBond | undefined => {
    const name = isBond(p) ? p.name : bondMemberMap.get(p.name);
    return name ? { name, color: bondColor(name), member: !isBond(p) } : undefined;
  };

  // By what the port *is*, not what it has been renamed to. The old rule was
  // `startsWith('ether')` with everything else counted as SFP, so a port renamed
  // to "starlink1" moved into the SFP group (#146).
  const etherPorts = physicalPorts.filter((p) => classifyPort(p).kind === 'copper');
  const sfpPorts   = physicalPorts.filter((p) => classifyPort(p).kind !== 'copper');
  const { cages: qsfpCages, individual: individualSfpPorts } = groupQsfpCages(sfpPorts);

  const togglePort = (name: string, e: React.MouseEvent) => {
    setSelectedPorts((prev) => {
      const next = new Set(prev);
      if (e.shiftKey) {
        if (next.has(name)) next.delete(name);
        else next.add(name);
      } else {
        if (next.size === 1 && next.has(name)) next.clear();
        else { next.clear(); next.add(name); }
      }
      return next;
    });
  };

  const openEditPanel = (port: SwitchPort) => {
    if (isBridge(port)) {
      setBridgeError('');
      setLockout(null);
      setEditingBridge(port);
      return;
    }
    if (isBond(port)) {
      const slaves = (port.config_json?.slaves ?? '').split(',').map((s: string) => s.trim()).filter(Boolean);
      setBondEditForm({
        mode: (port.config_json?.mode ?? '802.3ad') as BondEditForm['mode'],
        lacp_rate: (port.config_json?.['lacp-rate'] ?? 'slow') as 'slow' | 'fast',
        transmit_hash_policy: (port.config_json?.['transmit-hash-policy'] ?? '') as BondEditForm['transmit_hash_policy'],
        mtu: port.mtu ? String(port.mtu) : '',
        min_links: port.config_json?.['min-links'] ? String(port.config_json['min-links']) : '',
        members: slaves,
      });
      const role = vlanRoleFormFrom(port.bridgeInfo);
      setBondVlanForm(role);
      setBondVlanBefore(role);
      setBondError('');
      setLockout(null);
      setEditingBond(port);
      return;
    }
    setSaveError('');
    setSaveNotice('');
    setChangeBack({ on: false, at: defaultRevertAt() });
    setEditingPort(port);
    setEditForm({
      disabled: port.disabled,
      comment: port.comment || '',
      mtu: String(port.mtu || 1500),
      poe_out: '',
      fec_mode: '',
      tx_flow_control: '',
      rx_flow_control: '',
      auto_negotiation: null,
      speed: '',
      // What the port does now, so opening and saving changes nothing.
      ...vlanRoleFormFrom(port.bridgeInfo),
    });
  };

  /** What a save sends: the link settings, then the port's VLAN role when set. */
  const portSavePlan = (confirmLockout = false) => {
    const ifaceUpdates: Record<string, unknown> = {
      disabled: editForm.disabled,
      comment: editForm.comment,
    };
    // Only a changed MTU is sent. Sending it on every save also reset the L2
    // MTU each time, lowering one raised for VLAN tags or jumbo frames.
    if (editingPort && Number(editForm.mtu) !== (editingPort.mtu || 1500)) ifaceUpdates.mtu = Number(editForm.mtu);
    if (editForm.poe_out) ifaceUpdates.poe_out = editForm.poe_out;
    if (editForm.fec_mode) ifaceUpdates.fec_mode = editForm.fec_mode;
    // Each direction only when chosen. Filling the other with 'off' turned off
    // a direction the operator never touched.
    if (editForm.tx_flow_control) ifaceUpdates.tx_flow_control = editForm.tx_flow_control;
    if (editForm.rx_flow_control) ifaceUpdates.rx_flow_control = editForm.rx_flow_control;
    if (editForm.auto_negotiation !== null) {
      ifaceUpdates.auto_negotiation = editForm.auto_negotiation;
      if (!editForm.auto_negotiation && editForm.speed) {
        ifaceUpdates.speed = editForm.speed;
      }
    }

    if (confirmLockout) ifaceUpdates.confirm_lockout = true;

    // A bond member has no VLAN role of its own: that's the bond's.
    const vlanData: PortVlanData | null = editingMemberOf ? null : vlanRoleData(editForm);
    if (vlanData && changeBackShown && changeBack.on) vlanData.revert_at = revertAtIso(changeBack.at);
    return { ifaceUpdates, vlanData };
  };

  // The most this port's hardware takes: RouterOS quietly keeps a lower MTU
  // than asked when it's more.
  const mtuMax = editingPort ? portMtuMax(editingPort.config_json) : null;
  const mtuError = editingPort ? portMtuError(editForm.mtu, mtuMax) : null;

  const handleSave = async (confirmLockout = false) => {
    if (!editingPort) return;
    setSaveError('');
    setSaveNotice('');
    const { ifaceUpdates, vlanData } = portSavePlan(confirmLockout);
    try {
      await updateInterfaceMutation.mutateAsync({ name: editingPort.name, updates: ifaceUpdates });
    } catch {
      return; // onError has shown the problem, or opened the lockout dialog
    }

    if (vlanData) {
      const res = await updateVlanMutation.mutateAsync({ name: editingPort.name, data: vlanData });
      const timed = res?.data as { timed_change?: unknown; timed_change_note?: string | null; timed_change_error?: string } | undefined;
      if (vlanData.revert_at) void queryClient.invalidateQueries({ queryKey: ['timed-changes'] });
      // Applied, but the change back wasn't scheduled, or has a caveat: keep the editor open so it's seen.
      if (timed?.timed_change_error) { setSaveNotice(timed.timed_change_error); return; }
      if (timed?.timed_change_note) { setSaveNotice(`Saved. ${timed.timed_change_note}`); return; }
      const notRemoved = (res?.data as { not_removed?: number[] } | undefined)?.not_removed ?? [];
      if (notRemoved.length) {
        // Saved, but not entirely as asked. Keep the editor open so this is seen.
        setSaveNotice(
          `Saved, but VLAN${notRemoved.length > 1 ? 's' : ''} ${formatVlanList(notRemoved)} ${notRemoved.length > 1 ? 'are' : 'is'} still tagged on this port. ` +
          'They share a bridge VLAN entry (a range) with VLANs the port keeps. Split or edit that entry on the VLANs tab to remove them.'
        );
        return;
      }
    }

    if (!updateInterfaceMutation.isError && !updateVlanMutation.isError) {
      setEditingPort(null);
    }
  };

  const isPending = updateInterfaceMutation.isPending || updateVlanMutation.isPending;
  // The bond the port being configured belongs to, if any.
  const editingMemberOf = editingPort ? bondMemberMap.get(editingPort.name) ?? null : null;
  // Only a VLAN change on a bridge port can be timed.
  const changeBackShown = !!editingPort && !editingMemberOf && editForm.vlan_mode !== 'none' && !!editingPort.bridgeInfo?.bridge;
  // A bond member's VLAN role is the bond's, so its form isn't checked.
  const portVlanError = (editingPort && !editingMemberOf ? vlanRoleError(editForm) : null)
    ?? (changeBackShown && changeBack.on ? revertAtError(changeBack.at) : null);

  /** The bond settings a save or create sends. */
  const bondSettings = (f: CreateTrunkForm | BondEditForm) => {
    const d: { lacp_rate?: string; transmit_hash_policy?: string; mtu?: number; min_links?: number } = {};
    if (f.mode === '802.3ad' && f.lacp_rate) d.lacp_rate = f.lacp_rate;
    if (f.transmit_hash_policy) d.transmit_hash_policy = f.transmit_hash_policy;
    if (f.mtu) d.mtu = parseInt(f.mtu);
    if (f.min_links) d.min_links = parseInt(f.min_links);
    return d;
  };
  // A bond's VLANs can be set only once it's a bridge port: when editing, if it
  // is one; when creating, if a member is in a bridge (the bond takes its place).
  const bondVlanRequest = (): PortVlanData | null => {
    const bridged = editingBond ? !!editingBond.bridgeInfo?.bridge : !!createBridge;
    return bridged && vlanRoleChanged(bondVlanBefore, bondVlanForm) ? vlanRoleData(bondVlanForm) : null;
  };
  const finishCreate = () => {
    setShowCreateTrunkModal(false);
    setSelectedPorts(new Set());
    setBondCreated(null);
  };

  const saveBond = async (confirmLockout = false) => {
    if (!editingBond) return;
    setBondError('');
    const name = editingBond.name;
    const vlanData = bondVlanRequest();
    try {
      await updateBondMutation.mutateAsync({ name, d: {
        mode: bondEditForm.mode, slaves: bondEditForm.members, ...bondSettings(bondEditForm),
        ...(confirmLockout ? { confirm_lockout: true } : {}),
      } });
    } catch {
      return; // onError has shown it, or opened the lockout dialog
    }
    if (!vlanData) { setEditingBond(null); return; }
    await bondVlanMutation.mutateAsync({ name, data: vlanData }).catch(() => undefined);
  };

  const createBond = async (confirmLockout = false) => {
    setBondError('');
    // Once the bond exists, only its VLAN step is left to retry.
    const name = bondCreated ?? createTrunkForm.name;
    const vlanData = bondCreated ? vlanRoleData(bondVlanForm) : bondVlanRequest();
    if (!bondCreated) {
      try {
        await createBondMutation.mutateAsync({
          name, mode: createTrunkForm.mode, slaves: Array.from(selectedPorts), ...bondSettings(createTrunkForm),
          ...(confirmLockout ? { confirm_lockout: true } : {}),
        });
      } catch {
        return;
      }
      setBondCreated(name);
    }
    if (!vlanData) { finishCreate(); return; }
    await bondVlanMutation.mutateAsync({ name, data: vlanData, fromCreate: true }).catch(() => undefined);
  };

  // Faceplate density. Every group wraps to the available width now; before,
  // only ETH wrapped and only ever to two rows, so a device with many ports and
  // bonds ran off the side behind a scrollbar (#146).
  //
  // The geometry lives in utils/faceplateLayout.ts. What used to be here was a
  // coordinate system for an absolute-positioned faceplate that no longer
  // exists -- every constant fed only the next one and none reached the render.
  // Remembered per device in this browser; a device not set yet uses the last
  // choice made on any device.
  const densityKey = `faceplate.density.${deviceId}`;
  const [density, setDensity] = useState<Density>(() => {
    try { return parseDensity(localStorage.getItem(densityKey) ?? localStorage.getItem('faceplate.density')); }
    catch { return 'auto'; }
  });
  const chooseDensity = (d: Density) => {
    setDensity(d);
    try {
      localStorage.setItem(densityKey, String(d));
      localStorage.setItem('faceplate.density', String(d));
    } catch { /* private mode */ }
  };

  // Measured rather than assumed, so "fit to width" actually fits.
  // A callback ref: the faceplate isn't rendered while the ports load, so an
  // effect that ran once on mount found nothing to observe and "fit to width"
  // stayed at the 1200px default on every screen.
  const [rackEl, rackRef] = useState<HTMLDivElement | null>(null);
  const [rackWidth, setRackWidth] = useState(1200);
  useEffect(() => {
    const el = rackEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => {
      // The room the rack unit's ports get: the page width less the card's
      // and the rack's padding (26px a side each) and borders.
      const w = entry?.contentRect?.width;
      if (w) setRackWidth(Math.max(0, w - FACEPLATE_CHROME_PX));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [rackEl]);

  const modelLayout = lookupModelLayout(deviceModel);
  // A management port (ether49 on a CRS354) gets a group of its own, so the
  // ethernet rows stay as on the unit (#582).
  const mgmtNames = new Set(modelLayout?.mgmtEther ?? []);
  const isMgmt = (p: SwitchPort) => mgmtNames.has(p.default_name || p.name);
  const mgmtPorts = etherPorts.filter(isMgmt);
  const rowEtherPorts = etherPorts.filter((p) => !isMgmt(p));
  // The faceplate is drawn as one piece, laid out like the unit, and scaled to
  // the room there is, so the ports grow and shrink with the window rather
  // than wrapping (#582). Its natural width is measured, not worked out, so
  // every group counts.
  const [plateEl, plateRef] = useState<HTMLDivElement | null>(null);
  const [plateSize, setPlateSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!plateEl || typeof ResizeObserver === 'undefined') return;
    // offsetWidth is the size before the scale; a transform doesn't change it.
    const ro = new ResizeObserver(() => setPlateSize({ w: plateEl.offsetWidth, h: plateEl.offsetHeight }));
    ro.observe(plateEl);
    return () => ro.disconnect();
  }, [plateEl]);
  // The room inside the faceplate, from the full-width wrapper: the faceplate
  // itself is only as wide as what it holds.
  // Drawn ports sit close, like the jacks on the unit; the plain tiles keep their room.
  const lean = portStyle === 'ports';
  const tileGap = lean ? 2 : 4;
  const groupGap = lean ? 16 : 30;
  const bankGap = lean ? 6 : 10;
  const platePadX = lean ? 16 : 26;
  const platePadY = lean ? 14 : 22;
  // Printed, the faceplate fits the paper's width, not the window's (#630).
  const { printing } = usePrinting();
  const room = printing ? Math.min(rackWidth, PRINT_PAGE_PX - FACEPLATE_CHROME_PX) : rackWidth;
  const plateZoom = plateScale(room - 2 * platePadX, plateSize.w);
  const columns = plateColumns(density, rowEtherPorts.length);
  // Even ports on the top row (2 4 6 8 over 1 3 5 7), as on MikroTik's
  // switches (#582), or odd if chosen (#277). Remembered per model in this
  // browser: every unit of a model is the same.
  const evenTopKey = `faceplate.evenTop.${(deviceModel || 'unknown').toLowerCase()}`;
  const [evenOnTop, setEvenOnTop] = useState<boolean>(() => {
    try { return resolveEvenOnTop(localStorage.getItem(evenTopKey), modelLayout); } catch { return resolveEvenOnTop(null, modelLayout); }
  });
  const chooseEvenOnTop = (v: boolean) => {
    setEvenOnTop(v);
    try { localStorage.setItem(evenTopKey, v ? '1' : '0'); } catch { /* private mode */ }
  };
  const etherBanks = staggerBlocks(rowEtherPorts, columns, evenOnTop);
  // Only offered when the ports actually sit in two rows: a control that moves
  // nothing reads as broken.
  const staggered = etherBanks.some((b) => b.bottom.length > 0);
  // On one line each group keeps its own rows: the ethernet row length means
  // nothing to the cages beside it (one ether port on a CRS518).
  const sfpArrangement = arrangeSfp(individualSfpPorts, modelLayout, plateColumns(density, individualSfpPorts.length));
  const cageGroups: StaggerBlock<QsfpCage>[] | null = modelLayout?.qsfpStacked ? stackCages(qsfpCages) : null;
  // Models with a drawing of their front get that, to scale. The plain tiles keep the rows above.
  const frontPanel = lean ? frontPanelFor(deviceModel) : undefined;
  const sockets = placeOnPanel(frontPanel, [...etherPorts, ...individualSfpPorts], qsfpCages);
  const panelViews = (key: string): PanelPortView[] => (sockets?.get(key) ?? []).map(({ port, side, unused }, _, all) => {
    const bond = tileBond(port), vlanKind = kindsByPort[port.name] ?? null;
    const look = portLook(port, { bond, errors: portErrMap[port.name], optic: opticMap[port.name], vlanKind, side, unused });
    return {
      port, ...look, kind: vlanKind, bond: bond?.color, speed: look.state === 'up' ? speedBand(port) : null,
      module: moduleFace(port, side === 'copper' ? 'rj45' : side ?? glyphKind(port, all.length === 1)),
      selected: selectedPorts.has(port.name), hovered: hoveredPort === port.name,
      onClick: (e) => togglePort(port.name, e), onDoubleClick: () => { if (canWrite) openEditPanel(port); },
      onMouseEnter: () => setHoveredPort(port.name), onMouseLeave: () => setHoveredPort(null),
    };
  });
  // Bridges and bonds sit in their own box beside the faceplate and wrap to the page.
  const virtualColumns = resolveColumns('auto', rackWidth - 2 * platePadX, portStyle === 'ports' ? PORTS_TILE_PX : TILE_PX);
  const bridgeRows = chunkRows(bridgePorts, virtualColumns);
  const bondRows = chunkRows(bondPorts, virtualColumns);


  // Management port, apart from the ethernet rows, at the right-hand end as on
  // a CRS354 (#582).
  const mgmtGroup = mgmtPorts.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
                <div className="mono" style={{ fontSize: 10, color: 'var(--ink-4)', letterSpacing: '.1em' }} title="Out-of-band management port">MGMT</div>
                <div style={{ display: 'flex', gap: 4 }}>
                  {mgmtPorts.map(port => (
                    <PortTile key={port.name} port={port} bond={tileBond(port)} selected={selectedPorts.has(port.name)} hovered={hoveredPort === port.name} watts={poeWattsMap[port.name]} poe={poeCapable.has(port.name)} errors={portErrMap[port.name]} optic={opticMap[port.name]} onClick={e => togglePort(port.name, e)} onMouseEnter={() => setHoveredPort(port.name)} onMouseLeave={() => setHoveredPort(null)} onDoubleClick={() => canWrite && openEditPanel(port)} />
                  ))}
                </div>
              </div>
            );

  if (isLoading) {
    return <div className="flex items-center justify-center h-48 text-gray-400">Loading ports...</div>;
  }

  if (ports.length === 0) {
    return (
      <div className="card p-8 text-center text-gray-400 dark:text-slate-500">
        No switchable ports found for this device.
        <br />
        <span className="text-sm">Ports appear after the device is synced.</span>
      </div>
    );
  }

  return (
    <PortColorContext.Provider value={portColorCtx}>
    <div className="space-y-4">
      {/* Selection bar. It overlays the top of the card below instead of
          taking space in the flow: appearing on the first click of a
          double-click used to push the faceplate down so the second click
          missed the tile, and reserving its height left an empty band. */}
      <div style={{ position: 'relative', height: 0, zIndex: 20 }}>
      {selectedPorts.size > 0 && (() => {
        const singlePort = selectedPorts.size === 1 ? ports.find(p => p.name === Array.from(selectedPorts)[0]) : null;
        const selArr = Array.from(selectedPorts).map(n => ports.find(p => p.name === n)).filter((p): p is SwitchPort => !!p);
        const allEligible = selArr.every(p => !isBridge(p) && !isBond(p) && !bondMemberMap.has(p.name));
        // Bonds move as one; their members, bridges and ports a service bridged don't (#258).
        const moveEligible = selArr.length > 0 && selArr.every(p => !isBridge(p) && !bondMemberMap.has(p.name) && !dynamicBridgePort(p));
        return (
          <div style={{
            background: 'linear-gradient(var(--accent-soft), var(--accent-soft)), var(--bg)', border: '1px solid var(--accent)',
            borderRadius: 8, padding: '10px 16px', display: 'flex', alignItems: 'center', gap: 10, minHeight: 56, boxSizing: 'border-box',
            position: 'absolute', top: 0, left: 0, right: 0, boxShadow: '0 4px 14px rgba(0,0,0,0.25)',
          }}>
            <span style={{ width: 7, height: 7, borderRadius: 999, background: 'var(--accent)', flexShrink: 0, boxShadow: '0 0 0 2px var(--accent)33, 0 0 8px var(--accent)88' }} />
            <span className="mono text-[12px]" style={{ color: 'var(--accent)' }}>
              {selectedPorts.size === 1 ? Array.from(selectedPorts)[0] : `${selectedPorts.size} ports`}
            </span>
            {singlePort && (
              <span className="text-[12px]" style={{ color: 'var(--ink-2)' }}>
                selected{singlePort.speed ? ` · ${singlePort.speed}` : ''}{singlePort.mtu ? ` · ${singlePort.mtu} MTU` : ''}{singlePort.disabled ? ' · disabled' : singlePort.running ? ' · link-ok' : ' · link-down'}
              </span>
            )}
            <div style={{ flex: 1 }} />
            <button
              className="text-[11px]"
              style={{ padding: '5px 10px', borderRadius: 5, background: 'transparent', color: 'var(--ink-3)', border: '1px solid var(--line)' }}
              onClick={() => setSelectedPorts(new Set())}
            >Clear</button>
            {canWrite && (
              <button
                className="btn-secondary text-[11px] flex items-center gap-[6px]"
                style={{ padding: '5px 10px' }}
                title="Tags kept in MikroMan, shown on the faceplate with Port colors set to Tags"
                onClick={() => setTagPorts(Array.from(selectedPorts))}
              >
                <Tag className="w-3 h-3" /> Tags…
              </button>
            )}
            {canWrite && singlePort && (
              <button
                className="btn-primary text-[11px]"
                style={{ padding: '5px 10px' }}
                onClick={() => openEditPanel(singlePort)}
              >Configure</button>
            )}
            {canWrite && singlePort && poeCapable.has(singlePort.name) && (
              <button
                className="btn-secondary text-[11px] flex items-center gap-[6px]"
                style={{ padding: '5px 10px' }}
                disabled={poeBusy !== null}
                onClick={() => void powerCycle(singlePort.name)}
                title="Turn PoE off for 5 seconds, then back on"
              >
                <Zap className="w-3 h-3" /> {poeBusy === singlePort.name ? 'Power-cycling…' : 'Power-cycle PoE'}
              </button>
            )}
            {canWrite && selectedPorts.size >= 2 && allEligible && (
              <button
                className="btn-secondary text-[11px] flex items-center gap-[6px]"
                style={{ padding: '5px 10px' }}
                onClick={() => {
                  setCreateTrunkForm({ name: `bond${bondPorts.length + 1}`, mode: '802.3ad', lacp_rate: 'slow', transmit_hash_policy: '', mtu: '', min_links: '' });
                  // The bond takes over the members' bridge and VLANs.
                  const inherit = inheritedVlanRole(selArr.map((p) => p.bridgeInfo));
                  setCreateBridge(inherit.bridge);
                  setBondVlanForm(inherit.form);
                  setBondVlanBefore(inherit.form);
                  setBondCreated(null);
                  setBondError('');
                  setLockout(null);
                  setShowCreateTrunkModal(true);
                }}
              >
                <Link2 className="w-3 h-3" /> Create Trunk
              </button>
            )}
            {canWrite && moveEligible && (
              <button
                className="btn-secondary text-[11px] flex items-center gap-[6px]"
                style={{ padding: '5px 10px' }}
                onClick={() => {
                  const current = [...new Set(selArr.map(bridgeOf))];
                  const firstOther = bridgePorts.map((b) => b.name).find((b) => !current.includes(b));
                  setMoveTarget(firstOther ?? NEW_BRIDGE);
                  setNewBridgeName('');
                  setMoveError('');
                  setAddressWarning(null);
                  setLockout(null);
                  setMoveOpen(true);
                }}
              >
                <Network className="w-3 h-3" /> Move to bridge
              </button>
            )}
          </div>
        );
      })()}
      </div>

      {poeNote && (
        <div className="flex items-center gap-2 rounded-lg px-3 py-2 text-[12px]"
          style={{ background: poeNote.ok ? 'var(--good-bg)' : 'var(--bad-bg, #fee2e2)', color: poeNote.ok ? 'var(--good)' : 'var(--bad)' }}>
          <Zap className="w-3.5 h-3.5" /><span className="flex-1">{poeNote.text}</span>
          <button type="button" onClick={() => setPoeNote(null)} style={{ opacity: 0.7 }}><X className="w-3.5 h-3.5" /></button>
        </div>
      )}

      {/* Faceplate card. The card spans the page like the port table; the
          faceplate inside is sized to the device's ports and centred, like the
          front of the real unit. The full-width wrapper is what "fit to width"
          measures, since the faceplate itself shrinks to its contents. */}
      <div ref={rackRef}>
      <div className="card" style={{ padding: '22px 26px', position: 'relative', overflow: 'hidden' }}>
        {/* Pinstripe overlay */}
        <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', backgroundImage: 'repeating-linear-gradient(45deg, transparent, transparent 9px, rgba(255,255,255,0.015) 9px, rgba(255,255,255,0.015) 10px)' }} />
        <div style={{ position: 'relative', width: 'fit-content', minWidth: 'min(460px, 100%)', maxWidth: '100%', margin: '0 auto' }}>
          {/* Zero width so the header wraps to the ports, not the other way round. */}
          <div style={{ width: 0, minWidth: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 18, flexWrap: 'wrap', gap: '8px 16px' }}>
            <div>
              <div className="text-[13px] font-semibold" style={{ color: 'var(--ink)' }}>
                {stacked ? <Link to={`/devices/${deviceId}?tab=ports`} className="hover:underline">{deviceName || `Device ${deviceId}`}</Link> : 'Switch Faceplate'} · {physicalPorts.length} physical{bridgePorts.length + bondPorts.length > 0 ? ` · ${bridgePorts.length + bondPorts.length} virtual` : ''}
              </div>
              <div className="mono text-[11px] mt-[2px]" style={{ color: 'var(--ink-3)' }}>
                click to select · shift for multi · double-click to configure
              </div>
            </div>
            <div style={{ display: 'flex', gap: '6px 14px', alignItems: 'center', flexWrap: 'wrap' }}>
              {([['up', 'var(--accent)', ports.filter(p => !p.disabled && p.running).length], ['down', 'var(--bad)', ports.filter(p => !p.disabled && !p.running).length], ['disabled', 'var(--ink-4)', ports.filter(p => p.disabled).length], ['selected', 'var(--accent)', selectedPorts.size]] as [string,string,number][]).map(([l, c, n]) => (
                <span key={l} className="mono text-[11px]" style={{ display: 'flex', alignItems: 'center', gap: 5, color: 'var(--ink-3)' }}>
                  {portStyle === 'ports' ? (
                    // Drawn ports: the swatch is a small port frame in that state's colors.
                    // On a drawn panel a link shows in the lights and the bright name, not in the frame.
                    <span style={{
                      width: 10, height: 10, borderRadius: 3, flexShrink: 0,
                      border: `1.5px ${l === 'disabled' ? 'dashed' : 'solid'} ${l === 'selected' || (l === 'up' && !sockets) ? 'var(--accent)' : 'var(--port-frame-off)'}`,
                      background: l === 'selected' ? 'color-mix(in srgb, var(--accent) 35%, transparent)' : l === 'up' && sockets ? 'var(--ink-2)' : 'var(--port-metal-off-lo)',
                      boxShadow: l === 'up' && !sockets ? '0 0 4px color-mix(in srgb, var(--accent) 60%, transparent)' : undefined,
                    }} />
                  ) : (
                    <span style={{ width: 9, height: 9, borderRadius: 2, background: c, opacity: l === 'disabled' ? 0.4 : 1, flexShrink: 0 }} />
                  )}
                  {l} <span className="num-tab" style={{ color: 'var(--ink-2)' }}>{n}</span>
                </span>
              ))}
              {/* What the letter on each port means (#735), with how many of the device's own ports have it. */}
              {PORT_KINDS.map((k) => ({ k, n: physicalPorts.filter((p) => kindsByPort[p.name] === k).length })).filter((x) => x.n > 0).map(({ k, n }) => (
                <span key={k} className="mono text-[11px]" style={{ display: 'flex', alignItems: 'center', gap: 5, color: 'var(--ink-3)' }} title={PORT_KIND_TITLE[k]}>
                  <PortKindLetter kind={k} />
                  {k} <span className="num-tab" style={{ color: 'var(--ink-2)' }}>{n}</span>
                </span>
              ))}
              {/* Each bond's color, as its member ports are shaded on the faceplate. */}
              {bondPorts.map((b) => (
                <span key={b.name} className="mono text-[11px]" style={{ display: 'flex', alignItems: 'center', gap: 5, color: 'var(--ink-3)' }}
                  title={`Bond ${b.name}: ${(b.config_json?.slaves ?? '').split(',').map((x: string) => x.trim()).filter(Boolean).join(', ') || 'no members'}`}>
                  <span style={{ width: 10, height: 10, borderRadius: 3, flexShrink: 0, background: `color-mix(in srgb, ${bondColor(b.name)} 30%, transparent)`, border: `1.5px solid ${bondColor(b.name)}` }} />
                  {b.name}
                </span>
              ))}
              {/* Port colors (#590, #631): off, or this device's ports lit by their tags, VLANs, speed, bridge or 802.1X. Stacked, the page chooses. */}
              {/* Every switch's faceplate on one page (#631): the Devices page's Faceplates view. */}
              {!stacked && (
                <Link to="/devices?type=SW&view=faceplates" className="mono text-[11px] hover:underline print:hidden" style={{ color: 'var(--accent)' }}
                  title="Every switch's faceplate, one above the other">
                  All faceplates
                </Link>
              )}
              {!stacked && <span className="mono text-[11px]" style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--ink-3)' }}>
                Port colors
                <span role="radiogroup" aria-label="Port colors" style={{ display: 'flex', border: '1px solid var(--line)', borderRadius: 6, padding: 1 }}>
                  {PORT_COLOR_MODES.map(({ mode: m, label, title }) => (
                    <button key={m} type="button" role="radio" aria-checked={colorMode === m} disabled={!canWrite || colorMut.isPending}
                      onClick={() => colorMode !== m && colorMut.mutate(m)}
                      title={title}
                      className="mono text-[11px]"
                      style={{ padding: '1px 7px', borderRadius: 4, border: 0, cursor: canWrite ? 'pointer' : 'default',
                        background: colorMode === m ? 'var(--accent)' : 'transparent', color: colorMode === m ? '#fff' : 'var(--ink-3)' }}>
                      {label}
                    </button>
                  ))}
                </span>
              </span>}
              {colorMode === 'bridges' && deviceBridges.map((b) => (
                <BridgeColorSwatch key={b} name={b} picked={bridgeColors.get(b)} canWrite={canWrite} />
              ))}
              {colorMode === 'dot1x' && (
                <span className="mono text-[11px]" style={{ display: 'flex', alignItems: 'center', gap: 5, color: 'var(--ink-3)' }}>
                  <span style={{ width: 12, height: 4, borderRadius: 2, background: DOT1X_COLOR, boxShadow: `0 0 5px ${DOT1X_COLOR}`, flexShrink: 0 }} />
                  {!dot1x ? 'reading 802.1X…' : dot1x.supported === false ? 'no 802.1X on this device' : `802.1X on ${dot1xPorts?.size ?? 0} port${dot1xPorts?.size === 1 ? '' : 's'}`}
                </span>
              )}
              {colorMode === 'tags' && deviceTags.map((t) => (
                <span key={t.id} className="mono text-[11px]" style={{ display: 'flex', alignItems: 'center', gap: 5, color: 'var(--ink-3)' }} title={`${t.here} port${t.here === 1 ? '' : 's'} here`}>
                  <span style={{ width: 12, height: 4, borderRadius: 2, background: t.color, boxShadow: `0 0 5px ${t.color}`, flexShrink: 0 }} />
                  {t.name}
                </span>
              ))}
              {/* The lights on a drawn panel have their link's speed color, so it's listed with the colors off too. */}
              {(colorMode === 'speed' || (colorMode === 'off' && sockets)) && speedLegend(physicalPorts).map((b) => (
                <span key={b.label} className="mono text-[11px]" style={{ display: 'flex', alignItems: 'center', gap: 5, color: 'var(--ink-3)' }} title={`${b.count} port${b.count === 1 ? '' : 's'} here`}>
                  <span style={{ width: 12, height: 4, borderRadius: 2, background: b.color, boxShadow: `0 0 5px ${b.color}`, flexShrink: 0 }} />
                  {b.label}
                </span>
              ))}
              {colorMode === 'vlans' && deviceVlans.map((id) => (
                <VlanColorSwatch key={id} vlan={id} name={vlanNames.get(id)} picked={vlanColors.get(id)} canWrite={canWrite} />
              ))}
              {colorMode === 'vlans' && dot1xMovedCount > 0 && (
                <span className="mono text-[11px]" style={{ display: 'flex', alignItems: 'center', gap: 5, color: 'var(--ink-3)' }}
                  title="A short piece in the native VLAN's color, then the VLAN 802.1X put the device in, as of the last poll">
                  <span style={{ display: 'flex', gap: 1, width: 16, height: 4, flexShrink: 0 }}>
                    <span style={{ flex: 1, borderRadius: 2, background: 'var(--ink-4)' }} />
                    <span style={{ flex: 3, borderRadius: 2, background: 'var(--ink-2)' }} />
                  </span>
                  in another VLAN by 802.1X ({dot1xMovedCount})
                </span>
              )}
              {/* Requested alongside wrapping: "maybe put them in multiple rows,
                  or make it user customizable". Fit-to-width is the default and
                  answers the complaint on its own; the fixed densities are for
                  comparing devices at the same scale. Remembered across
                  devices, since it is a preference and not a per-device fact. */}
              {!sockets && <label className="mono text-[11px]" style={{ display: 'flex', alignItems: 'center', gap: 5, color: 'var(--ink-3)' }}>
                <LayoutGrid className="w-3 h-3" />
                <select
                  value={String(density)}
                  onChange={(e) => chooseDensity(parseDensity(e.target.value))}
                  className="mono text-[11px] bg-transparent outline-none cursor-pointer"
                  style={{ color: 'var(--ink-2)' }}
                  title="How many ports per row"
                >
                  {/* The effective count is shown so that "fit to width" is not
                      mysterious, and so a group that already fits on one row
                      reads as "nothing needed to change" rather than broken. */}
                  <option value="auto">{`Fit to width (${Math.round(plateZoom * 100)}%)`}</option>
                  {DENSITY_OPTIONS.map((d) => (
                    <option key={d} value={d}>{densityLabel(d, d)}</option>
                  ))}
                </select>
              </label>}
              {staggered && !sockets && <label className="mono text-[11px]" style={{ display: 'flex', alignItems: 'center', gap: 5, color: 'var(--ink-3)' }}
                title="Which ports are on the top row, as on this model's front panel">
                <select
                  value={evenOnTop ? 'even' : 'odd'}
                  onChange={(e) => chooseEvenOnTop(e.target.value === 'even')}
                  className="mono text-[11px] bg-transparent outline-none cursor-pointer"
                  style={{ color: 'var(--ink-2)' }}
                >
                  <option value="even">top row 2 4 6</option>
                  <option value="odd">top row 1 3 5</option>
                </select>
              </label>}
            </div>
          </div>
          </div>

          {/* Rack unit, with the model printed top right as on the real front
              panel, and the virtual interfaces beside it (below when narrow). */}
          <div style={{ display: 'flex', alignItems: 'stretch', gap: 16, flexWrap: 'wrap' }}>
          {/* Too narrow a page scrolls the panel rather than shrinking its ports past use. */}
          {frontPanel && sockets ? (
            <div style={{ overflowX: 'auto', maxWidth: '100%' }}>
              <FrontPanel shape={frontPanel} model={deviceModel ?? ''} viewsOf={panelViews}
                scale={panelScale(room, frontPanel.width, printing ? 0 : undefined)} />
            </div>
          ) : <div style={{
            background: 'linear-gradient(180deg, var(--faceplate-from), var(--faceplate-to))',
            border: '1px solid var(--faceplate-border)', borderRadius: 8, padding: `${platePadY}px ${platePadX}px`,
            boxShadow: 'inset 0 0 0 2px var(--faceplate-inset), inset 0 1px 0 rgba(255,255,255,0.02)',
            position: 'relative', flex: '1 1 auto', minWidth: 0,
          }}>
            {deviceModel && (
              <div className="mono" aria-hidden style={{ position: 'absolute', top: 6, right: 10, fontSize: 9, letterSpacing: '.08em', color: 'var(--ink-4)', opacity: 0.85, whiteSpace: 'nowrap' }}>
                {deviceModel}
              </div>
            )}
            {/* Takes the height of the scaled faceplate, which a transform doesn't give back. */}
            <div style={{
              position: 'relative', margin: '0 auto', height: Math.ceil(plateSize.h * plateZoom),
              width: Math.ceil(plateSize.w * plateZoom),
            }}>
            <div ref={plateRef} data-plate style={{
              position: 'absolute', top: 0, left: 0,
              width: 'max-content',
              transform: plateZoom < 1 ? `scale(${plateZoom})` : undefined, transformOrigin: 'top left',
              display: 'flex', gap: groupGap, alignItems: 'flex-start',
            }}>
            {/* ETH group — staggered banks, odd above even (or the reverse, #277), wrapping by density */}
            {rowEtherPorts.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
                <div className="mono" style={{ fontSize: 10, color: 'var(--ink-4)', letterSpacing: '.1em' }}>ETH</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: bankGap }}>
                  {etherBanks.map((bank, bi) => (
                    <div key={bi} style={{ display: 'flex', flexDirection: 'column', gap: tileGap }}>
                      <div style={{ display: 'flex', gap: tileGap }}>
                        {bank.top.map(port => (
                          <PortTile key={port.name} port={port} bond={tileBond(port)} selected={selectedPorts.has(port.name)} hovered={hoveredPort === port.name} watts={poeWattsMap[port.name]} poe={poeCapable.has(port.name)} errors={portErrMap[port.name]} optic={opticMap[port.name]} onClick={e => togglePort(port.name, e)} onMouseEnter={() => setHoveredPort(port.name)} onMouseLeave={() => setHoveredPort(null)} onDoubleClick={() => canWrite && openEditPanel(port)} />
                        ))}
                      </div>
                      {bank.bottom.length > 0 && (
                        <div style={{ display: 'flex', gap: tileGap }}>
                          {bank.bottom.map(port => (
                            <PortTile key={port.name} port={port} bond={tileBond(port)} selected={selectedPorts.has(port.name)} hovered={hoveredPort === port.name} watts={poeWattsMap[port.name]} poe={poeCapable.has(port.name)} errors={portErrMap[port.name]} optic={opticMap[port.name]} onClick={e => togglePort(port.name, e)} onMouseEnter={() => setHoveredPort(port.name)} onMouseLeave={() => setHoveredPort(null)} onDoubleClick={() => canWrite && openEditPanel(port)} />
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* SFP group */}
            {individualSfpPorts.length > 0 && (
              <div>
                <div className="mono" style={{ fontSize: 10, color: 'var(--ink-4)', letterSpacing: '.1em', marginBottom: 6 }}>
                  SFP · 1–{individualSfpPorts.length}
                </div>
                {/* Explicit rows. The previous attempt set flexWrap with a
                    maxWidth of 52px per port against a real 50px per port, so
                    the wrap could never trigger — it missed by 2px each. */}
                {sfpArrangement.kind === 'rows' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: tileGap }}>
                    {sfpArrangement.rows.map((row, ri) => (
                      <div key={ri} style={{ display: 'flex', gap: tileGap }}>
                        {row.map(port => (
                          <PortTile key={port.name} port={port} bond={tileBond(port)} selected={selectedPorts.has(port.name)} hovered={hoveredPort === port.name} watts={poeWattsMap[port.name]} poe={poeCapable.has(port.name)} errors={portErrMap[port.name]} optic={opticMap[port.name]} onClick={e => togglePort(port.name, e)} onMouseEnter={() => setHoveredPort(port.name)} onMouseLeave={() => setHoveredPort(null)} onDoubleClick={() => canWrite && openEditPanel(port)} />
                        ))}
                      </div>
                    ))}
                  </div>
                ) : (
                  /* Model-specific: banks of four, even ports above odd. */
                  <div style={{ display: 'flex', gap: bankGap }}>
                    {sfpArrangement.banks.map((bank, bi) => (
                      <div key={bi} style={{ display: 'flex', flexDirection: 'column', gap: tileGap }}>
                        <div style={{ display: 'flex', gap: tileGap }}>
                          {bank.top.map(port => (
                            <PortTile key={port.name} port={port} bond={tileBond(port)} selected={selectedPorts.has(port.name)} hovered={hoveredPort === port.name} watts={poeWattsMap[port.name]} poe={poeCapable.has(port.name)} errors={portErrMap[port.name]} optic={opticMap[port.name]} onClick={e => togglePort(port.name, e)} onMouseEnter={() => setHoveredPort(port.name)} onMouseLeave={() => setHoveredPort(null)} onDoubleClick={() => canWrite && openEditPanel(port)} />
                          ))}
                        </div>
                        {bank.bottom.length > 0 && (
                          <div style={{ display: 'flex', gap: tileGap }}>
                            {bank.bottom.map(port => (
                              <PortTile key={port.name} port={port} bond={tileBond(port)} selected={selectedPorts.has(port.name)} hovered={hoveredPort === port.name} watts={poeWattsMap[port.name]} poe={poeCapable.has(port.name)} errors={portErrMap[port.name]} optic={opticMap[port.name]} onClick={e => togglePort(port.name, e)} onMouseEnter={() => setHoveredPort(port.name)} onMouseLeave={() => setHoveredPort(null)} onDoubleClick={() => canWrite && openEditPanel(port)} />
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* QSFP cages under one heading, like the SFP group, and stacked
                with the same spacing as the ethernet rows so each cage lines up
                with a row of ports (#582). Models with stacked cages put the even
                cage above its odd neighbour. An empty cage or a single 40G/100G
                module is one port, named after its cage; a breakout draws its
                lanes in one cage outline. */}
            {qsfpCages.length > 0 && (
              <div>
                <div className="mono" style={{ fontSize: 10, color: 'var(--ink-4)', letterSpacing: '.1em', marginBottom: 6 }}>
                  QSFP{qsfpCages.length > 1 ? ` · 1–${qsfpCages.length}` : ''}
                </div>
                <div style={{ display: 'flex', gap: tileGap, alignItems: 'flex-start' }}>
                  {(cageGroups ? cageGroups.map((g) => [...g.top, ...g.bottom]) : qsfpCages.map((c) => [c])).map((column, ci) => (
                    <div key={ci} style={{ display: 'flex', flexDirection: 'column', gap: tileGap }}>
                      {column.map((cage) => {
                        const tiles = cageTiles(cage);
                        if (tiles.length === 1) {
                          const lane = tiles[0];
                          return (
                            <PortTile key={cage.key} port={lane} label={cage.label} bond={tileBond(lane)} wholeCage selected={selectedPorts.has(lane.name)} hovered={hoveredPort === lane.name} watts={poeWattsMap[lane.name]} poe={poeCapable.has(lane.name)} errors={portErrMap[lane.name]} optic={opticMap[lane.name]} onClick={e => togglePort(lane.name, e)} onMouseEnter={() => setHoveredPort(lane.name)} onMouseLeave={() => setHoveredPort(null)} onDoubleClick={() => canWrite && openEditPanel(lane)} />
                          );
                        }
                        return (
                          <div key={cage.key} title={`${cage.label}, broken out`} style={{
                            display: 'flex', gap: tileGap, borderRadius: 8,
                            // An outline, which takes no room, so the lanes stay in line with the rows beside them.
                            ...(portStyle === 'ports' ? { outline: '1.5px solid var(--port-frame-off)', outlineOffset: 1 } : {}),
                          }}>
                            {tiles.map((lane) => (
                              <PortTile key={lane.name} port={lane} bond={tileBond(lane)} selected={selectedPorts.has(lane.name)} hovered={hoveredPort === lane.name} watts={poeWattsMap[lane.name]} poe={poeCapable.has(lane.name)} errors={portErrMap[lane.name]} optic={opticMap[lane.name]} onClick={e => togglePort(lane.name, e)} onMouseEnter={() => setHoveredPort(lane.name)} onMouseLeave={() => setHoveredPort(null)} onDoubleClick={() => canWrite && openEditPanel(lane)} />
                            ))}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {mgmtGroup}
            </div>
            </div>
          </div>}
          {/* Virtual interfaces (bridges, bonds) are not on the front panel, so
              they sit in their own box beside it rather than among the physical
              ports: only as wide as they need, and drawn lighter, so they don't
              read as part of the hardware. */}
          {(bridgePorts.length > 0 || bondPorts.length > 0) && (
            <div style={{
              padding: '10px 18px', display: 'flex', gap: 24, alignItems: 'center', flexWrap: 'wrap', rowGap: 18,
              border: '1px dashed var(--line)', borderRadius: 8, width: 'fit-content', maxWidth: '100%',
            }}>
              <div className="mono" style={{ fontSize: 10, color: 'var(--ink-4)', letterSpacing: '.1em', alignSelf: 'center' }}>VIRTUAL</div>
              {/* Bridge group. marginLeft:auto was removed here — it shoved the
                  group to the far edge of the row, which once the groups started
                  wrapping guaranteed a gap the width of the container. */}
              {bridgePorts.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
                  <div className="mono" style={{ fontSize: 10, color: 'var(--ink-4)', letterSpacing: '.1em' }}>BRIDGE</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: tileGap }}>
                    {bridgeRows.map((row, ri) => (
                      <div key={ri} style={{ display: 'flex', gap: tileGap }}>
                        {row.map(port => (
                          <PortTile key={port.name} port={port} bond={tileBond(port)} selected={selectedPorts.has(port.name)} hovered={hoveredPort === port.name} watts={poeWattsMap[port.name]} poe={poeCapable.has(port.name)} errors={portErrMap[port.name]} optic={opticMap[port.name]} onClick={e => togglePort(port.name, e)} onMouseEnter={() => setHoveredPort(port.name)} onMouseLeave={() => setHoveredPort(null)} onDoubleClick={() => canWrite && openEditPanel(port)} />
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Bond group */}
              {bondPorts.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
                  <div className="mono" style={{ fontSize: 10, color: 'var(--ink-4)', letterSpacing: '.1em' }}>BOND</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: tileGap }}>
                    {bondRows.map((row, ri) => (
                      <div key={ri} style={{ display: 'flex', gap: tileGap }}>
                        {row.map(port => (
                          <PortTile key={port.name} port={port} bond={tileBond(port)} selected={selectedPorts.has(port.name)} hovered={hoveredPort === port.name} watts={poeWattsMap[port.name]} poe={poeCapable.has(port.name)} errors={portErrMap[port.name]} optic={opticMap[port.name]} onClick={e => togglePort(port.name, e)} onMouseEnter={() => setHoveredPort(port.name)} onMouseLeave={() => setHoveredPort(null)} onDoubleClick={() => canWrite && openEditPanel(port)} />
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          </div>
        </div>

      </div>
      </div>

      {/* Port throughput + info — shown when exactly one port is selected */}
      {!stacked && selectedPorts.size === 1 && (() => {
        const portName = Array.from(selectedPorts)[0];
        const info = ports.find((p) => p.name === portName)?.bridgeInfo;
        const bridgeRow = info?.bridge ? ports.find((p) => isBridge(p) && p.name === info.bridge) : undefined;
        const filtering = bridgeRow?.config_json?.['vlan-filtering'];
        const vlanSummary = portVlanSummary(
          info,
          filtering == null ? null : filtering === 'true' || filtering === 'yes',
          new Map(vlans.filter((v) => v.name && (!v.bridge || v.bridge === info?.bridge)).map((v) => [v.vlan_id, v.name!])),
        );
        return (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-stretch">
              <div className="md:col-span-1">
                <PortTrafficGraph
                  deviceId={deviceId}
                  portName={portName}
                  range={trafficRange}
                  onRangeChange={setTrafficRange}
                />
              </div>
              <div className="md:col-span-1">
                <PortPacketGraph
                  deviceId={deviceId}
                  portName={portName}
                  range={trafficRange}
                />
              </div>
              <div className="md:col-span-1">
                <PortInfoCard deviceId={deviceId} portName={portName} port={ports.find((p) => p.name === portName)} errors={portErrMap[portName]} errorsPerMin={portErrors?.errors_per_min} flapsPerHour={portErrors?.flaps_per_hour} optic={opticMap[portName]} dropDb={optics?.drop_db} vlan={vlanSummary} />
              </div>
            </div>
            <PortClientsCard deviceId={deviceId} portName={portName} />
          </div>
        );
      })()}

      {/* Port table. The Comment column only shows when some port has one (#290). */}
      {!stacked && <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr style={{ borderBottom: '1px solid var(--line)' }}>
                {['PORT', 'STATUS', 'SPEED', 'MTU', 'PVID', 'HORIZON', 'BRIDGE', 'MAC', ...(anyComment ? ['COMMENT'] : []), ''].map((h, i) => (
                  <th key={i} className="table-header px-4 py-[10px] text-left">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sortedPorts.map((port, i) => {
                const state = portState(port);
                const stateColor = state === 'up' ? 'var(--good)' : state === 'down' ? 'var(--bad)' : 'var(--ink-4)';
                const isSelected = selectedPorts.has(port.name);
                return (
                  <tr
                    key={port.name}
                    className="cursor-pointer transition-colors"
                    style={{
                      borderBottom: i < sortedPorts.length - 1 ? '1px solid var(--line-soft)' : 'none',
                      background: isSelected ? 'var(--accent-soft)' : 'transparent',
                    }}
                    onMouseEnter={e => { if (!isSelected) e.currentTarget.style.background = 'var(--surface-2)'; }}
                    onMouseLeave={e => { e.currentTarget.style.background = isSelected ? 'var(--accent-soft)' : 'transparent'; }}
                    onClick={(e) => togglePort(port.name, e)}
                  >
                    <td className="px-4 py-[10px]">
                      <div className="flex items-center gap-[6px]">
                        <span className="mono text-[12px] font-medium" style={{ color: 'var(--ink)' }}>{port.name}</span>
                        {/* Only shown when renamed. Printing it always would be
                            noise on the overwhelming majority of ports. */}
                        {port.default_name && port.default_name !== port.name && (
                          <span className="mono text-[10px]" style={{ color: 'var(--ink-4)' }}
                                title="Factory name — used for grouping, ordering and labelling">
                            {port.default_name}
                          </span>
                        )}
                        {bondMemberMap.has(port.name) && (
                          <span className="mono text-[9.5px] px-[5px] py-[2px] rounded" style={bondChip(bondMemberMap.get(port.name)!)}>
                            {bondMemberMap.get(port.name)}
                          </span>
                        )}
                        {isBond(port) && (
                          <span className="mono text-[9.5px] px-[5px] py-[2px] rounded" style={bondChip(port.name)}>BOND</span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-[10px]">
                      <span className="inline-flex items-center gap-[5px] mono text-[11px] font-medium" style={{ color: stateColor }}>
                        <span style={{ width: 6, height: 6, borderRadius: 999, background: stateColor, flexShrink: 0 }} />
                        {port.disabled ? 'Disabled' : port.running ? 'Up' : 'Down'}
                      </span>
                    </td>
                    {/* link_rate is the negotiated speed from monitor. The old
                        `speed` field was read from /interface/print, which does
                        not carry one, so this column was always empty (#146). */}
                    <td className="px-4 py-[10px]">
                      <span className="mono text-[11.5px]" style={{ color: 'var(--ink-3)' }}>
                        {port.link_rate || port.speed || '—'}
                      </span>
                      {port.sfp_present && (port.sfp_type || port.sfp_vendor) && (
                        <div className="mono text-[10px]" style={{ color: 'var(--ink-4)' }}
                             title={[port.sfp_type, port.sfp_connector, port.sfp_vendor].filter(Boolean).join(' · ')}>
                          {port.sfp_vendor || port.sfp_type}
                          {moduleMedia(port.sfp_connector) && ` · ${moduleMedia(port.sfp_connector) === 'rj45' ? 'RJ45' : 'fiber'}`}
                        </div>
                      )}
                      {emptyCageNote(port) && (
                        <div className="mono text-[10px]" style={{ color: 'var(--ink-4)' }}>{emptyCageNote(port)}</div>
                      )}
                    </td>
                    <td className="px-4 py-[10px]"><span className="mono num-tab text-[11.5px]" style={{ color: 'var(--ink-3)' }}>{port.mtu || '—'}</span></td>
                    <td className="px-4 py-[10px]"><span className="mono num-tab text-[11.5px]" style={{ color: 'var(--ink-3)' }}>{port.bridgeInfo?.pvid ?? '—'}</span></td>
                    {/* The bridge port's horizon (#643): ports sharing a number don't forward to each other. */}
                    <td className="px-4 py-[10px]"><span className="mono num-tab text-[11.5px]" style={{ color: 'var(--ink-3)' }}>{portHorizon(port.bridgeInfo) ?? '—'}</span></td>
                    <td className="px-4 py-[10px]">
                      {bridgeOf(port) ? (
                        <span className="inline-flex items-center gap-[6px]">
                          <span className="mono text-[11.5px]" style={{ color: 'var(--ink-3)' }}>{bridgeOf(port)}</span>
                          {hwOffloaded(port)
                            ? <span className="mono text-[9.5px] px-[5px] py-[1px] rounded" style={{ background: 'var(--good-bg)', color: 'var(--good)' }}
                                title="Hardware offloaded: switched by the switch chip">HW</span>
                            : <span className="mono text-[9.5px] px-[5px] py-[1px] rounded" style={{ background: 'var(--surface-2)', color: 'var(--ink-4)' }}
                                title="Not hardware offloaded: traffic between this port and the rest of the bridge goes through the CPU">CPU</span>}
                        </span>
                      ) : <span className="mono text-[11.5px]" style={{ color: 'var(--ink-4)' }}>—</span>}
                    </td>
                    <td className="px-4 py-[10px]"><span className="mono text-[11px]" style={{ color: 'var(--ink-4)' }}>{port.mac_address || '—'}</span></td>
                    {/* The interface's own comment, or else the bridge port's (Bridge → Ports in
                        WinBox), which is where many people put them (#290). */}
                    {anyComment && <td className="px-4 py-[10px]">
                      {port.comment
                        ? <span className="text-[12px]" style={{ color: 'var(--ink-3)' }}>{port.comment}</span>
                        : port.bridgeInfo?.config_json?.comment
                          ? <span className="text-[12px]" style={{ color: 'var(--ink-3)' }} title="Comment on the bridge port (Bridge → Ports)">{port.bridgeInfo.config_json.comment}</span>
                          : <span className="text-[12px]" style={{ color: 'var(--ink-3)' }}>—</span>}
                    </td>}
                    <td className="px-4 py-[10px] whitespace-nowrap">
                      {canWrite && poeCapable.has(port.name) && (
                        <button
                          className="p-1 rounded transition-colors disabled:opacity-40"
                          style={{ color: poeBusy === port.name ? 'var(--warn)' : 'var(--ink-4)' }}
                          onMouseEnter={e => (e.currentTarget.style.color = 'var(--warn)')}
                          onMouseLeave={e => (e.currentTarget.style.color = poeBusy === port.name ? 'var(--warn)' : 'var(--ink-4)')}
                          disabled={poeBusy !== null}
                          onClick={(e) => { e.stopPropagation(); void powerCycle(port.name); }}
                          title="Power-cycle PoE: off for 5 seconds, then back on"
                        >
                          <Zap className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {canWrite && (
                        <button
                          className="p-1 rounded transition-colors"
                          style={{ color: 'var(--ink-4)' }}
                          onMouseEnter={e => (e.currentTarget.style.color = 'var(--accent)')}
                          onMouseLeave={e => (e.currentTarget.style.color = 'var(--ink-4)')}
                          onClick={(e) => { e.stopPropagation(); openEditPanel(port); }}
                          title="Configure"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>}

      {/* Port config modal */}
      {editingPort && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="card w-full max-w-lg mx-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
              <h3 className="font-semibold text-gray-900 dark:text-white">
                Configure {editingPort.name}
              </h3>
              <button onClick={() => setEditingPort(null)} className="text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-5">
              {editingMemberOf && (
                <BondMemberNote port={editingPort.name} bond={editingMemberOf} color={bondColor(editingMemberOf)}
                  onOpenBond={() => {
                    const b = ports.find((p) => p.name === editingMemberOf);
                    if (b) { setEditingPort(null); openEditPanel(b); }
                  }} />
              )}
              {/* Basic settings */}
              <div>
                <h4 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-3">
                  Basic
                </h4>
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="text-sm font-medium text-gray-700 dark:text-slate-300">Port Enabled</label>
                    <button
                      onClick={() => setEditForm((f) => ({ ...f, disabled: !f.disabled }))}
                      className={clsx(
                        'relative inline-flex h-6 w-11 items-center rounded-full transition-colors',
                        !editForm.disabled ? 'bg-blue-600' : 'bg-gray-300 dark:bg-slate-600'
                      )}
                    >
                      <span className={clsx(
                        'inline-block h-4 w-4 transform rounded-full bg-white transition-transform',
                        !editForm.disabled ? 'translate-x-6' : 'translate-x-1'
                      )} />
                    </button>
                  </div>

                  <div>
                    <label className="label">Description / Comment</label>
                    <input
                      className="input"
                      value={editForm.comment}
                      onChange={(e) => setEditForm((f) => ({ ...f, comment: e.target.value }))}
                      placeholder="Port description..."
                    />
                    {/* This edits the interface's comment; say so when the bridge port has its own (#290). */}
                    {editingPort?.bridgeInfo?.config_json?.comment && (
                      <p className="text-[11px] mt-1" style={{ color: 'var(--ink-4)' }}>
                        The bridge port also has a comment: <span className="mono">{editingPort.bridgeInfo.config_json.comment}</span>. This field is the interface&apos;s own comment.
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="label">MTU</label>
                    <input
                      type="number"
                      className={clsx('input', mtuError && 'border-red-400')}
                      value={editForm.mtu}
                      onChange={(e) => setEditForm((f) => ({ ...f, mtu: e.target.value }))}
                      min={576}
                      max={mtuMax ?? 65535}
                      placeholder="1500"
                    />
                    <p className={clsx('text-xs mt-1', mtuError ? 'text-red-600 dark:text-red-400' : 'text-gray-400')}>
                      {mtuError ?? `Standard: 1500 · Jumbo frames: 9000${mtuMax ? ` · up to ${mtuMax} on this port` : ''}`}
                    </p>
                  </div>
                </div>
              </div>

              {/* PoE */}
              <div>
                <h4 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-3">
                  PoE Out (Ethernet Only)
                </h4>
                <select
                  className="input"
                  value={editForm.poe_out}
                  onChange={(e) => setEditForm((f) => ({ ...f, poe_out: e.target.value as PortEditForm['poe_out'] }))}
                >
                  <option value="">— No change —</option>
                  <option value="auto-on">Auto-on (802.3af/at detection)</option>
                  <option value="forced-on">Forced-on (always supply power)</option>
                  <option value="off">Off (disabled)</option>
                </select>
                <p className="text-xs text-gray-400 mt-1">
                  Only applies to PoE-capable interfaces. Ignored if not supported.
                </p>
              </div>

              {/* Link / Physical */}
              <div>
                <h4 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-3">
                  Link Settings
                </h4>
                <div className="space-y-3">
                  {/* Auto-negotiation */}
                  <div>
                    <label className="label">Auto-Negotiation</label>
                    <select
                      className="input"
                      value={editForm.auto_negotiation === null ? '' : editForm.auto_negotiation ? 'yes' : 'no'}
                      onChange={(e) => {
                        const v = e.target.value;
                        setEditForm((f) => ({
                          ...f,
                          auto_negotiation: v === '' ? null : v === 'yes',
                          speed: v === 'yes' ? '' : f.speed,
                        }));
                      }}
                    >
                      <option value="">— No change —</option>
                      <option value="yes">Enabled</option>
                      <option value="no">Disabled (manual speed)</option>
                    </select>
                  </div>
                  {editForm.auto_negotiation === false && (
                    <div>
                      <label className="label">Speed</label>
                      <select
                        className="input"
                        value={editForm.speed}
                        onChange={(e) => setEditForm((f) => ({ ...f, speed: e.target.value }))}
                      >
                        <option value="">— Select speed —</option>
                        <option value="10Mbps">10 Mbps</option>
                        <option value="100Mbps">100 Mbps</option>
                        <option value="1Gbps">1 Gbps</option>
                        <option value="2.5Gbps">2.5 Gbps</option>
                        <option value="5Gbps">5 Gbps</option>
                        <option value="10Gbps">10 Gbps</option>
                        <option value="25Gbps">25 Gbps</option>
                        <option value="40Gbps">40 Gbps</option>
                        <option value="100Gbps">100 Gbps</option>
                      </select>
                    </div>
                  )}
                  {/* Flow Control */}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="label">TX Flow Control</label>
                      <select
                        className="input"
                        value={editForm.tx_flow_control}
                        onChange={(e) => setEditForm((f) => ({ ...f, tx_flow_control: e.target.value as PortEditForm['tx_flow_control'] }))}
                      >
                        <option value="">— No change —</option>
                        <option value="on">On</option>
                        <option value="off">Off</option>
                        <option value="auto">Auto</option>
                      </select>
                    </div>
                    <div>
                      <label className="label">RX Flow Control</label>
                      <select
                        className="input"
                        value={editForm.rx_flow_control}
                        onChange={(e) => setEditForm((f) => ({ ...f, rx_flow_control: e.target.value as PortEditForm['rx_flow_control'] }))}
                      >
                        <option value="">— No change —</option>
                        <option value="on">On</option>
                        <option value="off">Off</option>
                        <option value="auto">Auto</option>
                      </select>
                    </div>
                  </div>
                  {/* FEC Mode */}
                  <div>
                    <label className="label">FEC Mode</label>
                    <select
                      className="input"
                      value={editForm.fec_mode}
                      onChange={(e) => setEditForm((f) => ({ ...f, fec_mode: e.target.value as PortEditForm['fec_mode'] }))}
                    >
                      <option value="">— No change —</option>
                      <option value="clause-74">Clause 74 (FireCode)</option>
                      <option value="clause-91">Clause 91 (Reed-Solomon)</option>
                      <option value="off">Off</option>
                    </select>
                    <p className="text-xs text-gray-400 mt-1">Only applies to ports that support FEC.</p>
                  </div>
                </div>
              </div>

              {/* VLAN */}
              <div>
                <h4 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-3">
                  VLAN Configuration
                </h4>
                {editingMemberOf ? (
                  <p className="text-sm text-gray-500 dark:text-slate-400">
                    Set on the bond, <span className="font-mono">{editingMemberOf}</span>: a bond member doesn&apos;t take part in the bridge itself.
                  </p>
                ) : (
                  <>
                    <VlanRoleFields form={editForm} set={(fn) => setEditForm((f) => ({ ...f, ...fn(f) }))} vlans={vlans} />
                    {changeBackShown && (
                      <ChangeBackFields value={changeBack} set={setChangeBack}
                        error={changeBack.on ? revertAtError(changeBack.at) : null} />
                    )}
                  </>
                )}
              </div>

              {saveNotice && (
                <div className="flex items-start gap-2 p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg">
                  <AlertCircle className="w-4 h-4 text-amber-500 flex-shrink-0 mt-0.5" />
                  <p className="text-sm text-amber-700 dark:text-amber-300">{saveNotice}</p>
                </div>
              )}

              {saveError && (
                <div className="flex items-start gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                  <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
                  <p className="text-sm text-red-600 dark:text-red-400">{saveError}</p>
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button onClick={() => setEditingPort(null)} className="btn-secondary">Cancel</button>
                <ReviewChangesButton
                  deviceName={deviceName} disabled={isPending || !!mtuError || !!portVlanError} applyLabel="Apply"
                  onApply={() => { void handleSave(); }}
                  requests={() => {
                    const name = editingPort.name;
                    const { ifaceUpdates, vlanData } = portSavePlan();
                    return [
                      () => devicesApi.updateInterface(deviceId, name, ifaceUpdates),
                      ...(vlanData ? [() => devicesApi.configurePortVlan(deviceId, name, vlanData)] : []),
                    ];
                  }}
                />
                <button
                  onClick={() => { void handleSave(); }}
                  disabled={isPending || !!mtuError || !!portVlanError}
                  className="btn-primary flex items-center gap-2"
                >
                  {isPending ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <Check className="w-4 h-4" />
                  )}
                  Apply
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create Trunk modal */}
      {showCreateTrunkModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="card w-full max-w-md mx-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
              <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                <Link2 className="w-4 h-4 text-amber-500" />
                Create Trunk / Bond
              </h3>
              <button onClick={() => setShowCreateTrunkModal(false)} className="text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div>
                <label className="label">Bond Interface Name</label>
                <input
                  className="input font-mono"
                  value={createTrunkForm.name}
                  onChange={(e) => setCreateTrunkForm(f => ({ ...f, name: e.target.value }))}
                  placeholder="bond1"
                />
              </div>

              <div>
                <label className="label">Member Ports</label>
                <div className="flex flex-wrap gap-1.5 p-2 bg-gray-50 dark:bg-slate-800 rounded-lg border border-gray-200 dark:border-slate-600">
                  {Array.from(selectedPorts).map(n => (
                    <span key={n} className="px-2 py-0.5 bg-amber-100 dark:bg-amber-900/30 text-amber-800 dark:text-amber-300 text-xs font-mono rounded">
                      {n}
                    </span>
                  ))}
                </div>
              </div>

              <div>
                <label className="label">Mode</label>
                <select
                  className="input"
                  value={createTrunkForm.mode}
                  onChange={(e) => setCreateTrunkForm(f => ({ ...f, mode: e.target.value as CreateTrunkForm['mode'] }))}
                >
                  <option value="802.3ad">802.3ad — LACP (dynamic link aggregation)</option>
                  <option value="balance-xor">balance-xor — Static LAG (XOR hash)</option>
                  <option value="active-backup">active-backup — Failover</option>
                </select>
              </div>

              {(createTrunkForm.mode === '802.3ad' || createTrunkForm.mode === 'balance-xor') && (
                <div>
                  <label className="label">Transmit Hash Policy</label>
                  <select
                    className="input"
                    value={createTrunkForm.transmit_hash_policy}
                    onChange={(e) => setCreateTrunkForm(f => ({ ...f, transmit_hash_policy: e.target.value as CreateTrunkForm['transmit_hash_policy'] }))}
                  >
                    <option value="">— Default (layer2) —</option>
                    <option value="layer2">layer2 (MAC-based)</option>
                    <option value="layer2+3">layer2+3 (MAC + IP)</option>
                    <option value="layer3+4">layer3+4 (IP + port)</option>
                  </select>
                </div>
              )}

              {createTrunkForm.mode === '802.3ad' && (
                <div>
                  <label className="label">LACP Rate</label>
                  <select
                    className="input"
                    value={createTrunkForm.lacp_rate}
                    onChange={(e) => setCreateTrunkForm(f => ({ ...f, lacp_rate: e.target.value as 'slow' | 'fast' }))}
                  >
                    <option value="slow">Slow (30s interval)</option>
                    <option value="fast">Fast (1s interval)</option>
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Min Links</label>
                  <input
                    type="number"
                    className="input"
                    value={createTrunkForm.min_links}
                    onChange={(e) => setCreateTrunkForm(f => ({ ...f, min_links: e.target.value }))}
                    placeholder="1"
                    min={1}
                  />
                  <p className="text-xs text-gray-400 mt-1">Min active members required</p>
                </div>
                <div>
                  <label className="label">MTU (optional)</label>
                  <input
                    type="number"
                    className="input"
                    value={createTrunkForm.mtu}
                    onChange={(e) => setCreateTrunkForm(f => ({ ...f, mtu: e.target.value }))}
                    placeholder="1500"
                    min={576}
                    max={9216}
                  />
                </div>
              </div>

              <BondVlanSection
                bridge={createBridge} form={bondVlanForm} setForm={setBondVlanForm} vlans={vlans}
                creating
              />

              {bondError && (
                <div className="flex items-start gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                  <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
                  <p className="text-sm text-red-600 dark:text-red-400">{bondError}</p>
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button onClick={() => setShowCreateTrunkModal(false)} className="btn-secondary">Cancel</button>
                <button
                  disabled={createBondMutation.isPending || bondVlanMutation.isPending || !createTrunkForm.name || !!vlanRoleError(bondVlanForm)}
                  className="btn-primary flex items-center gap-2"
                  onClick={() => { void createBond(); }}
                >
                  {createBondMutation.isPending || bondVlanMutation.isPending ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                  {bondCreated ? 'Apply VLAN settings' : 'Create Bond'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bond edit modal */}
      {editingBond && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="card w-full max-w-md mx-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
              <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                <Link2 className="w-4 h-4 text-amber-500" />
                Edit Bond: <span className="font-mono ml-1">{editingBond.name}</span>
              </h3>
              <button onClick={() => setEditingBond(null)} className="text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div>
                <label className="label">Member Ports</label>
                <div className="space-y-1.5">
                  {bondEditForm.members.map(m => (
                    <div key={m} className="flex items-center justify-between px-3 py-1.5 bg-gray-50 dark:bg-slate-800 rounded border border-gray-200 dark:border-slate-600">
                      <span className="font-mono text-sm text-gray-900 dark:text-white">{m}</span>
                      <button
                        onClick={() => setBondEditForm(f => ({ ...f, members: f.members.filter(x => x !== m) }))}
                        className="text-red-400 hover:text-red-600 p-0.5"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  {bondEditForm.members.length === 0 && (
                    <p className="text-sm text-gray-400 italic">No members — bond will be empty</p>
                  )}
                </div>
                {(() => {
                  const available = physicalPorts.filter(p =>
                    !bondEditForm.members.includes(p.name) &&
                    (!bondMemberMap.has(p.name) || bondMemberMap.get(p.name) === editingBond.name)
                  );
                  if (available.length === 0) return null;
                  return (
                    <div className="mt-2">
                      <select
                        className="input"
                        value=""
                        onChange={(e) => {
                          if (e.target.value) {
                            setBondEditForm(f => ({ ...f, members: [...f.members, e.target.value] }));
                          }
                        }}
                      >
                        <option value="">+ Add port…</option>
                        {available.map(p => (
                          <option key={p.name} value={p.name}>{p.name}</option>
                        ))}
                      </select>
                    </div>
                  );
                })()}
              </div>

              <div>
                <label className="label">Mode</label>
                <select
                  className="input"
                  value={bondEditForm.mode}
                  onChange={(e) => setBondEditForm(f => ({ ...f, mode: e.target.value as BondEditForm['mode'] }))}
                >
                  <option value="802.3ad">802.3ad — LACP</option>
                  <option value="balance-xor">balance-xor — Static LAG</option>
                  <option value="active-backup">active-backup — Failover</option>
                </select>
              </div>

              {(bondEditForm.mode === '802.3ad' || bondEditForm.mode === 'balance-xor') && (
                <div>
                  <label className="label">Transmit Hash Policy</label>
                  <select
                    className="input"
                    value={bondEditForm.transmit_hash_policy}
                    onChange={(e) => setBondEditForm(f => ({ ...f, transmit_hash_policy: e.target.value as BondEditForm['transmit_hash_policy'] }))}
                  >
                    <option value="">— Default (layer2) —</option>
                    <option value="layer2">layer2</option>
                    <option value="layer2+3">layer2+3</option>
                    <option value="layer3+4">layer3+4</option>
                  </select>
                </div>
              )}

              {bondEditForm.mode === '802.3ad' && (
                <div>
                  <label className="label">LACP Rate</label>
                  <select
                    className="input"
                    value={bondEditForm.lacp_rate}
                    onChange={(e) => setBondEditForm(f => ({ ...f, lacp_rate: e.target.value as 'slow' | 'fast' }))}
                  >
                    <option value="slow">Slow (30s)</option>
                    <option value="fast">Fast (1s)</option>
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Min Links</label>
                  <input
                    type="number"
                    className="input"
                    value={bondEditForm.min_links}
                    onChange={(e) => setBondEditForm(f => ({ ...f, min_links: e.target.value }))}
                    placeholder="1"
                    min={1}
                  />
                </div>
                <div>
                  <label className="label">MTU (optional)</label>
                  <input
                    type="number"
                    className="input"
                    value={bondEditForm.mtu}
                    onChange={(e) => setBondEditForm(f => ({ ...f, mtu: e.target.value }))}
                    placeholder="1500"
                    min={576}
                    max={9216}
                  />
                </div>
              </div>

              <BondVlanSection
                bridge={editingBond.bridgeInfo?.bridge ?? null} form={bondVlanForm} setForm={setBondVlanForm} vlans={vlans}
              />

              {bondError && (
                <div className="flex items-start gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                  <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
                  <p className="text-sm text-red-600 dark:text-red-400">{bondError}</p>
                </div>
              )}

              <div className="flex items-center justify-between pt-2">
                <button
                  disabled={deleteBondMutation.isPending}
                  className="btn-danger flex items-center gap-2 text-sm"
                  onClick={() => setConfirmDestroyBond(editingBond.name)}
                >
                  {deleteBondMutation.isPending ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                  Destroy Bond
                </button>
                <div className="flex items-center gap-3">
                  <button onClick={() => setEditingBond(null)} className="btn-secondary">Cancel</button>
                  <button
                    disabled={updateBondMutation.isPending || bondVlanMutation.isPending || !!vlanRoleError(bondVlanForm)}
                    className="btn-primary flex items-center gap-2"
                    onClick={() => { void saveBond(); }}
                  >
                    {updateBondMutation.isPending || bondVlanMutation.isPending ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                    Save
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bridge config modal */}
      {editingBridge && (() => {
        const vlanFiltering =
          editingBridge.config_json?.['vlan-filtering'] === 'true' ||
          editingBridge.config_json?.['vlan-filtering'] === 'yes';
        const isPending = setBridgeVlanFilteringMutation.isPending;
        const members = ports.filter((p) => bridgeOf(p) === editingBridge.name);

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
            <div className="card w-full max-w-md mx-4">
              <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
                <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                  <Network className="w-4 h-4 text-blue-500" />
                  Configure {editingBridge.name}
                </h3>
                <button onClick={() => setEditingBridge(null)} className="text-gray-400 hover:text-gray-600">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-5 space-y-5">
                <div>
                  <h4 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-3">
                    Bridge Settings
                  </h4>
                  <div className="flex items-start justify-between gap-4 p-4 rounded-lg bg-gray-50 dark:bg-slate-800/50 border border-gray-200 dark:border-slate-700">
                    <div className="flex-1">
                      <p className="text-sm font-medium text-gray-900 dark:text-white">VLAN Filtering</p>
                      <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
                        Enables VLAN-aware switching on this bridge. Required for tagged/untagged VLAN rules to be enforced on member ports.
                      </p>
                      {!vlanFiltering && (
                        <p className="text-xs text-amber-600 dark:text-amber-400 mt-2 font-medium">
                          ⚠ Currently disabled — VLAN tag rules on member ports are not enforced.
                        </p>
                      )}
                    </div>
                    <button
                      onClick={() => {
                        if (!isPending) {
                          setBridgeVlanFilteringMutation.mutate({
                            name: editingBridge.name,
                            enabled: !vlanFiltering,
                          });
                        }
                      }}
                      disabled={isPending}
                      className={clsx(
                        'relative inline-flex h-6 w-11 items-center rounded-full transition-colors flex-shrink-0 mt-1',
                        vlanFiltering ? 'bg-blue-600' : 'bg-gray-300 dark:bg-slate-600',
                        isPending && 'opacity-60 cursor-not-allowed'
                      )}
                    >
                      <span className={clsx(
                        'inline-block h-4 w-4 transform rounded-full bg-white transition-transform',
                        vlanFiltering ? 'translate-x-6' : 'translate-x-1'
                      )} />
                    </button>
                  </div>
                </div>

                <div>
                  <h4 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-2">
                    Ports
                  </h4>
                  {members.length ? (
                    <div className="flex flex-wrap gap-1.5">
                      {members.map((p) => (
                        <span key={p.name} className="mono text-[11px] px-2 py-[3px] rounded border border-gray-200 dark:border-slate-700 text-gray-700 dark:text-slate-200"
                          title={hwOffloaded(p) ? 'Hardware offloaded' : 'Switched by the CPU'}>
                          {p.name}{hwOffloaded(p) ? '' : ' · CPU'}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-gray-500 dark:text-slate-400">No ports. Select ports on the faceplate and use Move to bridge.</p>
                  )}
                </div>

                {bridgeError && (
                  <div className="flex items-start gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                    <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
                    <p className="text-sm text-red-600 dark:text-red-400">{bridgeError}</p>
                  </div>
                )}

                <div className="flex items-center justify-between pt-1">
                  {canWrite ? (
                    <button
                      onClick={() => { setBridgeError(''); setConfirmDeleteBridge(editingBridge.name); }}
                      disabled={members.length > 0 || deleteBridgeMutation.isPending}
                      title={members.length > 0 ? 'Move its ports out first' : undefined}
                      className="btn-secondary text-red-600 dark:text-red-400 flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Delete bridge
                    </button>
                  ) : <span />}
                  <button onClick={() => setEditingBridge(null)} className="btn-secondary">
                    Close
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Move ports to a bridge (#258) */}
      {moveOpen && (() => {
        const moving = Array.from(selectedPorts).map((n) => ports.find((p) => p.name === n)).filter((p): p is SwitchPort => !!p);
        const creating = moveTarget === NEW_BRIDGE;
        const target = moveTarget === NO_BRIDGE ? null : creating ? newBridgeName.trim() : moveTarget;
        // A prediction from what RouterOS reports now; the result is read back after.
        const offloadedElsewhere = [...new Set(ports.filter((p) => hwOffloaded(p) && bridgeOf(p) && bridgeOf(p) !== target).map((p) => bridgeOf(p)!))];
        const targetOffloaded = !creating && !!target && ports.some((p) => bridgeOf(p) === target && hwOffloaded(p));
        // Switch chips hardware-switch one bridge. MikroTik documents CRS1xx/2xx
        // as able to do several, but a CRS112 on 7.24.5 didn't (#258).
        const hwWarn = !!target && !targetOffloaded && offloadedElsewhere.length > 0;
        const payload = {
          ports: moving.map((p) => p.name),
          bridge: target,
          ...(creating ? { create_bridge: true } : {}),
        };
        const canSubmit = moving.length > 0 && moveTarget !== '' && (!creating || target !== '');
        const pending = moveBridgeMutation.isPending;
        const submit = (confirmAddresses = false) => {
          setMoveError('');
          moveBridgeMutation.mutate({ ...payload, ...(confirmAddresses ? { confirm_addresses: true } : {}) });
        };
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
            <div className="card w-full max-w-md mx-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-slate-700">
                <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                  <Network className="w-4 h-4 text-blue-500" />
                  Move to Bridge
                </h3>
                <button onClick={() => setMoveOpen(false)} className="text-gray-400 hover:text-gray-600">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="p-5 space-y-4">
                <div>
                  <div className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-2">Ports</div>
                  <div className="flex flex-wrap gap-1.5">
                    {moving.map((p) => (
                      <span key={p.name} className="mono text-[11px] px-2 py-[3px] rounded border border-gray-200 dark:border-slate-700 text-gray-700 dark:text-slate-200">
                        {p.name}<span className="text-gray-400 dark:text-slate-500"> · {bridgeOf(p) ?? 'no bridge'}</span>
                      </span>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="label">Move to</label>
                  <select className="input" value={moveTarget} onChange={(e) => { setMoveTarget(e.target.value); setAddressWarning(null); setMoveError(''); }}>
                    {bridgePorts.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
                    <option value={NEW_BRIDGE}>New bridge…</option>
                    <option value={NO_BRIDGE}>No bridge (take them out)</option>
                  </select>
                </div>
                {creating && (
                  <div>
                    <label className="label">New bridge name</label>
                    <input className="input" value={newBridgeName} maxLength={32} placeholder="bridge-iot"
                      onChange={(e) => setNewBridgeName(e.target.value)} />
                    <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-1">Created with RSTP and VLAN filtering off.</p>
                  </div>
                )}
                {moveTarget === NO_BRIDGE && (
                  <p className="text-xs text-gray-600 dark:text-slate-300">
                    Out of every bridge, a port stops switching with the others. That’s what you want for a routed port with an address of its own, such as a WAN port.
                  </p>
                )}
                {hwWarn && (
                  <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-300 dark:border-amber-700">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
                    <p className="text-xs text-amber-800 dark:text-amber-300">
                      The switch chip on this device hardware-switches one bridge, and that’s {offloadedElsewhere.join(', ')}.
                      Ports in {target || 'the new bridge'} will most likely be switched by the CPU: slower, with CPU load rising with traffic.
                      To keep networks apart on one switch chip, VLANs on a single bridge keep hardware switching.
                    </p>
                  </div>
                )}
                {addressWarning && (
                  <div className="p-3 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 space-y-2">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
                      <div className="text-xs text-red-700 dark:text-red-300">
                        {addressWarning.map((w) => <div key={w}>{w}.</div>)}
                        <div className="mt-1">An address on a port stops working once the port is in a bridge. On a router this is how a WAN port ends up cut off.</div>
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <button className="btn-danger text-xs" disabled={pending} onClick={() => submit(true)}>Move anyway</button>
                    </div>
                  </div>
                )}
                {moveError && (
                  <div className="flex items-start gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                    <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
                    <p className="text-sm text-red-600 dark:text-red-400">{moveError}</p>
                  </div>
                )}
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button onClick={() => setMoveOpen(false)} className="btn-secondary">Cancel</button>
                  <ReviewChangesButton
                    deviceName={deviceName} disabled={pending || !canSubmit} applyLabel="Move"
                    onApply={() => submit()}
                    request={() => devicesApi.moveBridgePorts(deviceId, { ...payload, confirm_addresses: true })}
                  />
                  <button className="btn-primary flex items-center gap-2" disabled={pending || !canSubmit || !!addressWarning} onClick={() => submit()}>
                    {pending ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                    Move
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {confirmDeleteBridge && (
        <ChangeGuardDialog
          deviceId={deviceId}
          title="Delete bridge?"
          description={`Bridge "${confirmDeleteBridge}" will be removed. It has no ports, addresses, VLAN interfaces or DHCP server.`}
          reason="Only an empty bridge can be deleted here, so nothing that forwards traffic goes with it."
          confirmLabel="Delete bridge"
          pending={deleteBridgeMutation.isPending}
          onConfirm={() => deleteBridgeMutation.mutate({ name: confirmDeleteBridge })}
          onCancel={() => setConfirmDeleteBridge(null)}
        />
      )}

      {confirmDestroyBond && (
        <ChangeGuardDialog
          deviceId={deviceId}
          title="Destroy bond?"
          description={`Bond "${confirmDestroyBond}" will be removed and its member ports released as individual interfaces.`}
          reason={
            'If this bond carries the link this device is managed over, removing it can take the '
            + 'device offline — even if the bond itself looks unused.'
          }
          confirmLabel="Destroy bond"
          pending={deleteBondMutation.isPending}
          onConfirm={() => deleteBondMutation.mutate({ name: confirmDestroyBond })}
          onCancel={() => setConfirmDestroyBond(null)}
        />
      )}

      {lockout && (
        <LockoutVerdictDialog
          deviceId={deviceId}
          verdict={lockout.verdict}
          confirmPhrase={deviceName || 'confirm'}
          pending={
            updateVlanMutation.isPending || createBondMutation.isPending
            || deleteBondMutation.isPending || setBridgeVlanFilteringMutation.isPending
            || moveBridgeMutation.isPending || deleteBridgeMutation.isPending
          }
          onConfirm={lockout.retry}
          onCancel={() => setLockout(null)}
        />
      )}

      {guardNotice && (
        <div
          className={clsx(
            'fixed bottom-4 right-4 z-[70] max-w-md rounded-lg border p-3 text-sm shadow-lg',
            guardNotice.tone === 'ok'
              ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800 text-green-700 dark:text-green-400'
              : 'bg-amber-50 dark:bg-amber-900/20 border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300'
          )}
        >
          <div className="flex items-start gap-2">
            {guardNotice.tone === 'ok'
              ? <ShieldCheck className="w-4 h-4 flex-shrink-0 mt-0.5" />
              : <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />}
            <span>{guardNotice.text}</span>
            <button onClick={() => setGuardNotice(null)} className="ml-2 opacity-60 hover:opacity-100">✕</button>
          </div>
        </div>
      )}
      {tagPorts && <PortTagsModal deviceId={deviceId} ports={tagPorts} onClose={() => setTagPorts(null)} />}
    </div>
    </PortColorContext.Provider>
  );
}
