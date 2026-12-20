import { describe, it, expect } from 'vitest';
import { switchToSend } from './snmpSwitch';

describe('SNMP switch on Apply to all (#667)', () => {
  it('sends the switch as shown when some targets differ', () => {
    expect(switchToSend(true, [{ enabled: true }, { enabled: false }, { enabled: false }])).toBe(true);
    expect(switchToSend(false, [{ enabled: true }])).toBe(false);
  });
  it('sends nothing when they all match, when it shows "differs", or for unreachable devices', () => {
    expect(switchToSend(true, [{ enabled: true }, { enabled: true }])).toBeUndefined();
    expect(switchToSend(undefined, [{ enabled: false }])).toBeUndefined();
    expect(switchToSend(true, [{ enabled: null }, { enabled: true }])).toBeUndefined();
  });
});
