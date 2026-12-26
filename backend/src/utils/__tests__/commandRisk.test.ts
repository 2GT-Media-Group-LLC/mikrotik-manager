import { assessCommand } from '../commandRisk';

// Outside review U3: lockout commands the old patterns missed.
describe('assessCommand', () => {
  it.each([
    '/interface bridge set bridge1 vlan-filtering=yes',
    '/interface bridge port remove [find interface=ether1]',
    '/interface/bridge/vlan remove [find vlan-ids=10]',
    '/interface ethernet set ether1 disabled=yes',
    '/interface bridge port set [find interface=sfp1] pvid=20',
    '/ip dhcp-client remove [find]',
    '/ip address remove [find address~"192.168"]',
    '/user set admin password=x',
    '/certificate remove [find name=api]',
  ])('flags %s', (cmd) => expect(assessCommand(cmd).risky).toBe(true));

  it.each(['/system identity print', '/ip address print', ':put [/system resource get uptime]', '/interface print stats'])(
    'leaves %s alone', (cmd) => expect(assessCommand(cmd).risky).toBe(false));

  it('looks for the verb after the menu, not before it', () => {
    expect(assessCommand('/log info remove; /ip address print').risky).toBe(false);
    expect(assessCommand('/ip address print; /ip address\nremove 0').risky).toBe(true);
  });

  // One match attempt from every "/ip address" took 19 seconds for 600 KB.
  it.each(['/ip address ', '/interface ', '/ip  ', '/user ', '/interface bridge port ', 'vlan-filtering '])(
    'stays quick on a long run of %j', (part) => {
      const t = Date.now();
      assessCommand(`x${part.repeat(100_000)}x`);
      expect(Date.now() - t).toBeLessThan(1000);
    });
});
