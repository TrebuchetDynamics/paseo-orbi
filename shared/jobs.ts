import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
import { DeploymentId } from './common';

const verbs = z.enum(['start', 'stop', 'update']);
const input = z.union([
  z.object({ deploymentId: DeploymentId, action: verbs }).strict(),
  z.object({ deploymentId: DeploymentId, action: z.literal('slots'), slots: z.number().int().min(1).max(5) }).strict(),
]);
export type Request = z.infer<typeof input>;
const id = z.string().regex(/^job-\d+$/);
export const deploymentsAct = defineRpc({ name: 'deployments.act', input, output: z.union([
  z.object({ jobId: id }).strict(),
  z.object({ refused: z.enum(['busy', 'helper_missing', 'deployment_unavailable', 'disposed']) }).strict(),
]) });
const job = z.object({
  id, deploymentId: DeploymentId, action: z.enum(['start', 'stop', 'update', 'slots']),
  state: z.enum(['running', 'succeeded', 'failed']),
  status: z.enum(['started', 'already-running', 'stopped', 'updated', 'up_to_date', 'unchanged', 'applied']).nullable(),
  reason: z.string().regex(/^(?:[a-z_]{1,64}|exit_\d+)$/).nullable(), mutated: z.boolean(),
  startedAt: z.iso.datetime(), endedAt: z.iso.datetime().nullable(),
}).strict();
export type Job = z.infer<typeof job>;
export const jobsList = defineRpc({ name: 'jobs.list', input: z.object({ deploymentId: DeploymentId.optional() }).strict(), output: z.array(job) });
export const jobMinutes = { start: 20, stop: 15, update: 20, slots: 35 };
