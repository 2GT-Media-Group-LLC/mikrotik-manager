import { containerMemory, cpuPercent, keyed, machineKind, parseMeminfo, parseProcStat, single } from '../serverStats';

const MEMINFO = `MemTotal:        8122268 kB
MemFree:          205640 kB
MemAvailable:    4061134 kB
Buffers:          100000 kB
SwapCached:            0 kB
SwapTotal:       1048576 kB
SwapFree:         524288 kB
`;

describe('reading the server (#771)', () => {
  it('measures CPU between two readings; waiting for a disk is idle', () => {
    const a = parseProcStat('cpu  100 0 100 700 100 0 0 0 50 0\ncpu0 1 1 1 1\n')!;
    expect(a).toEqual({ busy: 200, total: 1000 });
    const b = parseProcStat('cpu  150 0 150 1400 200 0 0 100 90 0\n')!;
    expect(cpuPercent(a, b)).toBeCloseTo(20);
    expect(cpuPercent(null, b)).toBeNull();
    expect(cpuPercent(b, b)).toBeNull();
    expect(parseProcStat('intr 1 2 3')).toBeNull();
    expect(parseProcStat('cpu  a b c d')).toBeNull();
  });

  it('counts available memory as free: cache that can be dropped is not used', () => {
    expect(parseMeminfo(MEMINFO)).toEqual({
      memory: { used: (8122268 - 4061134) * 1024, total: 8122268 * 1024 }, swap: { used: 524288 * 1024, total: 1048576 * 1024 },
    });
    expect(parseMeminfo('MemTotal: 100 kB\n')).toEqual({ memory: null, swap: null });
  });

  it('reads cgroup files, and takes no limit for no number', () => {
    expect(single('123456\n')).toBe(123456);
    expect(single('max\n')).toBeNull();
    expect(single(null)).toBeNull();
    expect(keyed('anon 5\ninactive_file 40\nactive_file 7\n', 'inactive_file')).toBe(40);
    expect(keyed('total_inactive_file 40\n', 'inactive_file')).toBeNull();
    expect(containerMemory(100, 40)).toBe(60);
    expect(containerMemory(100, null)).toBe(100);
    expect(containerMemory(null, 40)).toBeNull();
  });

  it('names what /proc describes', () => {
    expect(machineKind('6.8.0-45-generic', false)).toBe('server');
    expect(machineKind('6.10.14-linuxkit', false)).toBe('vm');
    expect(machineKind('5.15.167.4-microsoft-standard-WSL2', false)).toBe('vm');
    expect(machineKind('6.8.0-45-generic', true)).toBe('node');
  });
});
