import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

export const DeploymentId = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
export type DeploymentId = z.infer<typeof DeploymentId>;
export const Problem = z.object({
  source: z.enum(['config', 'labels', 'github', 'systemd', 'journal', 'filesystem', 'orbi']),
  code: z.enum(['invalid_config', 'invalid_identity', 'duplicate_deployment', 'too_many_deployments',
    'multiple_repositories', 'not_set_up', 'adapter_unknown', 'config_mismatch', 'unsafe_path', 'read_failed', 'read_limit', 'disposed',
    'process_failed', 'process_timeout', 'process_limit', 'refresh_failed',
    'auth_denied', 'rate_limited', 'not_found', 'network_failed', 'invalid_response', 'incomplete', 'deadline',
    'unsupported_version', 'shortcut_invalid', 'runtime_unsupported']),
}).strict();
export type Problem = z.infer<typeof Problem>;
// Closed vocabulary for the operator-approved control actions. It is shared so
// the catalog capability and the mutation contract can never drift apart.
export const ControlActionSchema = z.enum(['start', 'stop', 'restart']);
export type ControlAction = z.infer<typeof ControlActionSchema>;
export const DeploymentCatalog = z.object({
  state: z.enum(['unconfigured', 'invalid', 'configured']),
  entries: z.array(z.object({
    id: DeploymentId, label: z.string().min(1).max(100).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u),
    repo: z.string(), adapter: z.string(),
    status: z.enum(['available', 'invalid_config']), problems: z.array(Problem),
    // Operator-granted control capability: approved actions and the approved
    // instance-slot bound for this deployment. null means the operator granted
    // none, so this deployment stays read-only. Capability is never argv, a unit
    // name or a path.
    controls: z.object({ actions: z.array(ControlActionSchema), slots: z.number().int().min(1).max(5) }).strict().nullable(),
  }).strict()),
  problems: z.array(Problem),
}).strict();
export type DeploymentCatalog = z.infer<typeof DeploymentCatalog>;
export const deploymentsList = defineRpc({ name: 'deployments.list', input: z.object({ manualRefresh: z.boolean().optional() }).strict(), output: DeploymentCatalog });
export const observationSchema = <T extends z.ZodType>(data: T) => z.object({
  state: z.enum(['available', 'partial', 'stale', 'unavailable']),
  observedAt: z.iso.datetime(), lastSuccessfulAt: z.iso.datetime().nullable(), data: data.nullable(), problems: z.array(Problem),
}).strict();
export type Observation<T> = {
  state: 'available' | 'partial' | 'stale' | 'unavailable'; observedAt: string;
  lastSuccessfulAt: string | null; data: T | null; problems: Problem[];
};
