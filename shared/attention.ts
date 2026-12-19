import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
import { DeploymentId, Problem } from './common';
import { Failure, IssueSummary, StopQuestion } from './issues';

export const attentionLabels = ['ai-blocked', 'ai-needs-detail', 'ai-awaiting-merge'] as const;
export const reportLimit = 20;
const AttentionIssue = IssueSummary.pick({ number: true, title: true, url: true, updatedAt: true }).extend({
  label: z.enum(attentionLabels), class: z.enum(['needs_you', 'recovering']), reportsRead: z.boolean(),
  failure: Failure.pick({ reason_code: true, action_code: true, retry_safe: true }).nullable(),
  question: StopQuestion.nullable(), questionUrl: z.string().nullable(),
});
export const AttentionList = z.strictObject({
  records: z.array(AttentionIssue), complete: z.boolean(),
  problems: z.array(z.union([Problem, Problem.extend({ code: z.literal('read_limit'), limit: z.literal(reportLimit) })])),
});
export type AttentionList = z.infer<typeof AttentionList>;
export const attentionList = defineRpc({ name: 'attention.list', input: z.strictObject({ deploymentId: DeploymentId }), output: AttentionList });
