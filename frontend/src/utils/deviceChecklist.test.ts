import { describe, it, expect } from 'vitest';
import { checklistMatches, checklistShown, hiddenSelectedCount } from './deviceChecklist';

const fleet = [
  { id: 1, name: 'core-01', ip_address: '10.0.0.1', model: 'CCR2116', tags: [{ name: 'canary' }] },
  { id: 2, name: 'office-ap4', ip_address: '10.0.0.24', model: 'wAPG-5HaxD2HaxD', tags: [] },
  { id: 3, name: 'garage-shelf', ip_address: '10.0.0.30', model: 'hAP ax3', tags: null },
];

describe('device checklist search', () => {
  it('matches name, address, model and tag, ignoring case', () => {
    expect(checklistShown(fleet, 'AP4').map((d) => d.id)).toEqual([2]);
    expect(checklistShown(fleet, '10.0.0.3').map((d) => d.id)).toEqual([3]);
    expect(checklistShown(fleet, 'ccr').map((d) => d.id)).toEqual([1]);
    expect(checklistShown(fleet, 'Canary').map((d) => d.id)).toEqual([1]);
  });

  it('shows everything for an empty or blank search', () => {
    expect(checklistShown(fleet, '').length).toBe(3);
    expect(checklistMatches(fleet[2], '   ')).toBe(true);
  });

  it('counts selected devices the search hides', () => {
    expect(hiddenSelectedCount(fleet, [1, 2, 3], 'ap4')).toBe(2);
    expect(hiddenSelectedCount(fleet, [2], 'ap4')).toBe(0);
    expect(hiddenSelectedCount(fleet, [1, 2, 3], '')).toBe(0);
  });
});
