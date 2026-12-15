import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { vlanColorsApi } from '../../services/api';
import { changeErrorText } from '../../utils/changeError';
import { defaultVlanColor, toHex } from '../../utils/portVlanColors';

/**
 * One VLAN in the Port colors legend (#590). With write access its swatch is
 * a color picker: the color picked is the VLAN's on every device, and the ×
 * puts back the one worked out from its ID. Kept in the manager only.
 */
export default function VlanColorSwatch({ vlan, name, picked, canWrite }: {
  vlan: number;
  name?: string;
  picked?: string;
  canWrite: boolean;
}) {
  const queryClient = useQueryClient();
  const color = picked ?? defaultVlanColor(vlan);
  // The color while the picker is open, so the swatch follows it at once.
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const done = () => queryClient.invalidateQueries({ queryKey: ['vlan-colors'] }).then(() => setDraft(null));
  const save = useMutation({ mutationFn: (c: string) => vlanColorsApi.set(vlan, c), onSettled: done });
  const reset = useMutation({ mutationFn: () => vlanColorsApi.reset(vlan), onSettled: done });
  const error = save.error ?? reset.error;

  // A picker sends a color for every step of a drag: save the last one.
  const pick = (c: string) => {
    setDraft(c);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => save.mutate(c), 400);
  };

  const shown = draft ?? color;
  const bar = <span style={{ width: 12, height: 4, borderRadius: 2, background: shown, flexShrink: 0 }} />;
  const label = `VLAN ${vlan}${name ? ` ${name}` : ''}`;
  return (
    <span className="mono text-[11px]" style={{ display: 'flex', alignItems: 'center', gap: 5, color: 'var(--ink-3)' }}>
      {canWrite ? (
        <label title={`Change ${label}'s color, on every device`} style={{ position: 'relative', display: 'flex', alignItems: 'center', cursor: 'pointer', padding: '3px 0' }}>
          {bar}
          <input type="color" aria-label={`Color of ${label}`} value={toHex(shown)} onChange={(e) => pick(e.target.value)}
            style={{ position: 'absolute', width: 1, height: 1, opacity: 0, pointerEvents: 'none' }} />
        </label>
      ) : bar}
      {vlan}{name ? <span style={{ color: 'var(--ink-4)' }}>{name}</span> : null}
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
