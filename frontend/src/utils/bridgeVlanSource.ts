import type { Vlan } from '../types';

/**
 * What added a bridge VLAN that RouterOS made itself (#579). RouterOS marks a
 * dynamic `/interface/bridge/vlan` row with a comment such as "added by mvrp"
 * or "added by pvid", which WinBox shows. Null when the VLAN has a static row.
 */
export interface DynamicVlanSource {
  /** Short name of what added it: "MVRP", "PVID", or "RouterOS" when it doesn't say. */
  label: string;
  /** Every row of the VLAN is dynamic, so it disappears when its cause goes. */
  only: boolean;
}

const isTrue = (v?: string) => v === 'true' || v === 'yes';

export function dynamicVlanSource(vlan: Pick<Vlan, 'config_json'>): DynamicVlanSource | null {
  const c = vlan.config_json;
  const rows = Array.isArray(c) ? c : c ? [c] : [];
  const dynamic = rows.filter((r) => isTrue(r.dynamic));
  if (!dynamic.length) return null;
  const causes = [...new Set(dynamic.map((r) => /^added by\s+(\S+)/i.exec(r.comment ?? '')?.[1]?.toUpperCase() ?? 'RouterOS'))];
  return { label: causes.join(', '), only: dynamic.length === rows.length };
}
