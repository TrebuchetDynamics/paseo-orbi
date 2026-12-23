import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
import { DeploymentId, Problem } from './common';
import { Failure, IssueSummary, StopQuestion } from './issues';

const count = z.number().int().nonnegative();
const section = z.strictObject({ state: z.enum(['available', 'partial', 'unavailable']), observedAt: z.iso.datetime(), problems: z.array(Problem) });
const origin = { deploymentId: DeploymentId, repoLabel: z.string() };
const issue = IssueSummary.pick({ number: true, title: true });
export const attentionRoles = ['blocked', 'needs_detail', 'awaiting_merge'] as const;
export const Overview = z.strictObject({
  needsYou: z.array(issue.extend({ ...origin, url: z.string(), updatedAt: z.iso.datetime(), class: z.enum(['needs_you', 'recovering']),
    reason: z.strictObject({ labelRole: z.enum(attentionRoles), question: StopQuestion.optional(),
      failure: Failure.pick({ reason_code: true, action_code: true, retry_safe: true }).optional() }), answered: z.boolean(), retryable: z.boolean() })),
  running: z.array(z.strictObject({ ...origin, slot: count.positive(), issue: issue.optional() })),
  merged: z.array(issue.extend({ ...origin, closedAt: z.iso.datetime() })).max(10),
  repos: z.array(z.strictObject({ deploymentId: DeploymentId, label: z.string(), repo: z.string(), needsYou: count, running: count,
    queued: z.union([count, z.string().regex(/^\d+\+$/)]) })),
  sections: z.strictObject({ needsYou: section, running: section, merged: section, queued: section }),
});
export type Overview = z.infer<typeof Overview>;
export const homeOverview = defineRpc({ name: 'home.overview', input: z.strictObject({ manualRefresh: z.boolean().optional() }), output: Overview });
