import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import Sidebar from './Sidebar';

function renderSidebar(route: string) {
  const client = new QueryClient();
  client.setQueryData(['devices'], [
    { device_type: 'router', status: 'online' },
    { device_type: 'switch', status: 'offline' },
    { device_type: 'wireless_ap', status: 'online' },
  ]);
  return renderToStaticMarkup(createElement(
    QueryClientProvider,
    { client },
    createElement(
      MemoryRouter,
      { initialEntries: [route] },
      createElement(Sidebar, { mobileOpen: false, onMobileClose: () => {} }),
    ),
  ));
}

it('marks only the matching device type as current when other filters are present', () => {
  const html = renderSidebar('/devices?status=online&type=SW');
  expect(html).toMatch(/<a\b[^>]*aria-current="page"[^>]*href="\/devices\?type=SW"/);
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
});

it('shows inventory, connectivity, access, and operations together on Dashboard', () => {
  const html = renderSidebar('/dashboard');
  expect(html).toContain('href="/sites"');
  expect(html).toContain('>Network Services<');
  expect(html).toContain('href="/credentials"');
  expect(html).toContain('href="/firmware"');
});

it('shows the active service beside the other sections when linked directly', () => {
  const html = renderSidebar('/network-services/dns');
  expect(html).toContain('href="/firmware"');
  expect(html).toMatch(/<a\b[^>]*aria-current="page"[^>]*href="\/network-services\/dns"/);
  expect(html).toContain('href="/dashboard"');
});

it('opens Security for its related pages and marks only the current sub-link', () => {
  const html = renderSidebar('/firewall-events');
  expect(html).toMatch(/aria-label="Collapse Security" aria-expanded="true"/);
  expect(html).toMatch(/<a\b[^>]*aria-current="page"[^>]*href="\/firewall-events"/);
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
});
