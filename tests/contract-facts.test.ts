import { afterEach, describe, it, expect } from 'vitest';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { contractFacts } from '../server/contract-facts';
import { ConfigRepository } from '../server/config';
import { fixture } from './helpers/fixtures';

const cleanups: (() => unknown)[] = [];
async function setup() { const f = await fixture('v0765'); cleanups.push(f.cleanup); return f; }
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

describe('public label contract', () => {
  it('admits a deployment with only public labels, without an engine checkout', async () => {
    const f = await setup();
    await rm(f.source, { recursive: true });
    await f.save([{ ...f.entry, adapter: 'next', engineSourcePath: undefined }]);
    expect(await contractFacts(f.root)).toMatchObject({ ok: true, facts: expect.arrayContaining(['label queue=ai-ready', 'reserved bug=bug']) });
    expect((await ConfigRepository.load(f.authorization)).catalog().entries[0].status).toBe('available');
  });

  it.each([
    [null, 'src/orbi/labels.toml: read_failed'],
    ['[', 'labels.toml: unparseable TOML'],
    ['', 'labels.toml: no [[label]] entries'],
    ['[[label]]\nrole="queue"\nname="bad name"', 'labels.toml: invalid label name for queue'],
    ['[[label]]\nrole="queue"\nname="a"\n'.repeat(2), 'labels.toml: duplicate label role queue'],
  ])('refuses invalid public data: %s', async (text, reason) => {
    const f = await setup();
    if (text === null) await rm(f.labelsPath); else await writeFile(f.labelsPath, text);
    expect(await contractFacts(f.root)).toMatchObject({ ok: false, reason });
    const config = await ConfigRepository.load(f.authorization);
    expect(config.catalog().entries[0].status).toBe('invalid_config');
    expect(() => config.resolve('demo')).toThrow('deployment_unavailable');
  });

  it('reads role names from data, ignoring presentation fields', async () => {
    const f = await setup();
    await writeFile(f.labelsPath, '[[label]]\nrole="queue"\nname="ai-queued"\ncolor="000000"');
    expect(await contractFacts(f.root)).toMatchObject({ ok: true, facts: ['label queue=ai-queued'] });
  });
});
