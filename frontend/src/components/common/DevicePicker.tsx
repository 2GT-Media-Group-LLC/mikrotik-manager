import { useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { sitesApi } from '../../services/api';
import { filterDevices, type PickerDevice } from '../../utils/devicePicker';
import SearchPicker from './SearchPicker';

interface Props<T extends PickerDevice> {
  devices: T[];
  value: number | null;
  onChange: (id: number | null, device: T | null) => void;
  /** Shown on the button when nothing is chosen. */
  placeholder?: string;
  /**
   * Offer "nothing" as a choice with this label (e.g. "All devices"), at the
   * top of the list; without it, the choice can't be cleared.
   */
  emptyLabel?: string;
  /** Extra words after a device's name, e.g. its type. */
  describe?: (d: T) => string | null | undefined;
  /** Devices listed but not selectable, with the reason shown. */
  unavailable?: (d: T) => string | null | undefined;
  /** Width and layout classes for the button (it fills its container by default). */
  className?: string;
  disabled?: boolean;
  /** 'filter': the small style of a filter bar (FilterSelect), name only. */
  variant?: 'input' | 'filter';
  id?: string;
  'aria-label'?: string;
  title?: string;
  /**
   * Choose the device when the list holds only one (#464), for a page that
   * shows nothing until a device is picked. Not for filters ("All devices").
   */
  pickOnly?: boolean;
}

/**
 * A device drop-down you can type into (#304): filter by name, address, site,
 * model or identity. Used wherever a list of devices is chosen from, so a
 * large fleet doesn't mean scrolling through hundreds of names.
 */
export default function DevicePicker<T extends PickerDevice>({
  devices, value, onChange, placeholder = 'Choose a device', emptyLabel, describe, unavailable,
  className, disabled, variant = 'input', id, 'aria-label': ariaLabel, title, pickOnly,
}: Props<T>) {
  const compact = variant === 'filter';

  // Site names, where the rows only carry site_id. Shared with the rest of the
  // app's ['sites'] query, so usually already loaded.
  const needSites = devices.some((d) => d.site_id != null && !d.site_name);
  const { data: sites } = useQuery({
    queryKey: ['sites'], queryFn: () => sitesApi.list().then((r) => r.data),
    staleTime: 300_000, enabled: needSites,
  });
  const rows = useMemo(() => {
    if (!needSites || !sites) return devices;
    const names = new Map(sites.map((s) => [s.id, s.name]));
    return devices.map((d) => (d.site_name || d.site_id == null ? d : { ...d, site_name: names.get(d.site_id) ?? null }));
  }, [devices, sites, needSites]);
  const manySites = useMemo(() => new Set(rows.map((d) => d.site_name ?? '')).size > 1, [rows]);

  const selected = value == null ? null : rows.find((d) => d.id === value) ?? null;

  // A site or group with one device: there's nothing to choose, so choose it.
  // Also replaces a choice from another site that this list doesn't have.
  const only = pickOnly && !disabled && devices.length === 1 && !unavailable?.(devices[0]) ? devices[0] : null;
  useEffect(() => {
    if (only && value !== only.id) onChange(only.id, only);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [only?.id, value]);

  const label = (d: T) => {
    const extra = describe?.(d);
    const off = d.status && d.status !== 'online' ? d.status : null;
    return { main: d.name.trim(), sub: [d.ip_address, manySites ? d.site_name : null, extra, off].filter(Boolean).join(' · ') };
  };

  return (
    <SearchPicker
      rows={rows} keyOf={(d) => d.id} filter={filterDevices} label={label} unavailable={unavailable} emptyLabel={emptyLabel}
      isSelected={(d) => (d ? d.id : null) === value} onChoose={(d) => onChange(d ? d.id : null, d)}
      searchPlaceholder="Name, address, site or model" searchLabel="Search devices" noun="device"
      variant={variant} className={className} disabled={disabled} id={id} aria-label={ariaLabel} title={title}
    >
      <span className="flex-1 truncate" style={{
        color: compact ? (selected ? 'var(--ink)' : 'var(--ink-3)')
          : selected || (value == null && emptyLabel) ? 'var(--ink)' : 'var(--ink-4)',
      }}>
        {selected ? (
          <>
            {selected.name.trim()}
            {!compact && selected.ip_address && <span style={{ color: 'var(--ink-4)' }}> ({selected.ip_address})</span>}
          </>
        ) : value == null && emptyLabel ? emptyLabel : placeholder}
      </span>
    </SearchPicker>
  );
}
