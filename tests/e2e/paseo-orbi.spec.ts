import { readFile } from 'node:fs/promises';
import { test, expect, navigate, select, state, configure, refresh, inspect, assertReadOnly, assertState, cli } from './fixtures/browser';
import { views, scenarioViews, smokeTitle } from './evidence.mjs';
import { discoveryRead } from './harness';

for (const view of views) {
  test(smokeTitle(view), async ({ page, lease }) => {
    const host = lease.hosts[0]; await state(host, 'available'); await configure(host, 'available');
    await page.goto(host.url); await navigate(page, view); await select(page, view);
    await assertState(page, view, 'available');
    await page.setViewportSize({ width: 375, height: 667 });
    await assertReadOnly(page);
    if (view === 'issues') {
      const control = page.getByRole('button', { name: /^#42 / });
      await expect(control).toBeInViewport({ ratio: 1 });
      const field = page.getByLabel('Search issues or #number', { exact: true });
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
      let previous = -1;
      for (const item of [button(/^Select /), button('New issue'), field, page.getByTestId('orbi-issue-filters'), control]) {
        const { y } = (await item.boundingBox())!;
        expect(y).toBeGreaterThan(previous);
        previous = y;
      }
      await expect(page.getByLabel('Issue number', { exact: true })).toHaveCount(0);
      await field.fill('#42');
      await page.getByRole('button', { name: 'Open #42', exact: true }).click();
      await assertState(page, 'issue-detail', 'available');
      await expect(control).toHaveCount(0);
      await page.getByRole('tab', { name: 'Issues', exact: true }).click();
    }
    await inspect(page, view);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await assertReadOnly(page);
  });
}
for (const view of scenarioViews) {
  for (const scenario of ['empty', 'partial', 'unavailable', 'stale']) test(`${view}: ${scenario}, external repair and safe Refresh`, async ({ page, lease }) => {
    const host = lease.hosts[0];
    await state(host, scenario === 'stale' ? 'available' : scenario); await configure(host, 'available');
    await page.goto(host.url); await navigate(page, view); await select(page, view);
    if (scenario === 'partial' && view === 'issues') await page.getByRole('button', { name: /^#42 /, exact: true }).click();
    if (scenario === 'stale') { await assertState(page, view, 'available'); await state(host, 'stale'); await page.waitForTimeout(30100); await refresh(page, view); }
    await assertState(page, view, scenario);
    if (scenario !== 'empty') {
      const repair = view === 'home' ? /GitHub denied access|Some information is missing/
        : /Ask the operator to repair the daemon user's existing gh authentication|Repair access externally, then Refresh/;
      await expect(page.getByText(repair).first()).toBeVisible();
      await state(host, 'available'); // only fixture writer repairs; the observer never mutates
      await page.waitForTimeout(30100); await refresh(page, view);
      await assertState(page, scenario === 'partial' && view === 'issues' ? 'issue-detail' : view, 'available');
    }
  });
}
test('invalid, missing and mismatched configuration refuse telemetry', async ({ page, lease }) => {
  const host = lease.hosts[0];
  await state(host, 'available');
  for (const mode of ['invalid', 'unconfigured', 'mismatched-repo']) {
    const before = (await readFile(host.calls, 'utf8')).length;
    await configure(host, mode); await page.goto(host.url); await navigate(page, 'home');
    await assertState(page, 'catalog', mode);
    // The board must discover the service and its TOML before reporting the
    // problem. No deployment, repository, status or journal reads may follow.
    const reads = (await readFile(host.calls, 'utf8')).slice(before).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    expect(reads.some(call => call.name === 'systemctl' && call.args[1] === 'show')).toBe(true);
    expect(reads.filter(call => !call.allowed || !discoveryRead(call.name, call.args))).toEqual([]);
  }
  await configure(host, 'available'); await page.goto(host.url); await navigate(page, 'home');
  await assertState(page, 'home', 'available');
});
test('refresh coalesces, polls at 30 seconds and selection-only detail ages at 60 seconds', async ({ page, lease }) => {
  const host = lease.hosts[0]; await state(host, 'available'); await configure(host, 'available');
  await page.goto(host.url); await navigate(page, 'home'); await assertState(page, 'home', 'available');
  const count = async () => (await readFile(host.calls, 'utf8')).trim().split('\n').filter(Boolean).length;
  const before = await count(), start = Date.now();
  await page.waitForTimeout(31000);
  expect(Date.now() - start).toBeGreaterThanOrEqual(30000); expect(await count()).toBeGreaterThan(before);
  await state(host, 'late');
  const control = page.getByRole('button', { name: 'Refresh', exact: true });
  await control.click(); await expect(control).toBeDisabled();
  const during = await count(); await page.waitForTimeout(200);
  expect(await count() - during).toBeLessThanOrEqual(2);
  await expect(control).toBeEnabled();
  await state(host, 'available'); await navigate(page, 'issue-detail'); await select(page, 'issue-detail');
  await assertState(page, 'issue-detail', 'available');
  const heading = page.getByTestId('orbi-issues').getByRole('heading', { name: 'Issue #42' }).locator('..');
  await expect(heading).not.toContainText(/Current|Updated just now/);
  const agingStart = Date.now();
  await page.waitForTimeout(60100);
  expect(Date.now() - agingStart).toBeGreaterThanOrEqual(60000);
  await expect(heading).toContainText('Stale · Updated 1 min ago');
  await expect(page.getByText('host-a synthetic issue 42', { exact: true })).toBeVisible();
});
test('two hosts with identical labels/IDs: selected detail/page, late result, no fallback and disconnect/reconnect', async ({ page, lease, network }) => {
  const [a, b] = lease.hosts;
  for (const host of [a, b]) { await state(host, 'available'); await configure(host, 'available'); }
  await page.goto(a.url);
  await page.getByTestId('sidebar-settings').click();
  await page.getByTestId('settings-host-picker').click(); await page.getByTestId('settings-add-host').click();
  await page.getByRole('button', { name: 'Direct connection', exact: true }).click();
  await page.getByTestId('direct-host-input').fill('127.0.0.1'); await page.getByTestId('direct-port-input').fill(String(b.port)); await page.getByTestId('direct-host-submit').click();
  await expect(page.getByTestId('add-host-modal')).toHaveCount(0, { timeout: 30000 });
  // Rename via actual host settings. Both labels and deployment IDs intentionally collide.
  await page.getByTestId('settings-host-picker').click();
  const options = page.locator('[data-testid^="settings-host-picker-item-"]');
  await expect(options).toHaveCount(2);
  const ids = await options.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-testid')!));
  await page.keyboard.press('Escape');
  let primaryIndex = -1, secondaryIndex = -1;
  for (const [index, id] of ids.entries()) {
    await page.getByTestId('settings-host-picker').click(); await page.getByTestId(id).click();
    await page.getByTestId('settings-host-section-connections').click();
    const connection = await page.getByTestId('host-page-connections-card').innerText();
    if (connection.includes(`:${a.port}`)) primaryIndex = index;
    if (connection.includes(`:${b.port}`)) secondaryIndex = index;
    await page.getByTestId('host-page-label-edit-button').click(); await page.getByTestId('host-page-rename-modal-input').fill('Qualification'); await page.getByTestId('host-page-rename-modal-submit').click();
  }
  expect(primaryIndex).toBeGreaterThanOrEqual(0); expect(secondaryIndex).toBeGreaterThanOrEqual(0);
  await page.goto(a.url); await navigate(page, 'issues');
  await page.getByTestId('plugin-host-filter-trigger').click(); await page.getByRole('button', { name: 'Qualification', exact: true }).nth(primaryIndex).click();
  await select(page, 'issues');
  await page.getByRole('button', { name: /^#42 /, exact: true }).click();
  await expect(page.getByText(/Reported run: 84360d31/).first()).toBeVisible();
  await page.getByRole('tab', { name: 'Issues', exact: true }).click();
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.getByText(/^Page 2$/)).toBeVisible();
  await state(a, 'late'); await page.getByRole('button', { name: /^#142 /, exact: true }).click();
  await page.getByTestId('plugin-host-filter-trigger').click();
  const choices = page.getByRole('button', { name: 'Qualification', exact: true }); await expect(choices).toHaveCount(2); await choices.nth(secondaryIndex).click();
  // Detail is now a route, not an inline selection. Return to the new host's list.
  await page.getByRole('tab', { name: 'Issues', exact: true }).click();
  await expect(page.getByText(/host-b synthetic issue 42/).first()).toBeVisible();
  await expect(page.getByText(/^Page 2$/)).toHaveCount(0); // local selection identity, not just cache keys
  // A detail request reads issue, comments, then dependencies sequentially. Wait
  // for its final delayed stand-in to complete, not merely the first 1.8s read.
  await expect.poll(async () => (await readFile(a.calls, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).some(call =>
    call.scenario === 'late' && call.phase === 'completed' && call.args.at(-1) === 'repos/Example/project/issues/142/dependencies/blocked_by?per_page=100&page=1'
  )).toBe(true);
  await page.waitForTimeout(1000); // permit the real RPC/React delivery after the last process exits
  await expect(page.getByText(/host-a synthetic issue/)).toHaveCount(0);
  const beforeA = (await readFile(a.calls, 'utf8')).length;
  network.blocked.add(b.port);
  for (const socket of network.sockets) if (Number(new URL(socket.url()).port) === b.port) await socket.close();
  await expect(page.getByText(/Selected host is offline|Plugin host is offline/).first()).toBeVisible({ timeout: 30000 });
  await page.waitForTimeout(1000);
  await expect(page.getByTestId('orbi-issues').getByRole('button', { name: 'Refresh issue page', exact: true }).last()).toBeDisabled();
  expect((await readFile(a.calls, 'utf8')).length).toBe(beforeA);
  network.blocked.delete(b.port);
  await expect(page.getByText(/Selected host is offline|Plugin host is offline/)).toHaveCount(0, { timeout: 30000 });
  await refresh(page, 'issues'); await expect(page.getByText(/host-b synthetic issue 42/).first()).toBeVisible();
  // Removal/disposal is performed by global teardown on each explicit owned host.
  expect(JSON.parse(await cli(b, 'ls', 'paseo-orbi', '--json'))[0].status).toBe('running');
});
