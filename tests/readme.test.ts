import { existsSync, readFileSync, statSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8');
const page = read('README.md');

it('introduces Orbi in a search snippet and orders the product sections', () => {
  const [title, tagline] = page.split(/\n+/);
  expect(title).toBe('# Orbi for Paseo');
  expect(tagline.length).toBeLessThanOrEqual(160);
  for (const term of ['Paseo', 'Orbi', 'AI coding agent', 'GitHub issues', 'pull requests', 'desktop', 'phone']) {
    expect(tagline).toContain(term);
  }
  expect(page.match(/^#{1,3} .+$/gm)).toEqual([
    '# Orbi for Paseo', '## What it does', '### Features', '## How it works', '## Quick start',
    '## Requirements and compatibility', '## Security and permissions', '## FAQ',
    '### What is Orbi?', '### What is Paseo?', '### Does it work on my phone?',
    '### Do I need a configuration file?', '### Why does an issue show “Needs you”?',
    '### Which Orbi versions work?', '### Can it start or stop Orbi?',
    '## Documentation', '## Contributing', '## Project status',
  ]);
  expect(page).toContain('`>0.15.0`');
  expect(page).not.toMatch(/NOT_RUN|875c69a|\/home\/|Service controls are unavailable/);
});

it('links to real files and headings and describes every image', () => {
  const images: string[] = [];
  for (const [, alt, href] of page.matchAll(/!\[([^\]\n]*)\]\(([^)]*)\)/g)) {
    expect(alt.trim(), href).not.toBe('');
    if (!/^https?:/.test(href)) images.push(href);
  }
  // Match destinations separately so a linked badge checks both URLs.
  for (const [, href] of page.matchAll(/\]\(([^)]*)\)/g)) {
    expect(href.trim()).not.toBe('');
    expect(href).not.toContain('github.com/TrebuchetDynamics/paseo-orbi/blob/main/');
    if (/^https?:/.test(href)) continue;
    const [file, anchor] = decodeURI(href).split('#');
    const path = file || 'README.md';
    expect(existsSync(path), href).toBe(true);
    if (anchor && path.endsWith('.md')) {
      const headings = [...read(path).matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) =>
        heading.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-'));
      expect(headings, href).toContain(anchor);
    }
  }
  for (const image of images) expect(statSync(image).size, image).toBeLessThanOrEqual(400_000);
  if (images.length) expect(images.sort()).toEqual(['docs/images/home.png', 'docs/images/issue.png', 'docs/images/services.png']);
});

// Snapshot from gh issue view. Move controls to completed as they ship.
const completed = {
  208: 'Command Center', 211: 'GitHub account and budget', 212: 'Auto-discovery',
  213: 'Start, stop, update and resize deployments', 214: 'Create a deployment',
  215: 'Queue, unqueue and retry', 216: 'Answer questions', 221: 'Create a GitHub issue',
  222: 'Suggest issues', 223: 'Manage deliveries', 224: 'Amend, split and fix-base',
  225: 'Deployment settings and bulk updates', 226: 'Health and cleanup',
  227: 'Remove a deployment',
};
const open: Record<number, string> = {};

it('matches each feature status to its tracked issue', () => {
  const table = page.split('### Features')[1]?.split('\n## ')[0] ?? '';
  const rows = table.split('\n').filter(line => line.startsWith('|')).slice(2)
    .map(line => line.split('|').slice(1, -1).map(cell => cell.trim()));
  const expected = new Map(['Needs you', 'Running now / Waiting / Next up / Recently merged', 'Issue detail',
    'Services', ...Object.values(completed)].map(name => [name, 'Available']));
  for (const [issue, name] of Object.entries(open)) expected.set(name, `Coming — #${issue}`);
  expect(rows).toHaveLength(expected.size);
  for (const [name, description, status] of rows) {
    expect(description).toBeTruthy();
    expect(status, name).toBe(expected.get(name));
    expected.delete(name);
  }
  expect(expected.size).toBe(0);
});
