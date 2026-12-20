import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { ReadPorts } from '../server/read-ports';
import type { ConfigRepository } from '../server/config';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn }));
afterEach(() => { vi.useRealTimers(); spawn.mockReset(); });

function fixture(duration = 200) {
  vi.useFakeTimers();
  const ports = new ReadPorts({ resolve: () => ({ capacity: 1, unitName: null }) } as unknown as ConfigRepository);
  const starts: string[] = [];
  let active = 0, peak = 0;
  spawn.mockImplementation((command: string) => {
    starts.push(command);
    peak = Math.max(peak, ++active);
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
    setTimeout(() => { active--; child.emit('close', 0); }, duration);
    return child;
  });
  const run = () => ports.process('demo', { kind: 'journalctl', slot: 1 });
  return { ports, run, starts, peak: () => peak };
}

it('finishes ten concurrent reads in batches of four, with manual inventory first in line', async () => {
  const { ports, run, starts, peak } = fixture();
  const reads = Array.from({ length: 9 }, run);
  reads.push(ports.hostInventory('runtime', 10000, true));
  const all = expect(Promise.all(reads)).resolves.toHaveLength(10);
  await vi.advanceTimersByTimeAsync(600);
  await all;
  expect(peak()).toBe(4);
  expect(starts[4]).toBe('systemctl');
  expect(vi.getTimerCount()).toBe(0);
});

it('expires at 15 seconds, removes the waiter and rejects remaining work on disposal', async () => {
  const { ports, starts } = fixture(18000);
  const run = () => ports['operations'].run('orbi', [], 20000, { orbi: { deployHome: '/' } });
  const running = Array.from({ length: 4 }, run);
  const expired = vi.fn();
  const waiting = run().catch(expired);
  await vi.advanceTimersByTimeAsync(14999);
  expect(expired).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await waiting;
  expect(expired).toHaveBeenCalledWith(expect.objectContaining({ code: 'process_limit' }));
  const queued = expect(run()).rejects.toThrow('disposed');
  const stopped = running.map(read => expect(read).rejects.toThrow('disposed'));
  const done = ports.dispose();
  await queued;
  await vi.advanceTimersByTimeAsync(3000);
  await Promise.all([...stopped, done]);
  expect(starts).toHaveLength(4);
  expect(vi.getTimerCount()).toBe(0);
});

it('counts waiting against remaining inventory and GitHub deadlines', async () => {
  const { ports, run } = fixture();
  const running = Array.from({ length: 4 }, run);
  const inventory = expect(ports.hostInventory('runtime', 300)).rejects.toThrow('process_timeout');
  const github = expect(ports.process('demo', { kind: 'gh-api-get', resource: 'issue', issue: 1, page: 1 }, 300))
    .rejects.toThrow('process_timeout');
  await vi.advanceTimersByTimeAsync(400);
  await Promise.all([...running, inventory, github]);
});

it('keeps FIFO order within both manual and background reads', async () => {
  const { ports, run, starts } = fixture();
  const running = Array.from({ length: 4 }, run);
  const reads = [...running, ports.origin('/repo'), run(), ports.hostInventory('runtime', 10000, true),
    ports.process('demo', { kind: 'gh-api-get', resource: 'issue', issue: 1, page: 1 }, 10000, true)];
  await vi.advanceTimersByTimeAsync(400);
  await Promise.all(reads);
  expect(starts.slice(4)).toEqual(['systemctl', 'gh', 'git', 'journalctl']);
});
