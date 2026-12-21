/**
 * The SNMP form's on/off switch (#667). It shows the chosen devices' state, so
 * "Apply to all" with one device chosen looked like it would turn SNMP on
 * everywhere, but sent nothing for it. Untouched, it's sent as shown only when
 * some of the devices it goes to don't match it, and the confirmation says so.
 */
export function switchToSend(shown: boolean | undefined, targets: { enabled?: boolean | null }[]): boolean | undefined {
  if (shown === undefined) return undefined;
  return targets.some((t) => t.enabled != null && t.enabled !== shown) ? shown : undefined;
}
