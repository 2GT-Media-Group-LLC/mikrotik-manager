import { describe, expect, it } from 'vitest';
import { deviceMoves } from './deviceMove';

const device = { ip_address: '192.0.2.1', api_port: 8729, ssh_port: 22, api_tls: null, jump_host_id: null };
const same = { address: '192.0.2.1', apiPort: '8729', sshPort: '22', apiSsl: true, jumpHostId: null };

describe('deviceMoves', () => {
  it('is not a move when nothing about the connection changes', () => {
    expect(deviceMoves(device, same)).toBe(false);
    expect(deviceMoves(device, { ...same, address: '' })).toBe(false);
    expect(deviceMoves({ ...device, api_port: 0 }, { ...same, apiPort: '', apiSsl: false })).toBe(false);
  });

  it.each([
    ['address', { address: '192.0.2.9' }], ['API port', { apiPort: '9999' }], ['SSH port', { sshPort: '2222' }],
    ['route', { jumpHostId: 4 }], ['API-SSL off', { apiSsl: false }],
  ])('counts a new %s', (_what, change) => expect(deviceMoves(device, { ...same, ...change })).toBe(true));

  it('does not count turning API-SSL on', () => {
    expect(deviceMoves({ ...device, api_tls: false }, { ...same, apiSsl: true })).toBe(false);
  });
});
