import { isSessionSearchLimit, sessionSearchLimit } from '../sessionSearchLimit';

it('takes whole seconds from 10 to 120, else uses 25', () => {
  expect([10, 25, 120].every(isSessionSearchLimit)).toBe(true);
  expect([9, 121, 25.5, '25', null, NaN].some(isSessionSearchLimit)).toBe(false);
  expect(sessionSearchLimit(60)).toBe(60);
  expect(sessionSearchLimit(undefined)).toBe(25);
});
