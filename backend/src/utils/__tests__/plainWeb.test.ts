import { plainSignIns } from '../plainWeb';

describe('plainSignIns (#736)', () => {
  it('counts everything as on where RouterOS has no such menu', () => {
    for (const none of [null, undefined, {}]) expect(plainSignIns(none)).toEqual({ webfig: true, rest: true });
  });
  it('reads RouterOS’s answer, from the API or the command line', () => {
    expect(plainSignIns({ 'webfig-plain': 'true', 'rest-plain': 'true', 'acme-plain': 'true' })).toEqual({ webfig: true, rest: true });
    expect(plainSignIns({ 'webfig-plain': 'false', 'rest-plain': 'false', 'acme-plain': 'true' })).toEqual({ webfig: false, rest: false });
    expect(plainSignIns({ 'webfig-plain': 'no', 'rest-plain': 'yes' })).toEqual({ webfig: false, rest: true });
  });
});
