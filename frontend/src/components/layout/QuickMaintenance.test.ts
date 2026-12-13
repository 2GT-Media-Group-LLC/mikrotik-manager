import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { User } from '../../types';
import { QuickMaintenanceControl } from './QuickMaintenance';

const state = vi.hoisted(() => ({
  auth: { user: null as User | null },
  site: { currentSiteId: null as number | null, currentGroupId: null as number | null },
}));

vi.mock('../../store/authStore', () => ({
  useAuthStore: (select: (auth: typeof state.auth) => unknown) => select(state.auth),
}));

vi.mock('../../store/siteStore', () => ({
  useSiteStore: (select: (site: typeof state.site) => unknown) => select(state.site),
}));

function renderControl({
  siteId = 1,
  groupId = null,
  role = 'operator',
  siteRoles,
  activeSiteIds = [],
  menu = false,
}: {
  siteId?: number | null;
  groupId?: number | null;
  role?: User['role'];
  siteRoles?: User['siteRoles'];
  activeSiteIds?: (number | null)[];
  menu?: boolean;
} = {}) {
  state.auth.user = { id: 1, username: 'operator', role, siteRoles };
  state.site.currentSiteId = siteId;
  state.site.currentGroupId = groupId;
  const client = new QueryClient();
  client.setQueryData(['sites'], [{ id: 1, name: 'West Campus' }]);
  client.setQueryData(['quick-maintenance', siteId, groupId], activeSiteIds.map((id) => ({
    site_id: id,
    end_at: new Date(Date.now() + 60 * 60_000).toISOString(),
  })));
  return renderToStaticMarkup(createElement(
    QueryClientProvider,
    { client },
    createElement(QuickMaintenanceControl, { menu }),
  ));
}

it('names the selected site and keeps all four durations available to its operator', () => {
  const html = renderControl({ siteRoles: { 1: 'operator', 2: 'viewer' } });
  expect(html).toContain('Pause alerts for <strong>West Campus</strong>');
  for (const duration of ['30 minutes', '1 hour', '2 hours', 'Until I turn it off']) {
    expect(html).toContain(`>${duration}</button>`);
  }
});

it('offers a fleet-wide pause to an unscoped operator in All Sites', () => {
  expect(renderControl({ siteId: null })).toContain('Pause alerts for <strong>all sites</strong>');
});

it('only offers to stop the window belonging to the current scope', () => {
  expect(renderControl({ activeSiteIds: [null] })).not.toContain('Turn maintenance off');
  const html = renderControl({ activeSiteIds: [null, 1] });
  expect(html).toContain('Manage alert pause');
  expect(html).toContain('Alerts for <strong>West Campus</strong> are paused');
  expect(html).toContain('Turn maintenance off');
});

it.each([
  { role: 'viewer' },
  { groupId: 7, siteId: null },
  { siteId: null, siteRoles: { 1: 'operator', 2: 'viewer' } },
  { siteId: 2, siteRoles: { 1: 'operator', 2: 'viewer' } },
] satisfies Parameters<typeof renderControl>[0][])('hides the action without write access to a supported scope (%j)', (scope) => {
  expect(renderControl(scope)).toBe('');
});

it('drops down from a toolbar button on the Topology page (D589)', () => {
  const html = renderControl({ menu: true, activeSiteIds: [1] });
  expect(html).toMatch(/^<div class="relative">/);
  expect(html).toContain('class="btn-secondary flex items-center gap-2"');
  expect(html).toContain('Manage alert pause');
  expect(html).toContain('sm:absolute sm:right-0');
});
