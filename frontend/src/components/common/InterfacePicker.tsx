import { useCallback, useMemo } from 'react';
import SearchPicker from './SearchPicker';
import { filterInterfaces, interfaceDetail, sessionCount, splitSessions, type PickerInterface } from '../../utils/interfacePicker';

interface Shared {
  interfaces: PickerInterface[];
  className?: string;
  disabled?: boolean;
  'aria-label'?: string;
}
interface One extends Shared {
  value: string;
  onChange: (name: string) => void;
  /** Shown when nothing is chosen. */
  placeholder?: string;
  /** Offer "nothing" as a choice with this label, such as "Any interface". */
  emptyLabel?: string;
}
interface Several extends Shared {
  /** The interfaces chosen; they stay in the list, marked, to take off again. */
  values: string[];
  onToggle: (name: string) => void;
  /** What the button says, after its plus. */
  addLabel: string;
  /** Said after how many PPPoE sessions were left out. */
  sessionHint?: string;
}

const keyOf = (i: PickerInterface) => i.name;
const labelOf = (i: PickerInterface) => ({ main: i.name, sub: interfaceDetail(i) });

/**
 * An interface drop-down you can type into (#748), for one or for several.
 * PPPoE sessions aren't listed, only counted: a concentrator has thousands.
 * Choosing one, such as a subscriber to watch with Torch, still works by
 * typing its name; several are for a lasting choice, such as a zone, which a
 * session gone at the next disconnect isn't.
 */
export default function InterfacePicker(props: One | Several) {
  const { interfaces, className, disabled, 'aria-label': ariaLabel } = props;
  const { listed, sessions } = useMemo(() => splitSessions(interfaces), [interfaces]);
  const several = 'values' in props;
  const filter = useCallback((rows: PickerInterface[], text: string) =>
    filterInterfaces(!several && text.trim() ? [...rows, ...sessions] : rows, text), [several, sessions]);
  const count = sessionCount(sessions.length);
  const common = {
    rows: listed, keyOf, label: labelOf, filter, className, disabled, 'aria-label': ariaLabel,
    searchPlaceholder: interfaces.some((i) => i.addresses) ? 'Name, address or comment' : 'Name or comment', searchLabel: 'Search interfaces', noun: 'interface',
  };
  if (several) {
    const chosen = new Set(props.values);
    return (
      <SearchPicker {...common} multiple variant="add" isSelected={(i) => i !== null && chosen.has(i.name)}
        onChoose={(i) => i && props.onToggle(i.name)} note={count && `${count} left out. ${props.sessionHint ?? ''}`}>
        {props.addLabel}
      </SearchPicker>
    );
  }
  const { value, onChange, placeholder = 'Select interface…', emptyLabel } = props;
  return (
    <SearchPicker {...common} emptyLabel={emptyLabel} isSelected={(i) => (i?.name ?? '') === value}
      onChoose={(i) => onChange(i?.name ?? '')} note={count && `${count} not listed. Type a name to find one.`}>
      <span className="flex-1 truncate" title={value || undefined} style={{ color: value || emptyLabel ? 'var(--ink)' : 'var(--ink-4)' }}>{value || emptyLabel || placeholder}</span>
    </SearchPicker>
  );
}
