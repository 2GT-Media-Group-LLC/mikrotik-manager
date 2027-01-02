import { pingArgs, readPing, readRouterPing, routerOsMs } from '../pingOutput';

describe('ping arguments', () => {
  it('takes an IP address and nothing else', () => {
    expect(pingArgs('192.0.2.1')).toEqual(['-4', '-c', '1', '-W', '2', '192.0.2.1']);
    expect(pingArgs('2001:db8::1')).toEqual(['-6', '-c', '1', '-W', '2', '2001:db8::1']);
    for (const bad of ['', '-f', 'example.com', '192.0.2.1; reboot', '192.0.2.1 -f', 'fe80::1%eth0', '192.0.2.0/24']) expect(pingArgs(bad)).toBeNull();
  });
});

describe("the image's ping", () => {
  // As BusyBox 1.37 prints it in MikroMan's own image.
  const answered = `PING 192.0.2.1 (192.0.2.1): 56 data bytes
64 bytes from 192.0.2.1: seq=0 ttl=42 time=3.387 ms

--- 192.0.2.1 ping statistics ---
1 packets transmitted, 1 packets received, 0% packet loss
round-trip min/avg/max = 3.387/3.387/3.387 ms
`;
  const silent = `PING 192.0.2.1 (192.0.2.1): 56 data bytes

--- 192.0.2.1 ping statistics ---
1 packets transmitted, 0 packets received, 100% packet loss
`;
  it('reads an answer and how fast it was', () => {
    expect(readPing({ code: 0, stdout: answered, stderr: '' })).toEqual({ result: 'ok', latencyMs: 3.387 });
    expect(readPing({ code: 0, stdout: '64 bytes from 192.0.2.1: icmp_seq=1 ttl=64 time=0.05 ms', stderr: '' })).toEqual({ result: 'ok', latencyMs: 0.05 });
  });
  it('reads silence', () => {
    expect(readPing({ code: 1, stdout: silent, stderr: '' })).toEqual({ result: 'fail' });
    expect(readPing({ code: 1, stdout: '', stderr: 'ping: sendto: Host is unreachable' })).toEqual({ result: 'fail' });
  });
  it('not being allowed to ping isn\'t silence, though the exit code is the same', () => {
    const cannot = { result: 'unknown', reason: 'cannot_ping' };
    expect(readPing({ code: 1, stdout: 'PING 192.0.2.1 (192.0.2.1): 56 data bytes\n', stderr: 'ping: permission denied (are you root?)' })).toEqual(cannot);
    expect(readPing({ code: 1, stdout: '', stderr: 'ping: sendto: Network unreachable' })).toEqual(cannot);
    expect(readPing({ code: 2, stdout: '', stderr: 'usage' })).toEqual(cannot);
  });
});

describe("RouterOS's ping", () => {
  it('reads times', () => {
    expect(routerOsMs('3ms456us')).toBeCloseTo(3.456);
    expect(routerOsMs('12ms')).toBe(12);
    expect(routerOsMs('1s20ms')).toBe(1020);
    expect(routerOsMs('450us')).toBeCloseTo(0.45);
    expect(routerOsMs('timeout')).toBeNull();
    expect(routerOsMs(undefined)).toBeNull();
  });
  it('tells an answer from silence from no route', () => {
    expect(readRouterPing([{ seq: '0', host: '192.0.2.5', size: '56', ttl: '64', time: '1ms500us', sent: '1', received: '1' }])).toEqual({ result: 'ok', latencyMs: 1.5 });
    expect(readRouterPing([{ seq: '0', host: '192.0.2.5', status: 'timeout', sent: '1', received: '0', 'packet-loss': '100' }])).toEqual({ result: 'fail' });
    expect(readRouterPing([{ host: '192.0.2.1', status: 'host unreachable', time: '1ms', sent: '1', received: '0' }])).toEqual({ result: 'fail' });
    expect(readRouterPing([{ status: 'no route to host' }])).toEqual({ result: 'unknown', reason: 'cannot_ping' });
    expect(readRouterPing([])).toEqual({ result: 'unknown', reason: 'cannot_ping' });
  });
});
