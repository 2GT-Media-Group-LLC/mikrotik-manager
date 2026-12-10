import { expect, it } from 'vitest';
import { graphTimestamp } from './GraphsTab';

const now = Date.parse('2026-12-10T10:00:00Z');

it('preserves the exact time from an Overview graph link', () => {
  const sampleTime = Date.parse('2026-12-10T09:57:41Z');
  expect(graphTimestamp(String(sampleTime), now)).toBe(sampleTime);
});

it.each([null, '', '0', '-1', 'Infinity', '1e12', '0xdead', String(now + 1)])(
  'ignores an invalid graph timestamp (%s)',
  (value) => expect(graphTimestamp(value, now)).toBeNull(),
);
