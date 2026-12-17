import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { bridgeColorsApi, vlanColorsApi } from '../../services/api';
import { changeErrorText } from '../../utils/changeError';
import { defaultVlanColor, toHex } from '../../utils/portVlanColors';
import { defaultBridgeColor } from './portColorStrip';

/**
 * One entry in the Port colors legend whose color can be picked: a VLAN
 * (#590) or a bridge (#642). With write access its swatch is a color picker:
 * the color picked is the entry's on every device, and the × puts back the one
 * worked out for it. Kept in the manager only.
 */
function LegendColorSwatch({ label, children, color, picked, canWrite, queryKey, save: saveColor, reset: resetColor }: {
  /** "VLAN 20 Cameras", "bridge bridge1": for hover text and screen readers. */
  label: string;
  children: ReactNode;
  color: string;
  picked?: string;
  canWrite: boolean;
  queryKey: string;
  save: (color: string) => Promise<unknown>;
  reset: () => Promise<unknown>;
}) {
  const queryClient = useQueryClient();
  // The color while the picker is open, so the swatch follows it at once.
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const done = () => queryClient.invalidateQueries({ queryKey: [queryKey] }).then(() => setDraft(null));
  const save = useMutation({ mutationFn: saveColor, onSettled: done });
  const reset = useMutation({ mutationFn: resetColor, onSettled: done });
  const error = save.error ?? reset.error;

  // A picker sends a color for every step of a drag: save the last one.
  const pick = (c: string) => {
    setDraft(c);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => save.mutate(c), 400);
  };

  const shown = draft ?? picked ?? color;
  const bar = <span style={{ width: 12, height: 4, borderRadius: 2, background: shown, boxShadow: `0 0 5px ${shown}`, flexShrink: 0 }} />;
  return (
    <span className="mono text-[11px]" style={{ display: 'flex', alignItems: 'center', gap: 5, color: 'var(--ink-3)' }}>
      {canWrite ? (
        <label title={`Change ${label}'s color, on every device`} style={{ position: 'relative', display: 'flex', alignItems: 'center', cursor: 'pointer', padding: '3px 0' }}>
          {bar}
          <input type="color" aria-label={`Color of ${label}`} value={toHex(shown)} onChange={(e) => pick(e.target.value)}
            style={{ position: 'absolute', width: 1, height: 1, opacity: 0, pointerEvents: 'none' }} />
        </label>
      ) : bar}
      {children}
      {canWrite && picked && (
        <button type="button" onClick={() => reset.mutate()} disabled={reset.isPending}
          title={`Put back ${label}'s own color`} aria-label={`Put back ${label}'s own color`}
          style={{ display: 'flex', padding: 0, border: 0, background: 'transparent', color: 'var(--ink-4)', cursor: 'pointer' }}>
          <X className="w-3 h-3" />
        </button>
      )}
      {error && <span role="alert" style={{ color: 'var(--bad)' }}>{changeErrorText(error, 'The color was not saved.')}</span>}
    </span>
  );
}

/** A VLAN in the legend (#590). */
export function VlanColorSwatch({ vlan, name, picked, canWrite }: {
  vlan: number;
  name?: string;
  picked?: string;
  canWrite: boolean;
}) {
  return (
    <LegendColorSwatch label={`VLAN ${vlan}${name ? ` ${name}` : ''}`} color={defaultVlanColor(vlan)} picked={picked}
      canWrite={canWrite} queryKey="vlan-colors"
      save={(c) => vlanColorsApi.set(vlan, c)} reset={() => vlanColorsApi.reset(vlan)}>
      {vlan}{name ? <span style={{ color: 'var(--ink-4)' }}>{name}</span> : null}
    </LegendColorSwatch>
  );
}

/** A bridge in the legend (#642): its color is picked by name, so for every device's bridge of that name. */
export function BridgeColorSwatch({ name, picked, canWrite }: {
  name: string;
  picked?: string;
  canWrite: boolean;
}) {
  return (
    <LegendColorSwatch label={`bridge ${name}`} color={defaultBridgeColor(name)} picked={picked}
      canWrite={canWrite} queryKey="bridge-colors"
      save={(c) => bridgeColorsApi.set(name, c)} reset={() => bridgeColorsApi.reset(name)}>
      {name}
    </LegendColorSwatch>
  );
}
