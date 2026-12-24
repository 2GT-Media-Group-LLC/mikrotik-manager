import { addTestLogin, removeTestLogin, TEST_LOGIN, TEST_LOGIN_COMMENT, type LoginClient } from '../bandwidthTestLogin';
import { permissionProblem } from '../../utils/devicePermission';

type Row = Record<string, string>;
function router(users: Row[] = [], groups: Row[] = [], refuse?: string) {
  const menus: Record<string, Row[]> = { '/user': users, '/user/group': groups };
  let next = 100;
  const client: LoginClient = {
    async execute(command, params = {}) {
      if (command === refuse) throw new Error('not enough permissions (9)');
      const [, menu, verb] = /^(.*)\/(\w+)$/.exec(command)!;
      if (verb === 'print') return menus[menu].map((r) => ({ ...r }));
      if (verb === 'add') menus[menu].push({ '.id': `*${next++}`, ...params });
      if (verb === 'remove') menus[menu] = menus[menu].filter((r) => r['.id'] !== params.numbers);
      return [];
    },
  };
  return { client, menus };
}

describe('the bandwidth test login', () => {
  it('is new each time and can only run the test', async () => {
    const { client, menus } = router();
    const first = await addTestLogin(client);
    const second = await addTestLogin(client);
    expect(first.password).not.toBe(second.password);
    // RouterOS: "value of password should not be longer than 32".
    expect(first.password).toHaveLength(32);
    expect(menus['/user']).toHaveLength(1);
    expect(menus['/user'][0]).toMatchObject({ name: TEST_LOGIN, group: TEST_LOGIN, password: second.password });
    expect(menus['/user/group']).toEqual([expect.objectContaining({ name: TEST_LOGIN, policy: 'test,winbox' })]);
  });

  it('removes only its own user and group', async () => {
    const mine = { name: TEST_LOGIN, comment: TEST_LOGIN_COMMENT };
    const { client, menus } = router(
      [{ '.id': '*1', name: 'admin' }, { '.id': '*2', ...mine }],
      [{ '.id': '*3', name: 'full' }, { '.id': '*4', ...mine }, { '.id': '*5', name: TEST_LOGIN, comment: 'made by hand' }],
    );
    await removeTestLogin(client);
    expect(menus['/user'].map((r) => r['.id'])).toEqual(['*1']);
    expect(menus['/user/group'].map((r) => r['.id'])).toEqual(['*3', '*5']);
  });

  it('says which right is missing when the user can\'t be added', async () => {
    const err = await addTestLogin(router([], [], '/user/group/add').client).catch((e: unknown) => e);
    expect(permissionProblem(err, 'mtm')).toMatch(/adding the temporary user for the bandwidth test.*mtm/);
  });
});
