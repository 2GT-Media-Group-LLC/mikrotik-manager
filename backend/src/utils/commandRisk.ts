/**
 * Bulk commands that can change how a device is reached, and so deserve a
 * warning, and with Change Guard off an explicit acknowledgement (outside
 * review U3). Matching is deliberately broad: a false warning costs a click,
 * a missed one can strand a fleet.
 *
 * `then` is looked for once, after the first match of `pattern`. As one
 * pattern with anything in between, a long command was read again from every
 * place the first half matched: 600 KB held up the server for 19 seconds.
 */
const RISKY_PATTERNS: { pattern: RegExp; then?: RegExp; why: string }[] = [
  { pattern: /\/ip\/?\s*address\b/i, then: /\b(remove|set|disable)\b/i, why: 'changes IP addressing, which can remove the management address' },
  { pattern: /\/ip\/?\s*route\b/i, then: /\b(remove|set|disable)\b/i, why: 'changes routing, which can cut the path back to this server' },
  { pattern: /\/ip\/?\s*firewall/i, why: 'edits firewall rules, which can block management access' },
  { pattern: /\/interface\b/i, then: /\b(disable|remove)\b/i, why: 'disables or removes an interface, bridge port or VLAN, possibly the one in use' },
  { pattern: /\bdisabled=(yes|true)\b/i, why: 'disables something, possibly on the management path' },
  { pattern: /vlan-filtering\s*=/i, why: 'changes bridge VLAN filtering, the most common way to lose a switch' },
  { pattern: /\/interface\/?\s*bridge\/?\s*(port|vlan)\b/i, then: /\bset\b/i, why: 'changes bridge port or VLAN membership' },
  { pattern: /\b(pvid|frame-types)\s*=/i, why: 'changes port VLAN tagging, which can move management to another VLAN' },
  { pattern: /\b(ether-type|tag-stacking|use-service-tag)\s*=/i, why: 'changes which tag counts as the VLAN (Q-in-Q), which can move management to another VLAN' },
  { pattern: /\/ip\/?\s*dhcp-client\b/i, then: /\b(remove|disable|set)\b/i, why: 'changes the DHCP client, which can drop the management address' },
  { pattern: /\/system\/?\s*(reboot|shutdown|reset-configuration)/i, why: 'reboots, shuts down or resets the device' },
  { pattern: /\/system\/?\s*package\b/i, then: /\b(downgrade|disable|uninstall)\b/i, why: 'changes installed packages' },
  { pattern: /\/user\b/i, then: /\b(remove|set|disable)\b/i, why: 'changes user accounts, which can revoke this server’s access' },
  { pattern: /\/ip\/?\s*service\b/i, then: /\b(disable|set|remove)\b/i, why: 'changes management services such as the API or SSH' },
  { pattern: /\/certificate\b/i, then: /\bremove\b/i, why: 'removes a certificate, possibly the one API-SSL uses' },
];

/** The longest command a run or a preview takes: far more than one is, and quick to check. */
export const MAX_COMMAND_LENGTH = 100_000;
export const COMMAND_TOO_LONG = 'The command is too long: 100,000 characters at most. Put a longer script in a file on the device and run that.';

export function assessCommand(command: string): { risky: boolean; reasons: string[] } {
  const matches = ({ pattern, then }: (typeof RISKY_PATTERNS)[number]) => {
    const m = pattern.exec(command);
    return m !== null && (!then || then.test(command.slice(m.index + m[0].length)));
  };
  const reasons = [...new Set(RISKY_PATTERNS.filter(matches).map((r) => r.why))];
  return { risky: reasons.length > 0, reasons };
}
