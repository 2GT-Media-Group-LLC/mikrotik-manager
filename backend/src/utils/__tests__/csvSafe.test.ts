import { csvLine, spreadsheetSafe } from '../csvSafe';

// Outside review U9: device output must not run as a spreadsheet formula.
describe('spreadsheetSafe', () => {
  it.each(['=HYPERLINK("http://x","click")', '+1+1', '-2+3', '@SUM(A1)', '\tx'])('neutralises %s', (v) =>
    expect(spreadsheetSafe(v).startsWith("'")).toBe(true));
  it.each(['/system identity print', 'name: rtr1', ''])('leaves %s alone', (v) => expect(spreadsheetSafe(v)).toBe(v));
});

describe('csvLine', () => {
  it('quotes every cell, doubles quotes, and leaves numbers and dates as they are', () =>
    expect(csvLine(['a "b", c', -5, new Date(0), null, '-5', '=1'])).toBe(`"a ""b"", c","-5","1970-01-01T00:00:00.000Z","","'-5","'=1"\r\n`));
});
