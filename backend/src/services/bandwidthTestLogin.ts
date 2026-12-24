import { randomBytes } from 'crypto';
import { during } from '../utils/devicePermission';

/**
 * A login for one bandwidth test. The test sends the target's login to the
 * device it runs from, so it gets one made for the test, not the saved one:
 * a random password, and a group that can't use the API, read or change
 * anything. RouterOS refuses the test without `winbox` next to `test`.
 */
export const TEST_LOGIN = 'mtm-bandwidth-test';
export const TEST_LOGIN_COMMENT = 'Temporary: bandwidth test';
const TEST_POLICY = 'test,winbox';

export interface LoginClient {
  execute(command: string, params?: Record<string, string>): Promise<Record<string, string>[]>;
}

const ours = (rows: Record<string, string>[]) =>
  rows.filter((r) => r['name'] === TEST_LOGIN && r['comment'] === TEST_LOGIN_COMMENT && r['.id']);

/** Remove the test's login and group, also ones an interrupted test left behind. */
export async function removeTestLogin(client: LoginClient): Promise<void> {
  for (const menu of ['/user', '/user/group']) {
    for (const row of ours(await client.execute(`${menu}/print`))) {
      await client.execute(`${menu}/remove`, { numbers: row['.id'] });
    }
  }
}

/** Add the test's login. Call removeTestLogin afterwards, also when this fails. */
export async function addTestLogin(client: LoginClient): Promise<{ user: string; password: string }> {
  // 32 characters, the most the test tool takes, with one of each kind for
  // devices that ask for them (/user/settings).
  const password = `${randomBytes(14).toString('hex')}aA1.`;
  await during('adding the temporary user for the bandwidth test', async () => {
    await removeTestLogin(client);
    await client.execute('/user/group/add', { name: TEST_LOGIN, policy: TEST_POLICY, comment: TEST_LOGIN_COMMENT });
    await client.execute('/user/add', { name: TEST_LOGIN, group: TEST_LOGIN, password, comment: TEST_LOGIN_COMMENT });
  });
  return { user: TEST_LOGIN, password };
}
