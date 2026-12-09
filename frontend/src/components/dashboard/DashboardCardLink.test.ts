import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import DashboardCardLink from './DashboardCardLink';

it('renders a card title as a heading with a native link and decorative chevron', () => {
  const html = renderToStaticMarkup(createElement(
    MemoryRouter,
    null,
    createElement(DashboardCardLink, { to: '/traffic', title: 'Top Talkers' }),
  ));

  expect(html).toMatch(/^<h2\b.*<a\b[^>]*href="\/traffic"[^>]*>Top Talkers<svg\b[^>]*aria-hidden="true"/);
});
