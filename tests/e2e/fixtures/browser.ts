import { test as base, expect, type Page, type WebSocketRoute } from '@playwright/test';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { command, environment, sanitize, assertListenerOwned, type Identity } from '../harness';
import { requestBrowserLease } from '../browser-batches';
import { statusDocument } from '../../helpers/status';
import { provenance, pngSize, sha256 } from '../evidence.mjs';

export type LeaseHost = { initial: Identity; alias: string; profile: string; port: number; url: string; host: string; home: string; state: string; calls: string; env: NodeJS.ProcessEnv; cli: string; candidate: string; data: { configPath: string; toml: string } };
export type Lease = { root: string; input: { output: string; sha: string }; hosts: LeaseHost[] };
export async function state(host: LeaseHost, scenario: string) {
  const previous = JSON.parse(await readFile(host.state, 'utf8'));
  const status = statusDocument('Example/project', scenario === 'empty' ? [] : [[42, '84360d31']]);
  await writeFile(host.state, JSON.stringify({ ...previous, scenario, status }));
}
export const cli = async (host: LeaseHost, ...args: string[]) => {
  await assertListenerOwned(host);
  return command(process.execPath, [host.cli, '--host', host.host, 'plugin', ...args], host.env, host.candidate, 10000);
};
export async function configure(host: LeaseHost, kind: string) {
  const { rm } = await import('node:fs/promises');
  const { configPath, toml } = host.data;
  if (kind === 'unconfigured') await rm(configPath, { force: true });
  else await writeFile(configPath, kind === 'invalid' ? '[' : kind === 'mismatched-repo' ? toml.replace('"demo"', '"other"') : toml);
  await cli(host, 'reload', 'paseo-orbi');
}
export const test = base.extend<{ lease: Lease; errors: string[]; network: { blocked: Set<number>; sockets: WebSocketRoute[] } }>({
  network: async ({}, use) => { await use({ blocked: new Set(), sockets: [] }); },
  lease: async ({}, use, info) => {
    const path = process.env.PASEO_E2E_LEASE;
    if (!path) throw new Error('No owned harness lease; run the approved global setup, never target a default host.');
    const run = JSON.parse(await readFile(path, 'utf8'));
    const lease: Lease = run.batched ? await requestBrowserLease(path, info.project.name, info.title) : run;
    if (lease?.root === undefined || !Array.isArray(lease.hosts) || lease.hosts.length !== 2) throw new Error('Expected both owned fixture hosts');
    await use(lease);
  },
  browser: async ({ playwright, browserName }, use) => {
    const lease: Pick<Lease, 'root'> = JSON.parse(await readFile(process.env.PASEO_E2E_LEASE!, 'utf8'));
    const type = playwright[browserName];
    const env = environment(lease.root, join(lease.root, 'host-a-bin'), join(lease.root, 'browser-home'));
    // WebKit's pinned pw_run.sh needs system utilities; these are browser-only,
    // never added to the daemon's strict telemetry PATH. HOME/caches stay owned.
    env.PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;
    for (const path of [env.HOME, env.XDG_CONFIG_HOME, env.XDG_DATA_HOME, env.XDG_CACHE_HOME]) await mkdir(path!, { recursive: true });
    const browser = await type.launch({ executablePath: type.executablePath(), env: env as Record<string, string> });
    try { await use(browser); } finally { await browser.close(); }
  },
  context: async ({ browser, lease, network }, use) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, serviceWorkers: 'block', acceptDownloads: false });
    const allowed = (url: string) => { try { const u = new URL(url); return ['http:', 'ws:'].includes(u.protocol) && u.hostname === '127.0.0.1' && lease.hosts.some(h => String(h.port) === u.port); } catch { return false; } };
    await context.route('**/*', route => allowed(route.request().url()) ? route.continue() : route.abort('blockedbyclient'));
    await context.routeWebSocket('**/*', socket => { network.sockets.push(socket); if (allowed(socket.url()) && !network.blocked.has(Number(new URL(socket.url()).port))) socket.connectToServer(); else socket.close(); });
    try { await use(context); } finally { await context.close(); }
  },
  errors: [async ({ page, lease }, use, info) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(sanitize(error.message, [lease.root, process.cwd()])));
    page.on('console', message => { if (message.type() === 'error') errors.push(sanitize(message.text(), [lease.root, process.cwd()])); });
    try { await use(errors); }
    finally {
      await writeFile(join(lease.input.output, `${info.project.name}-${info.line}.browser.log`), errors.join('\n'));
      expect(errors, 'unexpected browser errors').toEqual([]);
      for (const host of lease.hosts) {
        const calls = (await readFile(host.calls, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
        expect(calls.every(call => call.allowed === true), 'observer attempted an unapproved command').toBe(true);
      }
    }
  }, { auto: true }],
});
export { expect };
export async function menu(page: Page) {
  const open = page.getByRole('button', { name: 'Open menu', exact: true }).first();
  if (await open.isVisible()) await open.click();
}
export async function navigate(page: Page, view: string) {
  await menu(page);
  await page.getByRole('button', { name: 'Orbi', exact: true }).click();
  const title = page.getByTestId('plugin-surface-title').filter({ visible: true });
  await expect(title).toHaveText('Orbi');
  if (view === 'home') await expect(page.getByTestId('orbi-board')).toBeVisible();
  const tab = view === 'services' ? 'Services' : view === 'home' ? 'Needs you' : 'Issues';
  const destination = page.getByRole('tab', { name: tab, exact: true });
  await destination.press('Enter');
  await expect(title).toHaveText('Orbi');
  await expect(destination).toHaveAttribute('aria-selected', 'true');
}
export async function select(page: Page, view: string) {
  if (view !== 'issues' && view !== 'issue-detail') return;
  await expect(page.getByTestId('orbi-issues')).toBeVisible();
  if (view === 'issue-detail') await openIssue(page, 'issues');
}
export async function openIssue(page: Page, from: string) {
  if (from === 'home') await page.getByRole('tab', { name: 'Issues' }).press('Enter');
  await page.getByRole('button', { name: /^#42 host-a synthetic issue 42/ }).press('Enter');
  await expect(page.getByTestId('plugin-surface-title').filter({ visible: true })).toHaveText('Issue #42');
  await expect(page.getByText('host-a synthetic issue 42', { exact: true })).toBeVisible();
}
export async function inspect(page: Page, view: string) {
  if (view === 'services') {
    await expect(page.getByTestId('orbi-family-orbi-demo')).toContainText('project · Stopped');
  } else {
    if (view !== 'issue-detail') await openIssue(page, view);
    await page.getByRole('button', { name: 'Show Run activity' }).press('Enter');
    await expect(page.getByText('Run 84360d31', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Show Diagnostics' }).press('Enter');
    const end = page.getByText('Dependencies: no open blockers observed', { exact: true });
    await end.scrollIntoViewIfNeeded(); await expect(end).toBeInViewport();
  }
}
export async function assertReadOnly(page: Page) {
  await expect(page.getByRole('button', { name: /^(Retry|Requeue|Merge|Approve|Restart|Stop service|Start|Stop|Disable|Enable)\b/i })).toHaveCount(0);
}
export async function refresh(page: Page, view: string) {
  const name = view === 'home' ? /^(Refresh|Retry)$/ : /^Refresh (issue page|selected issue)$/;
  await page.getByRole('button', { name, exact: true }).click();
}
export async function theme(page: Page, url: string, mode: string) {
  await page.goto(url);
  await menu(page);
  await page.getByTestId('sidebar-settings').click();
  await page.getByTestId('settings-sidebar').getByRole('button', { name: 'Appearance', exact: true }).click();
  const radio = page.getByRole('radio', { name: mode === 'dark' ? 'Dark' : 'Light', exact: true });
  await radio.click(); await expect(radio).toBeChecked();
  await page.goto(url);
}
export async function assertState(page: Page, view: string, scenario: string) {
  if (view === 'catalog') {
    const message = scenario === 'unconfigured' ? /No Orbi deployments found on/ : /Invalid configuration/;
    await expect(page.getByTestId('orbi-catalog')).toContainText(message); return;
  }
  if (view === 'services') {
    await expect(page.getByTestId('orbi-family-orbi-demo')).toContainText('project · Stopped'); return;
  }
  const status = scenario === 'stale' ? 'Stale' : scenario === 'unavailable' ? 'Unavailable' : scenario === 'partial' ? 'Partial' : null;
  if (view === 'home') {
    const needs = page.getByTestId('orbi-needs');
    if (status) await expect(needs).toContainText(status, { timeout: 65000 });
    if (scenario === 'empty') await expect(needs).toContainText('Nothing needs you.');
    if (scenario === 'available') {
      await expect(needs).toContainText('#43 host-a synthetic issue 43');
      await expect(needs).not.toContainText(/Stale|Partial|Unavailable/);
    }
    return;
  }
  const feature = page.getByTestId('orbi-issues');
  if (view === 'issue-detail' || scenario === 'partial') {
    await expect(page.getByTestId('plugin-surface-title').filter({ visible: true })).toHaveText('Issue #42');
    const heading = feature.getByRole('heading', { name: 'Issue #42' }).locator('..');
    if (status) await expect(heading).toContainText(status, { timeout: 65000 });
    else await expect(heading).toHaveText('Issue #42Refresh');
  } else if (status) await expect(feature.getByText(status, { exact: true })).toBeVisible({ timeout: 65000 });
  else await expect(feature.getByText('Current', { exact: true })).toHaveCount(0);
  if (scenario === 'empty') await expect(feature).toContainText('No issues on this observed page.');
  if (scenario === 'available') await expect(feature).toContainText('host-a synthetic issue 42');
}
export async function capture(page: Page, lease: Lease, browserVersion: string, c: { id: string; view: string; theme: string; scenario: string; viewport: { width: number; height: number }; supplemental?: boolean }) {
  await assertState(page, c.view, c.scenario);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1000); // real geometry settles after resize; no fake clocks
  const geometry = () => page.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight }));
  const before = await geometry(); await page.waitForTimeout(150); expect(await geometry()).toEqual(before);
  expect(before.width).toBeLessThanOrEqual(c.viewport.width);
  await expect(page.locator('body')).not.toContainText(/(?:SECRET|TOKEN|PROMPT|REASONING|PRIVATE)[A-Z_]*CANARY/);
  const path = `${c.id}.png`, bytes = await page.screenshot({ path: join(lease.input.output, path), fullPage: true });
  const size = pngSize(bytes); expect(size.width).toBe(c.viewport.width); expect(size.height).toBeGreaterThanOrEqual(c.viewport.height);
  const fixture = (await provenance()).find(p => p.profile === lease.hosts[0].profile);
  await writeFile(join(lease.input.output, `${c.id}.shot.json`), JSON.stringify({ ...c, path, pixelWidth: size.width, pixelHeight: size.height, sha256: sha256(bytes), pluginSha: lease.input.sha, dirty: false,
    daemonVersion: '0.15.4', appVersion: '0.15.4', playwrightVersion: '1.65.1', browser: 'chromium', browserVersion, deviceScaleFactor: 1,
    observedAt: new Date().toISOString(), hostAlias: 'host-a', fixture, expected: 'pass', observed: 'pass', inspection: null }, null, 2));
}
