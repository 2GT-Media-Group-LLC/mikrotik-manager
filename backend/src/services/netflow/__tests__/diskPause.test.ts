// A nearly full disk stops the two tables NetFlow can fill it with, and only those (#771).
jest.mock('../sessionStore', () => ({ writeSessions: jest.fn().mockResolvedValue([1]) }));
jest.mock('../destinationStore', () => ({ writeDestinations: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../diskSpace', () => ({ recordingPaused: jest.fn() }));
jest.mock('../../../config/database', () => ({ query: jest.fn().mockResolvedValue([]), queryOne: jest.fn() }));
jest.mock('../../../config/redis', () => ({ redis: {} }));
jest.mock('../../../config/influxdb', () => ({ getQueryApi: jest.fn(), getWriteApi: jest.fn(), bucket: 'test' }));

import { netflowCollector } from '../NetflowCollector';
import { writeSessions } from '../sessionStore';
import { writeDestinations } from '../destinationStore';
import { recordingPaused } from '../../diskSpace';

const collector = netflowCollector as unknown as {
  sessions: { drain: () => unknown[] }; destinations: { drain: () => unknown[] }; aggregator: { drain: () => unknown[] };
  sessionsDropped: number; flushSessions: () => Promise<void>; flush: () => Promise<void>;
};

describe('NetFlow recording on a nearly full disk', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    collector.sessions.drain = () => [{ exporter: null, client: { addr: '192.0.2.1', port: 1 } }];
    collector.destinations.drain = () => [{}];
    collector.aggregator.drain = () => [];
  });

  it.each([[true, 0], [false, 1]])('paused %s: %i writes', async (paused, writes) => {
    (recordingPaused as jest.Mock).mockResolvedValue(paused);
    const dropped = collector.sessionsDropped;
    await collector.flushSessions().catch(() => {});
    await collector.flush();
    expect(writeSessions).toHaveBeenCalledTimes(writes);
    expect(writeDestinations).toHaveBeenCalledTimes(writes);
    expect(collector.sessionsDropped - dropped).toBe(paused ? 1 : 0);
  });
});
