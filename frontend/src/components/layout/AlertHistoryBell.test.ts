import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import type { AlertHistoryEntry } from '../../services/api';
import AlertHistoryBell from './AlertHistoryBell';

const previewKey = ['alert-history', 10];

function renderBell(client = new QueryClient(), supportsPopover = true) {
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(MemoryRouter, null, createElement(AlertHistoryBell, { supportsPopover })),
  ));
}

it('keeps the full alert message in a two-line preview with its device and time', () => {
  const client = new QueryClient();
  const entry: AlertHistoryEntry = {
    id: 1,
    event_type: 'device_offline',
    device_id: 17,
    device_name: 'West Campus edge',
    message: 'Router lost contact with the manager. The last successful poll was five minutes ago. Check the uplink if the device stays offline.',
    channels_notified: ['Network operations'],
    sent_at: '2026-12-14T09:30:00Z',
  };
  client.setQueryData(previewKey, [entry]);

  const html = renderBell(client);
  expect(html).toContain('Notifications');
  expect(html).toContain('line-clamp-2');
  expect(html).toContain(entry.message);
  expect(html).toContain(entry.device_name);
  expect(html).toContain(`dateTime="${entry.sent_at}"`);
  expect(html).toContain('tab=alerting#alert-history');
});

it('distinguishes an empty history from a request that has not finished', () => {
  expect(renderBell()).toContain('Loading alert history');

  const client = new QueryClient();
  client.setQueryData(previewKey, []);
  const html = renderBell(client);
  expect(html).toContain('No alert deliveries recorded yet.');
  expect(html).not.toContain('Loading alert history');
});

it('offers a retry when loading the alert history fails', async () => {
  const client = new QueryClient();
  await expect(client.fetchQuery({
    queryKey: previewKey,
    queryFn: () => Promise.reject(new Error('Unavailable')),
  })).rejects.toThrow('Unavailable');

  const html = renderBell(client);
  expect(html).toContain('Could not load alert history.');
  expect(html).toContain('Try again');
});

it('links to the same history on browsers without native popovers', () => {
  const html = renderBell(new QueryClient(), false);
  expect(html).toContain('href="/settings?tab=alerting#alert-history"');
  expect(html).not.toContain('popover=');
});
