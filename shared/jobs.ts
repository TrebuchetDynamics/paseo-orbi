import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
import { DeploymentId } from './common';

export const repositoryName = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/);
const modelKey = z.string().regex(/^[0-9a-f]{16}$/);
export const providerId = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._:+-]{0,199}$/);
// Model catalogs can namespace IDs (e.g. vendor/model), unlike provider IDs.
export const modelId = z.string().max(200).regex(/^[A-Za-z0-9_][A-Za-z0-9._:+-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._:+-]*)*$/);
export const deploymentsCandidates = defineRpc({ name: 'deployments.candidates', input: z.object({}).strict(), output: z.object({
  repositories: z.array(z.object({ nameWithOwner: repositoryName, pushedAt: z.iso.datetime().nullable(), deployed: z.boolean() }).strict()),
  models: z.array(z.object({ key: modelKey, provider: providerId, model: modelId, count: z.number().int().positive() }).strict()),
}).strict() });
const slots = z.number().int().min(1).max(5);
const verbs = z.enum(['start', 'stop', 'update']);
const input = z.union([
  z.object({ deploymentId: DeploymentId, action: verbs }).strict(),
  z.object({ deploymentId: DeploymentId, action: z.literal('slots'), slots }).strict(),
  z.object({ action: z.literal('create'), repo: repositoryName, modelKey, slots, allowMetered: z.boolean().default(false) }).strict(),
]);
export type Request = z.infer<typeof input>;
const id = z.string().regex(/^job-\d+$/);
export const deploymentsAct = defineRpc({ name: 'deployments.act', input, output: z.union([
  z.object({ jobId: id }).strict(),
  z.object({ refused: z.enum(['busy', 'helper_missing', 'deployment_unavailable', 'disposed', 'checkout_conflict', 'push_required', 'already_deployed', 'model_unavailable']) }).strict(),
]) });
const job = z.object({
  id, deploymentId: DeploymentId.nullable(), phase: z.enum(['clone', 'start', 'slots']).optional(),
  action: z.enum(['create', 'start', 'stop', 'update', 'slots', 'suggest']),
  state: z.enum(['running', 'succeeded', 'failed']),
  status: z.enum(['started', 'already-running', 'stopped', 'updated', 'up_to_date', 'unchanged', 'applied']).nullable(),
  reason: z.string().regex(/^(?:[a-z_]{1,64}|exit_\d+)$/).nullable(), mutated: z.boolean(),
  startedAt: z.iso.datetime(), endedAt: z.iso.datetime().nullable(),
}).strict();
export type Job = z.infer<typeof job>;
export const jobsList = defineRpc({ name: 'jobs.list', input: z.object({ deploymentId: DeploymentId.optional() }).strict(), output: z.array(job) });
export const jobMinutes = { suggest: 20, clone: 10, start: 20, stop: 15, update: 20, slots: 35 };

export const issuesSuggest = defineRpc({ name: 'issues.suggest',
  input: z.object({ deploymentId: DeploymentId, count: z.number().int().min(1).max(3) }).strict(),
  output: z.union([z.object({ jobId: id }).strict(), z.object({ refused: z.enum(['busy', 'deployment_unavailable', 'disposed']) }).strict()]),
});
const nonBlank = z.string().regex(/\S/);
const evidence = { title: nonBlank, why: nonBlank, code: nonBlank };
const suggestion = z.discriminatedUnion('kind', [
  z.object({ ...evidence, kind: z.literal('new'), issue: z.null(), body: nonBlank }),
  z.object({ ...evidence, kind: z.literal('existing'), issue: z.number().int().positive(), body: z.null() }),
]);
export const suggestions = z.object({ observedAt: z.iso.datetime(), items: z.array(suggestion).max(3) }).strict();
export const issuesSuggestions = defineRpc({ name: 'issues.suggestions',
  input: z.object({ deploymentId: DeploymentId }).strict(), output: suggestions.nullable(),
});
