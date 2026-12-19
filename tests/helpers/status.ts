// orbi status --json v1, public-contracts.mdx at 69e9cfe.
export function statusDocument(repo = 'Example/project', runs: [number, string][] = [[162, 'c7aa0bbb']]) {
  return { version: 1, capacity: 2, slots: [
    { slot: 1, held: !!runs.length, pid: runs.length ? 912345 : null, repo: runs.length ? repo : null, issue: runs[0]?.[0] ?? null },
    { slot: 2, held: false, pid: null, repo: null, issue: null },
  ], repositories: [{ repo, base: { branch: 'main', sha: 'a'.repeat(40) }, confirmed: null,
    active: runs.map(([number, run_id]) => ({ number, title: `Issue ${number}`, url: `https://github.com/${repo}/issues/${number}`, state: 'open', labels: ['ai-in-progress'],
      observations: [{ run_id, session_id: 'status-session', at: '2026-11-14T23:00:00Z', kind: 'read', target: 'server/fleet.ts' }] })),
    ready: { number: 163, title: 'Next' }, result: { number: 161, title: 'Done', url: `https://github.com/${repo}/issues/161` },
  }] };
}
