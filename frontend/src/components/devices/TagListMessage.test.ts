import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { useIsFleetAdmin } from '../../hooks/useCanWrite';
import TagListMessage from './TagListMessage';

vi.mock('../../hooks/useCanWrite', () => ({ useIsFleetAdmin: vi.fn() }));

it.each([true, false])('offers tag creation according to fleet admin access (%s)', (isFleetAdmin) => {
  vi.mocked(useIsFleetAdmin).mockReturnValue(isFleetAdmin);
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(TagListMessage, { status: 'success' })));

  expect(html).toContain('No tags yet.');
  if (isFleetAdmin) {
    expect(html).toContain('href="/settings?tab=tags"');
    expect(html).toContain('>Create a tag</a>');
  } else {
    expect(html).not.toContain('Create a tag');
  }
});

it.each([
  ['pending', 'Loading tags…'],
  ['error', 'Could not load tags.'],
] as const)('shows a %s message before offering tag creation', (status, message) => {
  vi.mocked(useIsFleetAdmin).mockReturnValue(true);
  expect(renderToStaticMarkup(createElement(TagListMessage, { status }))).toBe(message);
});
