import * as fs from 'fs';
import * as path from 'path';
import { serviceNames } from '../firewallServices';

const table = (file: string) => {
  const text = fs.readFileSync(path.join(__dirname, file), 'utf8');
  const at = text.indexOf('const TABLE');
  return [...text.slice(at, text.indexOf('];', at)).matchAll(/\[(\d+), '(\w+)', '([^']+)'\]/g)].map((m) => m.slice(1, 4).join(' '));
};

describe('application names by port (#415)', () => {
  it('has the same table as the page', () => {
    const own = table('../firewallServices.ts');
    expect(own.length).toBeGreaterThan(80);
    expect(own).toEqual(table('../../../../frontend/src/utils/portServices.ts'));
  });

  it('lays saved names over it, the narrowest winning, and skips what is malformed', () => {
    const names = serviceNames([
      { port: 5000, to: 5100, protocol: 'tcp', name: 'Cameras' }, { port: 5050, protocol: 'both', name: 'Door' }, { port: 443, protocol: 'udp', name: 'QUIC' },
      { port: 0, protocol: 'tcp', name: 'x' }, { port: 1, protocol: 'icmp', name: 'x' }, null,
    ]);
    expect(['tcp/443', 'udp/443', 'tcp/5049', 'tcp/5050', 'udp/5050', 'udp/5049', 'tcp/1'].map((k) => names.get(k)))
      .toEqual(['HTTPS', 'QUIC', 'Cameras', 'Door', 'Door', undefined, undefined]);
    expect(serviceNames('nonsense').get('tcp/22')).toBe('SSH');
  });
});
