import { planPppoePassive, pppoeProfiles, PPPOE_LIST, PPPOE_WRITE_COMMANDS, type PppoeLive } from '../ospfPppoe';
import { isPreviewableRoute } from '../changePreview';

const live = (over: Partial<PppoeLive> = {}): PppoeLive => ({
  servers: [{ '.id': '*1', 'service-name': 'isp', interface: 'vlan100', 'default-profile': 'default', disabled: 'false' }],
  secrets: [],
  profiles: [{ '.id': '*0', name: 'default', 'interface-list': '' }, { '.id': '*2', name: 'subs', 'interface-list': '' }],
  lists: [{ '.id': '*2000000', name: 'all' }, { '.id': '*2000010', name: 'none' }],
  templates: [],
  areas: [{ '.id': '*1', name: 'backbone' }],
  ...over,
});

describe('OSPF passive on all PPPoE sessions (#659)', () => {
  it('adds the list, points the PPPoE profile at it, and one passive template', () => {
    const p = planPppoePassive(live(), 'backbone');
    if ('error' in p) throw new Error(p.error);
    expect(p.steps.map((s) => [s.command, s.params])).toEqual([
      ['/interface/list/add', { name: PPPOE_LIST, comment: expect.any(String) }],
      ['/ppp/profile/set', { '.id': '*0', 'interface-list': PPPOE_LIST }],
      ['/routing/ospf/interface-template/add', { area: 'backbone', interfaces: PPPOE_LIST, type: 'ptp', passive: 'yes', comment: expect.any(String) }],
    ]);
    expect(p.steps.every((s) => PPPOE_WRITE_COMMANDS.has(s.command))).toBe(true);
    expect(p.profiles).toEqual(['default']);
  });

  it('covers the profiles PPPoE secrets name, but not those of other services', () => {
    expect(pppoeProfiles(live({
      secrets: [
        { name: 'a', service: 'pppoe', profile: 'subs' }, { name: 'b', service: 'l2tp', profile: 'vpn' },
        { name: 'c', service: 'any', profile: 'default' }, { name: 'd', service: 'pppoe', profile: 'old', disabled: 'true' },
      ],
    }))).toEqual(['default', 'subs']);
  });

  it('keeps a list and a profile that are already right', () => {
    const p = planPppoePassive(live({
      lists: [{ '.id': '*9', name: PPPOE_LIST }],
      profiles: [{ '.id': '*0', name: 'default', 'interface-list': PPPOE_LIST }],
    }), 'backbone');
    if ('error' in p) throw new Error(p.error);
    expect(p.steps.map((s) => s.command)).toEqual(['/routing/ospf/interface-template/add']);
  });

  it('leaves a profile that already fills another list, and says why', () => {
    const p = planPppoePassive(live({ profiles: [{ '.id': '*0', name: 'default', 'interface-list': 'LAN' }] }), 'backbone');
    expect(p).toEqual({ error: expect.stringMatching(/already puts its sessions in interface list LAN/) });
  });

  it('refuses without a PPPoE server, an unknown area, or when it is set up already', () => {
    expect(planPppoePassive(live({ servers: [{ disabled: 'true' }] }), 'backbone')).toEqual({ error: expect.stringMatching(/no PPPoE server/) });
    expect(planPppoePassive(live(), 'area51')).toEqual({ error: expect.stringMatching(/area51 is not on this router/) });
    expect(planPppoePassive(live({ templates: [{ interfaces: `ether1,${PPPOE_LIST}` }] }), 'backbone')).toEqual({ error: expect.stringMatching(/set up already/) });
    expect(planPppoePassive(live({ servers: [{ 'default-profile': 'gone' }] }), 'backbone')).toEqual({ error: expect.stringMatching(/profile gone is not on this router/) });
  });

  it('can be reviewed before it is applied', () => {
    expect(isPreviewableRoute('POST', '/api/devices/7/routing/ospf/pppoe-passive')).toBe(true);
  });
});
