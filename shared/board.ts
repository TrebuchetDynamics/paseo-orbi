import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
import { DeploymentId, Problem } from './common';
import { modelId, providerId } from './jobs';
import { InventoryGroup } from './services';
import { StatusActivity } from './status';

const input = z.strictObject({ manualRefresh: z.boolean().optional() });
const snapshot = z.strictObject({ observedAt: z.iso.datetime(), state: z.enum(['available', 'partial', 'unavailable']), problems: z.array(Problem) });
const positive = z.number().int().positive();
export const Board = snapshot.extend({ services: z.array(z.strictObject({
  deploymentId: DeploymentId.nullable(), group: InventoryGroup.shape.label, label: z.string(), repo: z.string().nullable(),
  state: z.enum(['running', 'failed', 'idle', 'stopped', 'unknown']), interrupted: z.boolean(), capacity: positive.nullable(),
  model: z.strictObject({ provider: providerId, model: modelId, thinking: z.string().nullable() }).nullable(),
  setup: z.enum(['ok', 'invalid', 'missing', 'unknown']),
})) });
export type Board = z.infer<typeof Board>;
export const Work = snapshot.extend({ work: z.array(z.strictObject({
  deploymentId: DeploymentId, slot: positive, read: z.enum(['done', 'reading', 'failed']),
  issue: z.strictObject({ number: positive, title: z.string() }).nullable(),
  activity: z.strictObject({ kind: StatusActivity.shape.kind.unwrap(), at: StatusActivity.shape.at }).nullable(),
})) });
export type Work = z.infer<typeof Work>;
export const servicesBoard = defineRpc({ name: 'services.board', input, output: Board });
export const servicesWork = defineRpc({ name: 'services.work', input, output: Work });
