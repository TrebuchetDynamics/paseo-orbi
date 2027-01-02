import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { boundedWait, monotonic } from './harness';

type Batch = { id: string; browser: string; mode: 'available' | 'unconfigured'; titles: string[] };
type Active = { lease: unknown; close(): Promise<void> };
const plan = async (): Promise<Batch[]> => (await import(new URL('./evidence.mjs', import.meta.url).href)).browserBatches;

// Only an empty marker for a predeclared group crosses from the single worker
// to global setup. A worker cannot supply paths, commands or launch settings.
export async function requestBrowserLease(path: string, browser: string, title: string) {
  const batch = (await plan()).find(b => b.browser === browser && b.titles.includes(title));
  if (!batch) throw new Error('Unknown browser qualification case');
  const directory = dirname(path);
  const request = join(directory, batch.id + '.request');
  try { await writeFile(request, '', { flag: 'wx', mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  let lease: unknown;
  await boundedWait(async () => {
    const files = await readdir(directory);
    if (files.includes('failed') || files.includes(batch.id + '.closed')) throw new Error('Browser batch failed or already closed');
    const file = batch.id + '.json';
    if (!files.includes(file)) return false;
    lease = JSON.parse(await readFile(join(directory, file), 'utf8'));
    return true;
  }, 120000); // never extend a scenario's existing two-minute limit
  return lease;
}

// The Playwright parent keeps the live collectors and spawn references even
// when a test worker exits. Never recycle a registration slot or a host home.
export async function serveBrowserBatches(directory: string, open: (batch: Batch) => Promise<Active>) {
  const batches = await plan();
  await mkdir(directory, { mode: 0o700 });
  const receipts: { id: string; status: 'pass' }[] = [];
  let active: (Active & { id: string }) | undefined;
  let closing = false, failure: unknown;
  const closeActive = async () => {
    const current = active;
    if (!current) return;
    active = undefined;
    await current.close();
    receipts.push({ id: current.id, status: 'pass' });
    await rename(join(directory, current.id + '.request'), join(directory, current.id + '.closed'));
    await unlink(join(directory, current.id + '.json'));
  };
  const deadline = monotonic() + 20 * 60 * 1000;
  const run = async () => {
    try {
      while (!closing) {
        if (monotonic() >= deadline) throw new Error('Browser batch deadline exceeded');
        const files = await readdir(directory);
        const requests = batches.filter(b => files.includes(b.id + '.request') && b.id !== active?.id);
        if (requests.length > 1) throw new Error('Concurrent browser batch requests');
        if (!requests.length) { await pause(100); continue; }
        const batch = requests[0];
        const marker = await lstat(join(directory, batch.id + '.request'));
        if (!marker.isFile() || marker.size !== 0 || receipts.some(r => r.id === batch.id)) throw new Error('Invalid or replayed browser batch request');
        await closeActive();
        if (closing) break;
        active = { ...await open(batch), id: batch.id };
        const file = join(directory, batch.id + '.json');
        await writeFile(file + '.tmp', JSON.stringify(active.lease), { mode: 0o600, flag: 'wx' });
        await rename(file + '.tmp', file);
      }
    } catch (error) {
      failure = error;
      await writeFile(join(directory, 'failed'), '', { flag: 'wx' }).catch(() => {});
    } finally {
      try { await closeActive(); }
      catch (error) { failure = failure ? new AggregateError([failure, error], 'Browser batch and cleanup failed') : error; }
    }
  };
  const done = run();
  return async () => {
    closing = true;
    await done;
    if (failure) throw failure;
    return receipts;
  };
}
