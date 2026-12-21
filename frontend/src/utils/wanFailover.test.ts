import { describe, expect, it } from 'vitest';
import { EMPTY_WAN_FAILOVER_FORM, isHostIpv4, uplinkLabel, wanFailoverErrors, wanFailoverForm, wanFailoverInput, type WanFailoverForm } from './wanFailover';

const ok: WanFailoverForm = { ...EMPTY_WAN_FAILOVER_FORM, mainInterface: 'ether1', mainGateway: '192.0.2.1', backupInterface: 'lte1' };

describe('WAN failover form (#654)', () => {
  it('takes a complete form and sends it as the API wants it', () => {
    expect(wanFailoverErrors(ok)).toEqual({});
    expect(wanFailoverInput({ ...ok, probe2: ' ' })).toEqual({
      mainInterface: 'ether1', mainGateway: '192.0.2.1', backupInterface: 'lte1', backupGateway: '', probes: ['1.1.1.1'], backupDistance: 10,
    });
    expect(wanFailoverForm(wanFailoverInput(ok))).toEqual(ok);
  });

  it('says what is wrong, beside the field', () => {
    expect(wanFailoverErrors({ ...ok, backupInterface: 'ether1' }).backupInterface).toMatch(/different interfaces/);
    expect(wanFailoverErrors({ ...ok, mainGateway: '192.0.2.300' }).mainGateway).toMatch(/isn’t a gateway address/);
    expect(wanFailoverErrors({ ...ok, backupGateway: '192.0.2.1' }).backupGateway).toMatch(/must be different/);
    expect(wanFailoverErrors({ ...ok, probe1: '192.0.2.1' }).probe1).toMatch(/is a gateway/);
    expect(wanFailoverErrors({ ...ok, probe2: '1.1.1.1' }).probe2).toMatch(/must be different/);
    expect(wanFailoverErrors({ ...ok, probe1: '' }).probe1).toMatch(/at least one/);
    expect(wanFailoverErrors({ ...ok, backupDistance: '2' }).backupDistance).toMatch(/from 3 to 250/);
    expect(wanFailoverErrors({ ...ok, probe2: '', backupDistance: '2' }).backupDistance).toBeUndefined();
    expect(wanFailoverErrors({ ...ok, mainInterface: '' }).mainInterface).toMatch(/main uplink/);
  });

  it('accepts only host addresses as gateways and probes', () => {
    for (const a of ['1.1.1.1', '192.0.2.1', '203.0.113.254']) expect(isHostIpv4(a)).toBe(true);
    for (const a of ['0.0.0.0', '127.0.0.1', '169.254.1.1', '224.0.0.5', '255.255.255.255', '1.1.1', '1.1.1.1/32', 'a.b.c.d']) expect(isHostIpv4(a)).toBe(false);
  });

  it('reads the uplink state', () => {
    const t = () => '14:02';
    expect(uplinkLabel('main', '2026-12-19T14:02:00Z', t)).toBe('On main uplink');
    expect(uplinkLabel('backup', '2026-12-19T14:02:00Z', t)).toBe('On backup uplink since 14:02');
    expect(uplinkLabel('none', null, t)).toBe('No uplink in use');
    expect(uplinkLabel(null, null, t)).toBe('Not checked yet');
  });
});
