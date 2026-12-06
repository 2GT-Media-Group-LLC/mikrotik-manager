import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import OidcSettings from '../OidcSettings';
import type { OidcConfigView } from '../../../services/api';

type MutationOptions = { mutationFn: (arg?: unknown) => unknown; meta?: Record<string, unknown> };

const state = vi.hoisted(() => ({
  config: null as unknown,
  mutations: [] as { mutationFn: (arg?: unknown) => unknown; meta?: Record<string, unknown> }[],
  saveError: null as unknown,
  typedSecret: null as string | null,
  updateConfig: vi.fn(),
}));

// Server rendering can't type into a field, so a test that needs a typed
// secret starts the form's empty secret field with one.
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) =>
      actual.useState(initial === '' && state.typedSecret !== null ? state.typedSecret : initial),
  };
});

vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) =>
    queryKey[0] === 'oidc-config' ? { data: state.config, isLoading: false } : { data: undefined, isLoading: true },
  useQueryClient: () => ({ setQueryData: vi.fn(), invalidateQueries: vi.fn() }),
  useMutation: (options: MutationOptions) => {
    state.mutations.push(options);
    const isSave = state.mutations.length === 1;
    return {
      isPending: false,
      mutate: vi.fn(),
      reset: vi.fn(),
      isError: isSave && state.saveError !== null,
      error: isSave ? state.saveError : null,
      data: undefined,
    };
  },
}));

vi.mock('../../../services/api', () => ({
  oidcApi: { updateConfig: state.updateConfig, getConfig: vi.fn(), test: vi.fn(), linkedIssuers: vi.fn(), moveAccounts: vi.fn() },
}));

const ALL_FIELDS = [
  'enabled', 'issuer_url', 'client_id', 'client_secret', 'scopes', 'username_claim', 'email_claim',
  'groups_claim', 'group_role_map', 'default_role', 'auto_provision', 'link_by_verified_email',
  'allowed_email_domains', 'button_label', 'public_base_url',
];

/** The variable GET /config names for each field, the secret read from a file. */
const SERVER_VARIABLES: Record<string, string> = {
  enabled: 'OIDC_ENABLED', issuer_url: 'OIDC_ISSUER_URL', client_id: 'OIDC_CLIENT_ID', client_secret: 'OIDC_CLIENT_SECRET_FILE',
  scopes: 'OIDC_SCOPES', username_claim: 'OIDC_USERNAME_CLAIM', email_claim: 'OIDC_EMAIL_CLAIM', groups_claim: 'OIDC_GROUPS_CLAIM',
  group_role_map: 'OIDC_GROUP_ROLE_MAP', default_role: 'OIDC_DEFAULT_ROLE', auto_provision: 'OIDC_AUTO_PROVISION',
  link_by_verified_email: 'OIDC_LINK_BY_VERIFIED_EMAIL', allowed_email_domains: 'OIDC_ALLOWED_EMAIL_DOMAINS',
  button_label: 'OIDC_BUTTON_LABEL', public_base_url: 'OIDC_PUBLIC_BASE_URL',
};

/** The page's own names, for a server that sends env_managed without env_variables. */
const FALLBACK_VARIABLES = [
  'OIDC_ENABLED', 'OIDC_ISSUER_URL', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET or OIDC_CLIENT_SECRET_FILE',
  'OIDC_SCOPES', 'OIDC_USERNAME_CLAIM', 'OIDC_EMAIL_CLAIM', 'OIDC_GROUPS_CLAIM', 'OIDC_GROUP_ROLE_MAP',
  'OIDC_DEFAULT_ROLE', 'OIDC_AUTO_PROVISION', 'OIDC_LINK_BY_VERIFIED_EMAIL', 'OIDC_ALLOWED_EMAIL_DOMAINS',
  'OIDC_BUTTON_LABEL', 'OIDC_PUBLIC_BASE_URL',
];

function config(overrides: Partial<OidcConfigView> = {}): OidcConfigView {
  const base = {
    enabled: true,
    issuer_url: 'https://idp.example.com/realms/main',
    client_id: 'mikrotik-manager',
    has_secret: false,
    scopes: 'openid profile email',
    username_claim: 'preferred_username',
    email_claim: 'email',
    groups_claim: 'groups',
    group_role_map: { 'net-admins': 'operator' },
    default_role: 'viewer',
    auto_provision: true,
    link_by_verified_email: false,
    allowed_email_domains: ['example.com'],
    button_label: 'Sign in with SSO',
    public_base_url: 'https://manager.example.com',
    redirect_uri: 'https://manager.example.com/api/auth/oidc/callback',
    ...overrides,
  };
  return base as OidcConfigView;
}

/** The rendered page as text, with React's HTML escaping undone. */
function render(): string {
  state.mutations = [];
  const markup = renderToStaticMarkup(createElement(OidcSettings, { isAdmin: true, canRead: true }));
  return markup.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

/** The opening tag of the first form control matching an attribute. */
function control(markup: string, attr: string): string {
  const tag = (markup.match(/<(?:input|select)[^>]*>/g) ?? []).find((t) => t.includes(attr));
  if (!tag) throw new Error(`No control with ${attr}`);
  return tag;
}

const note = (variable: string) => `Set by the server's environment (${variable}).`;

async function savedPayload(): Promise<Record<string, unknown>> {
  state.updateConfig.mockReset();
  state.updateConfig.mockResolvedValue({ data: state.config });
  const save = state.mutations[0];
  await save.mutationFn();
  expect(state.updateConfig).toHaveBeenCalledTimes(1);
  return state.updateConfig.mock.calls[0][0] as Record<string, unknown>;
}

describe('SSO settings with fields from the environment', () => {
  beforeEach(() => {
    state.config = config();
    state.saveError = null;
    state.typedSecret = null;
  });

  it('locks a field set by the environment and names its variable', () => {
    state.config = config({ env_managed: ['issuer_url'], env_variables: { issuer_url: 'OIDC_ISSUER_URL' } });
    const markup = render();
    expect(control(markup, 'value="https://idp.example.com/realms/main"')).toContain('disabled=""');
    expect(markup).toContain(note('OIDC_ISSUER_URL'));
    // The fields the environment does not set stay editable.
    expect(control(markup, 'value="mikrotik-manager"')).not.toContain('disabled');
    expect(control(markup, 'value="openid profile email"')).not.toContain('disabled');
    expect(markup).not.toContain(note('OIDC_CLIENT_ID'));
  });

  it('locks every field the environment sets, each with the variable the server names', () => {
    state.config = config({ env_managed: ALL_FIELDS, env_variables: SERVER_VARIABLES, has_secret: true });
    const markup = render();
    expect(Object.keys(SERVER_VARIABLES)).toEqual(ALL_FIELDS);
    for (const variable of Object.values(SERVER_VARIABLES)) expect(markup).toContain(note(variable));
    expect(markup).not.toContain('OIDC_CLIENT_SECRET or');
    for (const attr of [
      'value="https://idp.example.com/realms/main"', 'value="mikrotik-manager"', 'type="password"',
      'value="openid profile email"', 'value="Sign in with SSO"', 'value="preferred_username"', 'value="email"',
      'value="groups"', 'value="net-admins"', 'value="example.com"', 'value="https://manager.example.com"',
    ]) {
      expect(control(markup, attr)).toContain('disabled=""');
    }
    const checkboxes = markup.match(/<input type="checkbox"[^>]*>/g) ?? [];
    expect(checkboxes).toHaveLength(3);
    for (const box of checkboxes) expect(box).toContain('disabled=""');
    const selects = markup.match(/<select[^>]*>/g) ?? [];
    expect(selects).toHaveLength(2); // the mapping row's role and the default role
    for (const select of selects) expect(select).toContain('disabled=""');
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>.*?Add mapping/);
  });

  it('names the one secret variable in use', () => {
    for (const variable of ['OIDC_CLIENT_SECRET', 'OIDC_CLIENT_SECRET_FILE']) {
      state.config = config({ env_managed: ['client_secret'], env_variables: { client_secret: variable } });
      const markup = render();
      expect(markup).toContain(note(variable));
      expect(markup.match(/Set by the server's environment/g)).toHaveLength(1);
    }
  });

  it('falls back to its own names when the server leaves env_variables out', () => {
    state.config = config({ env_managed: ALL_FIELDS, has_secret: true });
    const markup = render();
    for (const variable of FALLBACK_VARIABLES) expect(markup).toContain(note(variable));
  });

  it('shows a secret from the environment as configured and never sends one', async () => {
    state.config = config({ env_managed: ['client_secret'], env_variables: { client_secret: 'OIDC_CLIENT_SECRET' }, has_secret: false });
    const markup = render();
    expect(markup).toContain('(configured)');
    expect(control(markup, 'type="password"')).toContain('disabled=""');
    expect(markup).toContain(note('OIDC_CLIENT_SECRET'));
    state.typedSecret = 'typed-before-the-lock';
    render();
    const payload = await savedPayload();
    expect(payload).not.toHaveProperty('client_secret');
    expect(payload).not.toHaveProperty('env_managed');
    expect(payload).not.toHaveProperty('env_variables');
    // The rest of the form is still sent as it is.
    expect(payload.issuer_url).toBe('https://idp.example.com/realms/main');
    expect(payload.group_role_map).toEqual({ 'net-admins': 'operator' });
  });

  it('still sends a typed secret when the environment does not set one', async () => {
    state.config = config({ env_managed: ['issuer_url'] });
    state.typedSecret = 'new-secret';
    render();
    expect((await savedPayload()).client_secret).toBe('new-secret');
  });

  it('shows the reason a save was refused', () => {
    state.config = config({ env_managed: ['issuer_url'] });
    state.saveError = { response: { status: 409, data: { error: "issuer_url is set by the OIDC_ISSUER_URL environment variable and can't be changed here." } } };
    expect(render()).toContain("issuer_url is set by the OIDC_ISSUER_URL environment variable and can't be changed here.");
  });

  it('behaves as before when the server reports no fields from the environment', async () => {
    for (const cfg of [config(), config({ env_managed: [] }), config({ env_managed: [], env_variables: {} })]) {
      state.config = cfg;
      const markup = render();
      expect(markup).not.toContain("Set by the server's environment");
      expect(markup.match(/<(?:input|select)[^>]*disabled[^>]*>/g)).toBeNull();
      expect(control(markup, 'type="password"')).toContain('placeholder="none — public client"');
      expect(markup).not.toContain('(configured)');
      const payload = await savedPayload();
      expect(payload).not.toHaveProperty('client_secret');
      expect(payload).not.toHaveProperty('redirect_uri');
      expect(payload).not.toHaveProperty('has_secret');
      expect(payload).not.toHaveProperty('env_variables');
      expect(payload).toMatchObject({
        enabled: true, issuer_url: 'https://idp.example.com/realms/main', client_id: 'mikrotik-manager',
        default_role: 'viewer', allowed_email_domains: ['example.com'], group_role_map: { 'net-admins': 'operator' },
      });
    }
  });
});
