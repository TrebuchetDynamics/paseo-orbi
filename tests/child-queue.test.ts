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
  const run = () => ports.process('demo', { kind: 'systemctl-show', slot: 1, unit: 'service' });
  return { ports, run, starts, peak: () => peak };
}

it('starts inventory immediately behind five slow Orbi reads and limits each tool to four', async () => {
  const { ports, run, starts } = fixture();
  const reads = Array.from({ length: 5 }, (_, i) =>
    ports['operations'].run(`/deploy-${i}/orbi`, [], 20000, { orbi: { deployHome: `/deploy-${i}` } }));
  reads.push(ports.hostInventory('runtime'));
  expect(starts).toEqual(['/deploy-0/orbi', '/deploy-1/orbi', '/deploy-2/orbi', '/deploy-3/orbi', 'systemctl']);
  reads.push(...Array.from({ length: 4 }, run));
  for (let i = 0; i < 5; i++) {
    reads.push(ports.process('demo', { kind: 'journalctl', slot: 1 }), ports.githubAccount('user'), ports.origin('/repo'));
  }
  for (const tool of ['systemctl', 'journalctl', 'gh', 'git']) {
    expect(starts.filter(command => command === tool)).toHaveLength(4);
  }
  await vi.advanceTimersByTimeAsync(200);
  expect(starts).toHaveLength(25);
  await vi.advanceTimersByTimeAsync(200);
  await Promise.all(reads);
});

it('finishes ten concurrent reads in batches of four, with manual inventory first in line', async () => {
  const { ports, run, peak } = fixture();
  const reads = Array.from({ length: 9 }, run);
  reads.push(ports.hostInventory('runtime', 10000, true));
  const all = expect(Promise.all(reads)).resolves.toHaveLength(10);
  await vi.advanceTimersByTimeAsync(600);
  await all;
  expect(peak()).toBe(4);
  expect(spawn.mock.calls[4][1][1]).toBe('list-units');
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

it.each(['systemctl', 'gh'])('counts waiting against the remaining %s deadline', async tool => {
  const { ports, run } = fixture();
  const running = Array.from({ length: 4 }, tool === 'systemctl' ? run : () => ports.githubAccount('user'));
  const read = tool === 'systemctl' ? ports.hostInventory('runtime', 300)
    : ports.process('demo', { kind: 'gh-api-get', resource: 'issue', issue: 1, page: 1 }, 300);
  const timedOut = expect(read).rejects.toThrow('process_timeout');
  await vi.advanceTimersByTimeAsync(400);
  await Promise.all([...running, timedOut]);
});

it('keeps FIFO order within both manual and background reads', async () => {
  const { ports, run } = fixture();
  const running = Array.from({ length: 4 }, run);
  const units = ['orbi-a@1.service', 'orbi-b@1.service', 'orbi-c@1.service', 'orbi-d@1.service'];
  const reads = units.map((unit, i) => ports.unitEnvironment(unit, i >= 2));
  await vi.advanceTimersByTimeAsync(400);
  await Promise.all([...running, ...reads]);
  expect(spawn.mock.calls.slice(4).map(([, args]) => args[2])).toEqual([units[2], units[3], units[0], units[1]]);
});
