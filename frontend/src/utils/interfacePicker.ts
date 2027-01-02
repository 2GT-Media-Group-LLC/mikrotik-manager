import { filterRows } from './searchPicker';

/** An interface as the picker lists it (#748). */
export interface PickerInterface {
  name: string;
  type?: string | null;
  comment?: string | null;
  disabled?: boolean;
  bridge_port?: boolean;
  addresses?: string[];
}

/**
 * One client's PPPoE session: RouterOS adds an interface `<pppoe-user>` for as
 * long as it is connected, so a concentrator has thousands. The router's own
 * PPPoE client (pppoe-out1) isn't one.
 */
export const isPppoeSession = (name: string): boolean => name.startsWith('<pppoe-') && name.endsWith('>');

/** The interfaces to list, and the PPPoE sessions left out of them. */
export function splitSessions<T extends { name: string }>(interfaces: T[]): { listed: T[]; sessions: T[] } {
  const listed: T[] = [];
  const sessions: T[] = [];
  for (const i of interfaces) (isPppoeSession(i.name) ? sessions : listed).push(i);
  return { listed, sessions };
}

/** The interface a tool starts with: the first that isn't someone's session. */
export const firstInterface = (interfaces: { name: string }[]): string => interfaces.find((i) => !isPppoeSession(i.name))?.name ?? '';

/** What the picker shows after the name: what it is, its addresses, and why it may not do what you want. */
export function interfaceDetail(i: PickerInterface): string {
  return [
    i.addresses?.length ? i.addresses.join(', ') : null,
    i.comment || null,
    i.bridge_port ? 'bridge port' : null,
    i.disabled ? 'disabled' : null,
  ].filter(Boolean).join(' · ');
}

const haystack = (i: PickerInterface) => [i.name, i.type, i.comment, ...(i.addresses ?? [])].filter(Boolean).join(' ').toLowerCase();

/** The interfaces matching every word typed, by name, type, comment or address. */
export function filterInterfaces<T extends PickerInterface>(interfaces: T[], text: string): T[] {
  return filterRows(interfaces, text, (i) => i.name, haystack);
}

/** "3,214 PPPoE sessions", or null when there are none. */
export function sessionCount(n: number): string | null {
  return n > 0 ? `${n.toLocaleString()} PPPoE session${n === 1 ? '' : 's'}` : null;
}
