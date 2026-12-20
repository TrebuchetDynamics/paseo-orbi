import { readdirSync, readFileSync } from 'node:fs';
import { Problem } from '../shared/common';
import { InventoryProblem } from '../shared/services';
import { expect, it } from 'vitest';
import { problemText, actionText, explainReasonText, failureText, freshnessText, labelText, questionClassText, stageText } from '../shared/copy';

// Orbi 69e9cfe: workflow failure table and public-contracts explain v3.
const failures = ['github_transient', 'provider_quota', 'tests_failed', 'review_budget_exhausted', 'human_decision_required',
  'base_branch_missing', 'base_branch_changed', 'base_ci_red', 'checks_permission_missing', 'credential_missing',
  'provider_balance', 'release_failed', 'no_commit_delivered', 'no_file_change', 'attachment_unavailable', 'pr_body_fixes_missing', 'unclassified'];
const resume = ['held_by_live_runner', 'closed', 'no_local_run_state', 'other_executor_live', 'scene_foo', 'waiting_for_idle_runner',
  'checks_pending', 'scene_human_review_wait', 'scene_pending', 'no_valid_run_state', 'repo_config_invalid', 'scene_invalid', 'terminally_retained'];
const claim = ['closed', 'not_queued', 'in_delivery', 'outside_active_milestone', 'held_by_live_runner', 'epic_not_claimed', 'release_milestone_incomplete', 'blocked_by'];

it('explains every documented reason, action and decision in plain sentences', () => {
  for (const [format, codes] of [
    [failureText, failures], [explainReasonText, [...resume, ...claim]],
    [questionClassText, ['pick_best', 'missing_info', 'authority']],
    [actionText, ['requeue', 'wait_quota', 'fix_ticket', 'check_credentials', 'decide', 'top_up_balance']],
  ] as const) {
    for (const code of codes) expect(format(code), code).toMatch(/^[A-Z][^_]+\.$/);
    for (const code of ['new_code', 'constructor']) expect(format(code)).toBe(`Unknown reason (${code})`);
  }
  expect(failureText('provider_balance')).toContain('out of funds');
  expect(actionText('top_up_balance')).toBe('Top up the model provider account.');
  expect(explainReasonText({ code: 'scene_foo' })).toBe('Orbi cannot resume from the saved state.');
  expect(explainReasonText('scene_human_review_wait')).toMatch(/human review/i);
  expect(explainReasonText('epic_not_claimed')).toContain('Orbi skips epics');
});

it('names all label roles and progress stages', () => {
  for (const role of ['queue', 'in_progress', 'pr_opened', 'fix_needed', 'merged', 'blocked', 'awaiting_merge', 'priority',
    'epic', 'release', 'content_only', 'ops_only', 'human_review', 'needs_detail']) expect(labelText(role)).toMatch(/^[A-Z][^_]+$/);
  for (const step of ['starting', 'implement', 'review', 'checks', 'merge', 'release']) expect(stageText(step)).toMatch(/^[A-Z][^_]+$/);
  expect(stageText(null)).toBe('Stage unknown');
});

it('keeps the claim word and a single update time, including when disconnected', () => {
  expect(freshnessText({ state: 'complete', reach: true }, '2 min ago')).toBe('Current · Updated 2 min ago');
  expect(freshnessText({ state: 'complete', reach: false }, null)).toBe('Offline');
});

it('describes every observation and inventory problem in a sentence', () => {
  for (const code of Problem.shape.code.options) expect(problemText({ source: 'systemd', code }), code).toMatch(/^[A-Z][^_]+\.$/);
  for (const code of InventoryProblem.shape.code.options) expect(problemText({ source: 'host', code }), code).toMatch(/^[A-Z][^_]+\.$/);
});

it('formats raw problem codes only in ProblemDiagnostics', () => {
  const sites = readdirSync('client', { recursive: true, encoding: 'utf8' }).filter(file => /\.tsx?$/.test(file)).flatMap(file => {
    const source = readFileSync(`client/${file}`, 'utf8');
    return [...source.matchAll(/\$\{[^}]*source\}: \$\{[^}]*code\}/g)].map(match =>
      [file, source.slice(0, match.index).split('function ').pop()?.split('(')[0]]);
  });
  expect(sites).toEqual([['ui.tsx', 'ProblemDiagnostics']]);
});
