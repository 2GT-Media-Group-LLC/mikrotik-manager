import { devicePasswordProblem, MAX_DEVICE_PASSWORD } from '../devicePassword';

it.each([
  ['', /Type the new password/],
  ['x'.repeat(MAX_DEVICE_PASSWORD + 1), /longer than/],
  ['ab\ncd', /control character/],
  [' lead', /starts or ends with a space/],
  ['trail ', /starts or ends with a space/],
])('refuses %j', (pw, re) => {
  expect(devicePasswordProblem(pw)).toMatch(re);
});

it('accepts an ordinary password, and refuses the current one', () => {
  expect(devicePasswordProblem('Corr3ct horse!')).toBeNull();
  expect(devicePasswordProblem('same', 'same')).toMatch(/same as the current/);
});
