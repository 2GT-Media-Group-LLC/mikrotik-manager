import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../types';
import SettingsPage from './SettingsPage';

const auth = vi.hoisted(() => ({ user: null as User | null }));
const admin: User = { id: 1, username: 'test-admin', role: 'admin' };
vi.mock('../store/authStore', () => ({
  useAuthStore: (select?: (state: typeof auth) => unknown) => select ? select(auth) : auth,
}));

function renderSettings(section = '', settings: Record<string, unknown> | null = {}, passwordLogin = true) {
  const client = new QueryClient();
  if (settings) client.setQueryData(['settings'], settings);
  client.setQueryData(['login-hints'], { password_login: passwordLogin });
  client.setQueryData(['time-format-preference', auth.user?.id], { preference: 'system', system_default: '24h' });
  const html = renderToStaticMarkup(
    createElement(QueryClientProvider, { client },
      createElement(MemoryRouter, { initialEntries: [`/settings${section ? `?tab=${section}` : ''}`] },
        createElement(SettingsPage),
      ),
    ),
  );
  client.clear();
  return html;
}

beforeEach(() => {
  auth.user = admin;
});

describe('settings navigation', () => {
  it.each(['general', 'devicebackups', 'alerting', 'users'])('uses the shared settings sheet for %s', (tab) => {
    const markup = renderSettings(tab);
    const sheets = [...markup.matchAll(/<article\b[^>]*class="(settings-sheet[^"]*)"[^>]*>/g)];
    expect(sheets.map((sheet) => sheet[1])).toEqual(['settings-sheet']);
    expect(markup).toContain('aria-labelledby="settings-panel-title"');
    expect(markup).not.toContain('class="card ');
  });

  it('puts Automation descriptions directly below their headings', () => {
    const headings = [...renderSettings('automation').matchAll(/<h3\b[^>]*>([^<]+)<\/h3><p\b[^>]*>[^<]+/g)]
      .map(([, heading]) => heading);
    expect(headings).toEqual(expect.arrayContaining(['API Tokens', 'Outbound Webhooks', 'Scheduled Reports']));
  });

  it('lists every settings group directly and links back to the app', () => {
    const html = renderSettings();
    const nav = html.match(/<nav\b[^>]*aria-label="Settings sections"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
    expect(nav).toContain('tab=users');
    expect(nav).toContain('tab=devicebackups');
    expect(nav).toContain('tab=platformbackup');
    expect(nav).not.toContain('<details');
    expect(html.match(/<a\b[^>]*href="\/"[^>]*>.*?Back to app<\/a>/g)).toHaveLength(1);
  });

  it.each(['', 'general', 'unknown'])('lands on Preferences from the default or legacy tab "%s"', (tab) => {
    const html = renderSettings(tab);
    expect(html).toMatch(/<h2\b[^>]*>Preferences<\/h2>/);
    expect(html).toContain('My Time Format');
    expect(html).not.toContain('Default Time Format');
    expect(html).not.toContain('Scheduling Time Zone');
  });

  it('associates visible help text with all preference controls', () => {
    const html = renderSettings();
    const preferenceDescriptions = [...html.matchAll(/(?:role="radiogroup"|id="time-format"|aria-label="Custom accent color")[^>]*aria-describedby="([^"]+)"/g)]
      .map(([, id]) => id);
    const visibleDescriptions = [...html.matchAll(/<p\b[^>]*id="([^"]+)"[^>]*>[^<]+<\/p>/g)]
      .map(([, id]) => id);
    expect(preferenceDescriptions).toHaveLength(8);
    expect(visibleDescriptions).toEqual(expect.arrayContaining(preferenceDescriptions));
  });

  it.each([
    ['security', 'Sign-in'],
    ['users', 'Users'],
    ['sso', 'SSO / OIDC'],
    ['certificate', 'Certificate'],
    ['sshkeys', 'SSH Keys'],
    ['audit', 'Audit Log'],
    ['poller', 'Polling'],
    ['alerting', 'Alerting'],
    ['automation', 'Automation'],
    ['firewalllogs', 'Firewall Logs'],
    ['dns', 'DNS Logs'],
    ['tags', 'Tags'],
    ['maintenance', 'Maintenance'],
    ['health', 'MikroMan Health'],
    ['platformbackup', 'Server Backup'],
    ['darksite', 'Local-Only Mode'],
    ['ai', 'AI Connections'],
  ])('preserves the %s deep link', (tab, heading) => {
    const html = renderSettings(tab);
    expect(html.match(/<h2\b[^>]*>([^<]*)<\/h2>/)?.[1]).toBe(heading);
    const currentLinks = html.match(/<a\b[^>]*aria-current="page"[^>]*>/g);
    expect(currentLinks).toHaveLength(1);
    expect(currentLinks?.[0]).toContain(`href="/settings?tab=${tab}"`);
    expect(html).toContain(`<option value="${tab}" selected="">`);
  });

  it.each([
    ['poller', 'Polling Intervals', 'MAC Scan'],
    ['loginlimits', 'Each IP address gets a set number of sign-in attempts', 'login_rate_limit_max'],
    ['changesafety', 'Configuration Snapshots', 'Change Guard'],
    ['devicebackups', 'Scheduled Backups', 'Include Passwords and Keys in Backups'],
    ['defaults', 'Scheduling Time Zone', 'Default Time Format'],
    ['defaults', 'Session Search Limit', 'session-search-limit'],
    ['retention', 'Events retention', 'DNS lookup retention'],
  ])('puts the former General controls in %s', (tab, firstControl, secondControl) => {
    const html = renderSettings(tab);
    expect(html).toContain(firstControl);
    expect(html).toContain(secondControl);
    expect(html).not.toContain('My Time Format');
  });

  it('waits for loaded values before showing an editable settings panel', () => {
    const html = renderSettings('changesafety', null);
    expect(html).toContain('Loading settings…');
    expect(html).not.toContain('role="switch"');
  });
});

describe('settings access', () => {
  it('shows fleet operators a read-only panel and omits SSH Keys', () => {
    auth.user = { ...admin, role: 'operator' };
    const html = renderSettings('changesafety');
    expect(html).toContain('Read-only. Only fleet administrators');
    expect(html).not.toContain('tab=sshkeys');
    expect(html).toMatch(/role="switch"[^>]*aria-label="Protect risky changes"[^>]*disabled=""/);
    expect(renderSettings('sshkeys')).toMatch(/<h2\b[^>]*>Preferences<\/h2>/);
    expect(renderSettings('general')).not.toContain('Read-only.');
  });

  it.each([
    { role: 'viewer' as const },
    { role: 'operator' as const, siteRoles: { '1': 'operator' as const } },
  ])('keeps viewers and site-scoped accounts in My Account', (access) => {
    auth.user = { ...admin, ...access };
    const html = renderSettings('platformbackup');
    expect(html).toMatch(/<h2\b[^>]*>Preferences<\/h2>/);
    expect(html).not.toContain('tab=platformbackup');
    expect(html).not.toContain('Appearance');
    expect(html).toContain('My Time Format');
  });

  it('retains the sign-in deep link when password login is disabled', () => {
    const html = renderSettings('security', {}, false);
    expect(html).toContain('Password sign-in is turned off');
    expect(html).not.toContain('Change My Password');
  });
});
