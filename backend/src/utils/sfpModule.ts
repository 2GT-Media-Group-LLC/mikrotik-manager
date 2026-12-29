/**
 * The connector of the module in a port, from `/interface/ethernet/monitor`.
 *
 * Copper modules often leave the connector blank, and some report LC, so one
 * that takes BASE-T rates is an RJ45 whatever it says. `supported` is what the
 * port takes, `sfp-supported` what the module does.
 */
export function sfpConnector(monitor?: Record<string, string>): string | null {
  if (!monitor) return null;
  if (/baseT(-|,|$)/.test(monitor['sfp-supported'] ?? '')) return 'RJ45';
  return monitor['sfp-connector-type'] || null;
}
