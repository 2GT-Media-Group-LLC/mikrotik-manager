const queryMock = jest.fn();
jest.mock('../../config/database', () => ({ query: (...a: unknown[]) => queryMock(...a) }));
const dispatch = jest.fn();
const getRule = jest.fn();
jest.mock('../AlertService', () => ({ alertService: { dispatch: (...a: unknown[]) => dispatch(...a), getRule: (t: string) => getRule(t) } }));

import { checkLinkSpeeds, recordLinkRate } from '../linkSpeed';
import { linkSpeedProblem, rateLabel, rateMbps } from '../../utils/linkSpeed';

beforeEach(() => { queryMock.mockReset(); dispatch.mockReset(); getRule.mockReset(); });

describe('link speed rules (D85)', () => {
  it('reads RouterOS rates', () => {
    expect(rateMbps('1Gbps')).toBe(1000);
    expect(rateMbps('100Mbps')).toBe(100);
    expect(rateMbps('2.5Gbps')).toBe(2500);
    expect(rateMbps('10Gbps')).toBe(10000);
    expect(rateMbps('')).toBeNull();
    expect(rateMbps('auto')).toBeNull();
    expect(rateLabel(2500)).toBe('2.5 Gbps');
    expect(rateLabel(100)).toBe('100 Mbps');
  });

  it('flags a port below its usual speed, or at half duplex', () => {
    expect(linkSpeedProblem({ rateMbps: 100, usualMbps: 1000, fullDuplex: true }))
      .toBe('linked at 100 Mbps, below its usual 1 Gbps');
    expect(linkSpeedProblem({ rateMbps: 1000, usualMbps: 1000, fullDuplex: false })).toBe('running at half duplex');
    expect(linkSpeedProblem({ rateMbps: 10, usualMbps: 100, fullDuplex: false }))
      .toBe('linked at 10 Mbps, below its usual 100 Mbps and at half duplex');
  });

  it('leaves a healthy port, or one with nothing to compare, alone', () => {
    expect(linkSpeedProblem({ rateMbps: 1000, usualMbps: 1000, fullDuplex: true })).toBeNull();
    expect(linkSpeedProblem({ rateMbps: 10000, usualMbps: 1000, fullDuplex: null })).toBeNull();
    expect(linkSpeedProblem({ rateMbps: 100, usualMbps: null, fullDuplex: null })).toBeNull();
  });
});

describe('usual speed', () => {
  it('raises, renews, or after 30 days lowers it, in one update', async () => {
    await recordLinkRate(4, 'ether1', '1Gbps');
    const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/usual_rate_mbps IS NULL OR \$3 >= usual_rate_mbps/);
    expect(sql).toMatch(/usual_rate_at < NOW\(\) - make_interval\(days => \$4\)/);
    expect(params).toEqual([4, 'ether1', 1000, 30]);
  });

  it('skips a port with no rate', async () => {
    await recordLinkRate(4, 'ether1', undefined);
    expect(queryMock).not.toHaveBeenCalled();
  });
});

describe('checkLinkSpeeds', () => {
  it('does nothing while the rule is off', async () => {
    getRule.mockResolvedValue({ enabled: false });
    await checkLinkSpeeds();
    expect(queryMock).not.toHaveBeenCalled();
  });

  it('alerts per port, naming the port and what to check', async () => {
    getRule.mockResolvedValue({ enabled: true, threshold: null });
    queryMock.mockResolvedValue([
      { device_id: 5, device_name: 'Edge ', name: 'ether1', comment: 'uplink', link_rate: '100Mbps', usual_rate_mbps: 1000, full_duplex: true },
      { device_id: 5, device_name: 'Edge ', name: 'ether2', comment: null, link_rate: '1Gbps', usual_rate_mbps: 1000, full_duplex: true },
    ]);
    await checkLinkSpeeds();
    expect(dispatch).toHaveBeenCalledTimes(1);
    const [type, msg, ctx] = dispatch.mock.calls[0];
    expect(type).toBe('link_speed_drop');
    expect(msg).toMatch(/^ether1 \(uplink\) on Edge linked at 100 Mbps, below its usual 1 Gbps\. Usually a damaged cable/);
    expect(ctx).toMatchObject({ deviceId: 5, deviceName: 'Edge', cooldownKey: 'link_speed_drop:5:ether1' });
  });
});
