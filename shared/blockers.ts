import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
import { DeploymentId, observationSchema } from './common';
import { IssueSummary, ReportSelection } from './issues';

export const blockerLabels = ['ai-blocked', 'ai-needs-detail', 'ai-awaiting-merge', 'ai-fix-needed'] as const;
export function attention(issue: Pick<z.infer<typeof IssueSummary>, 'githubState' | 'labels' | 'state'>) {
  if (issue.githubState === 'closed' || issue.state === 'Merged' || issue.labels.includes('ai-merged')) return 'github_terminal' as const;
  if (issue.labels.includes('ai-blocked') || issue.labels.includes('ai-needs-detail')) return 'manual_attention' as const;
  if (issue.labels.includes('ai-fix-needed')) return 'automatic_fix_pending' as const;
  if (issue.labels.includes('ai-awaiting-merge')) return 'maintainer_merge_wait' as const;
  return 'not_candidate' as const;
}
export const attentionText = {
  manual_attention: 'Manual attention reported. An operator must assess the precondition outside this plugin.',
  automatic_fix_pending: 'Automatic fix/review pending, not a terminal failure. Observe Orbi before intervening.',
  maintainer_merge_wait: 'Maintainer merge wait, not a terminal failure. A maintainer decides outside this plugin.',
  github_terminal: 'GitHub is terminal or reports merged; retained failure metadata is historical, not current execution.',
  not_candidate: 'No current blocker label observed. Retained reports are not proof of a current blocker.',
} as const;
export { failureGuidance } from './copy';
export function waitGuidance(state: 'waiting' | 'resuming' | 'merged' | 'stale'): string {
  return {
    waiting: 'Base CI waiting: reported wait for base repair; Orbi owns recovery.',
    resuming: 'Base CI resuming: reported same-run recovery, not delivery success.',
    merged: 'Base CI merged: reported base-CI recovery state, not independently verified delivery success.',
    stale: 'Base CI stale: reported evidence is no longer current; operator investigation is needed.',
  }[state];
}
// Exclude progress targets, diagnostics, check names and arbitrary scene paths.
export const BlockerReports = ReportSelection.pick({ selectedRunId: true, attribution: true, complete: true, failure: true, question: true, answer: true, scene: true }).extend({
  baseCi: z.discriminatedUnion('status', [
    z.object({ status: z.literal('available'), data: z.object({ state: z.enum(['waiting', 'resuming', 'merged', 'stale']), pr: z.number().int() }).strict(), attribution: ReportSelection.shape.attribution.unwrap() }).strict(),
    z.object({ status: z.enum(['missing', 'unsupported', 'invalid']), attribution: ReportSelection.shape.attribution }).strict(),
  ]),
}).strict();
export const Blocker = z.object({ issue: IssueSummary, attention: z.enum(['manual_attention', 'automatic_fix_pending', 'maintainer_merge_wait', 'github_terminal', 'not_candidate']), reports: BlockerReports }).strict();
export type Blocker = z.infer<typeof Blocker>;
export const BlockerPage = z.object({ repo: z.string(), page: z.number().int().positive(), hasNextPage: z.boolean(), complete: z.boolean(), records: z.array(Blocker) }).strict();
export type BlockerPage = z.infer<typeof BlockerPage>;
export const artifactNames = ['worktree', '.orbi/run-state.json', '.orbi/test.log', '.orbi/plan.md', '.orbi/verify.md'] as const;
export const ArtifactMetadata = z.object({ name: z.enum(artifactNames), status: z.enum(['present', 'missing', 'unreadable', 'invalid', 'unattributed']), size: z.number().int().nonnegative().nullable(), modifiedAt: z.iso.datetime().nullable() }).strict();
export type ArtifactMetadata = z.infer<typeof ArtifactMetadata>;
export const Retention = z.object({ profile: z.string(), worktreeRetainHours: z.number().positive(), keepFailedWorktrees: z.boolean().nullable() }).strict();
export const BlockerDetails = Blocker.extend({ artifacts: z.array(ArtifactMetadata), retention: Retention }).strict();
export type BlockerDetails = z.infer<typeof BlockerDetails>;
const selector = z.object({ deploymentId: DeploymentId, issue: z.number().int().positive() }).strict();
export const blockersList = defineRpc({ name: 'blockers.list', input: z.object({ deploymentId: DeploymentId, page: z.number().int().positive() }).strict(), output: observationSchema(BlockerPage) });
export const blockersRead = defineRpc({ name: 'blockers.read', input: selector, output: observationSchema(BlockerDetails) });
