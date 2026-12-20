import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
import { DeploymentId } from './common';

export const repositoryName = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/);
const modelKey = z.string().regex(/^[0-9a-f]{16}$/);
export const providerId = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._:+-]{0,199}$/);
// Model catalogs can namespace IDs (e.g. vendor/model), unlike provider IDs.
export const modelId = z.string().max(200).regex(/^[A-Za-z0-9_][A-Za-z0-9._:+-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._:+-]*)*$/);
export const deploymentsCandidates = defineRpc({ name: 'deployments.candidates', input: z.object({ modelsOnly: z.boolean().optional() }).strict(), output: z.object({
  repositories: z.array(z.object({ nameWithOwner: repositoryName, pushedAt: z.iso.datetime().nullable(), deployed: z.boolean() }).strict()),
  models: z.array(z.object({ key: modelKey, provider: providerId, model: modelId, count: z.number().int().positive() }).strict()),
}).strict() });
export const milestoneTitle = z.string().max(256).regex(/^(?!-)(?=.*\S)[^\x00-\x1f\x7f]+$/);
export const deploymentsMilestones = defineRpc({ name: 'deployments.milestones',
  input: z.strictObject({ deploymentId: DeploymentId }), output: z.array(milestoneTitle),
});
const slots = z.number().int().min(1).max(5);
const id = z.string().regex(/^job-\d+$/);
const verbs = z.enum(['start', 'stop', 'remove', 'update', 'health', 'notify']);
const input = z.union([
  z.strictObject({ action: z.literal('prune'), previewId: id.optional() }),
  z.strictObject({ action: z.literal('update_all') }),
  z.strictObject({ deploymentId: DeploymentId, action: z.literal('model'), modelKey, allowMetered: z.boolean().default(false) }),
  z.strictObject({ deploymentId: DeploymentId, action: z.literal('milestone'), title: milestoneTitle }),
  z.object({ deploymentId: DeploymentId, action: verbs }).strict(),
  z.object({ deploymentId: DeploymentId, action: z.literal('slots'), slots }).strict(),
  z.object({ action: z.literal('create'), repo: repositoryName, modelKey, slots, allowMetered: z.boolean().default(false) }).strict(),
]);
export type Request = z.infer<typeof input>;
export const deploymentsAct = defineRpc({ name: 'deployments.act', input, output: z.union([
  z.object({ jobId: id }).strict(),
  z.object({ refused: z.enum(['busy', 'prune_target_changed', 'helper_missing', 'deployment_unavailable', 'disposed', 'checkout_conflict', 'push_required', 'already_deployed', 'model_unavailable']) }).strict(),
]) });
export const ticketCommand = z.enum(['amend', 'split', 'fix_base']);
export type TicketCommand = z.infer<typeof ticketCommand>;
const issue = z.number().int().positive();
const commandInput = z.strictObject({ deploymentId: DeploymentId, issue, command: ticketCommand,
  expected: z.strictObject({ commentId: z.number().int().positive(), updatedAt: z.iso.datetime() }).optional(),
});
export type CommandRequest = z.infer<typeof commandInput>;
export const issuesCommand = defineRpc({ name: 'issues.command',
  input: commandInput,
  output: z.union([z.object({ jobId: id }).strict(), z.object({ refused: z.enum(['stale', 'busy']) }).strict()]),
});
const doctorCheck = z.enum(['engine_source', 'deploy_home', 'transport', 'unit_drift', 'unmanaged_units', 'source_pool', 'model_provider', 'cli_source', 'merge_gate', 'timer']);
const prerequisite = z.enum(['python', 'platform', 'commands', 'gh', 'gh_auth', 'pi', 'config', 'systemd_session', 'launchd_session', 'repo_access', 'transport', 'model_provider']);
export const health = z.object({
  state: z.enum(['ok', 'attention', 'unknown']),
  version: z.string().regex(/^v?\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/).nullish(),
  doctor: z.object({ state: z.enum(['ok', 'failed', 'unavailable']), failed: z.array(doctorCheck).optional(), unknown: z.array(z.literal('merge_gate')).optional() }),
  prerequisites: z.object({ failed: z.array(prerequisite).optional() }),
  host_load: z.object({ state: z.enum(['ok', 'high', 'unknown']), load_1m: z.number().optional(), cpus: z.int().positive().optional() }),
});
export const candidates = z.array(z.union([
  z.strictObject({ kind: z.literal('unit_template'), name: z.string().regex(/^[\w.@-]+$/), reason: z.enum(['config_missing', 'repo_missing']) }),
  z.strictObject({ kind: z.literal('worktree'), name: z.string().regex(/^[\w-]+\/[\w.-]+#[1-9]\d*$/) }),
]));
const version = z.string().regex(/^[a-zA-Z0-9._+-]{1,80}$/).nullable();
export const updateRow = z.strictObject({ deploymentId: DeploymentId.nullable(), repo: repositoryName.nullable(),
  status: z.enum(['updated', 'unchanged', 'up_to_date', 'failed', 'pending']),
  oldVersion: version, newVersion: version, error: z.string().regex(/^[a-z_]{1,64}$/).nullable(), mutated: z.boolean(),
});
const deploymentJob = z.object({
  id, deploymentId: DeploymentId.nullable(), phase: z.enum(['clone', 'start', 'slots']).optional(),
  action: z.enum(['create', 'start', 'stop', 'remove', 'update', 'slots', 'suggest', 'model', 'milestone', 'update_all', 'health', 'notify', 'prune']),
  model: z.string().max(401).optional(), title: milestoneTitle.optional(), deployments: z.array(updateRow).optional(),
  health: health.optional(), candidates: candidates.optional(),
  removed: z.strictObject({ units: z.int().nonnegative(), worktrees: z.int().nonnegative() }).optional(),
  state: z.enum(['running', 'succeeded', 'failed']),
  status: z.enum(['started', 'already-running', 'stopped', 'updated', 'up_to_date', 'unchanged', 'applied', 'complete']).nullable(),
  reason: z.string().regex(/^(?:[a-z_]{1,64}|exit_\d+)$/).nullable(), mutated: z.boolean(),
  startedAt: z.iso.datetime(), endedAt: z.iso.datetime().nullable(),
}).strict();
const job = z.union([deploymentJob, deploymentJob.extend({
  deploymentId: DeploymentId, action: z.literal('ticket'), kind: z.literal('ticket'), issue, command: ticketCommand,
  state: z.enum(['running', 'succeeded', 'failed', 'rejected']), status: z.null(),
  reason: z.string().regex(/^[a-zA-Z_][a-zA-Z_0-9 -]{0,79}$/).nullable(), changes: z.array(z.string()).optional(),
})]);
export type Job = z.infer<typeof job>;
export const jobsList = defineRpc({ name: 'jobs.list', input: z.object({ deploymentId: DeploymentId.optional() }).strict(), output: z.array(job) });
export const jobMinutes = { remove: 40, health: 3, prune: 15, notify: 1, ticket: 10, suggest: 20, clone: 10, start: 20, stop: 15, update: 20, slots: 35, model: 35, milestone: 2, update_all: 60 };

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
