import { test, theme, navigate, select, state, configure, refresh, inspect, capture, assertState } from './fixtures/browser';
import { matrix } from './evidence.mjs';

for (const c of matrix) test(`screenshot ${c.id}`, async ({ page, browser, lease }) => {
  const host = lease.hosts[0];
  if (c.scenario === 'unconfigured') {
    // Global setup owns this case's dedicated pair with no readable TOML.
    await theme(page, host.url, c.theme); await navigate(page, 'home');
    await page.setViewportSize(c.viewport);
    await capture(page, lease, browser.version(), c);
    return;
  }
  await state(host, c.scenario === 'stale' ? 'available' : c.scenario);
  await configure(host, c.scenario === 'mismatched-repo' ? c.scenario : 'available');
  await theme(page, host.url, c.theme);
  await navigate(page, c.view === 'catalog' ? 'home' : c.view);
  if (c.view !== 'catalog') await select(page, c.view);
  if (c.scenario === 'partial' && c.view === 'issues') await page.getByRole('button', { name: /^#42 /, exact: true }).click();
  if (c.scenario === 'stale') {
    await assertState(page, c.view, 'available');
    await state(host, 'stale');
    // Real server cache has a 30-second TTL. Failed read retains the prior success.
    await page.waitForTimeout(30100); await refresh(page, c.view);
  }
  await page.setViewportSize(c.viewport);
  await capture(page, lease, browser.version(), c);
  // Full-page PNG cannot expand nested RN ScrollViews. Also retain reachable detail/end images.
  if (c.scenario === 'available' && c.viewport.width === 375) {
    await inspect(page, c.view);
    const view = c.view === 'services' ? 'services' : 'issue-detail';
    await capture(page, lease, browser.version(), { ...c, view, id: `${c.id}-scrolled-detail`, supplemental: true });
  }
});
