/**
 * Accessibility check for every surface: render it against the demo fixture and run axe-core.
 *
 * jsdom has no layout, so axe cannot compute colour contrast here; that rule is off and contrast
 * relies on Atlassian design tokens, which are specified to meet WCAG AA in both themes.
 * Everything else axe checks (names, roles, labels, landmarks, headings, ARIA) runs as normal.
 */
import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { data } from './fixtures';

vi.mock('@forge/bridge', () => ({
  invoke: async (key: string) => ({ ok: true, data: data[key] ?? null }),
  view: { theme: { enable: async () => undefined }, getContext: async () => ({ moduleKey: 'retract-home' }) },
  router: { open: async () => undefined },
  realtime: { subscribeGlobal: async () => ({ unsubscribe: async () => undefined }) },
}));

const { Home } = await import('../src/surfaces/Home');
const { RequestPanel } = await import('../src/surfaces/RequestPanel');
const { Byline } = await import('../src/surfaces/Byline');
const { Settings } = await import('../src/surfaces/Settings');

async function violations(): Promise<string[]> {
  const res = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  return res.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
}

afterEach(cleanup);

describe('accessibility', () => {
  it('global page: list, ribbon, exposures and drafts', async () => {
    render(<Home />);
    await screen.findAllByText(/HELP-120/, {}, { timeout: 5000 });
    expect(await violations()).toEqual([]);
  });

  it('request panel', async () => {
    render(<RequestPanel />);
    await screen.findAllByText(/within 30 days/, {}, { timeout: 5000 });
    expect(await violations()).toEqual([]);
  });

  it('Confluence byline: changed facts and the three choices', async () => {
    render(<Byline />);
    await screen.findAllByRole('button', { name: /It was wrong/ }, { timeout: 5000 });
    expect(await violations()).toEqual([]);
  });

  it('settings', async () => {
    render(<Settings />);
    await screen.findByRole('button', { name: /Save settings/ }, { timeout: 5000 });
    expect(await violations()).toEqual([]);
  });
});
