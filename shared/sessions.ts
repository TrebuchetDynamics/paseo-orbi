import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
import { DeploymentId } from './common';

const issue = z.number().int().positive();
const Sessions = z.strictObject({
  sessions: z.array(z.strictObject({ agentId: z.string(), title: z.string().nullable(), provider: z.string(), model: z.string().nullable(),
    status: z.string(), updatedAt: z.string(), issue: issue.nullable() })).max(20),
  choices: z.array(z.strictObject({ key: z.string(), label: z.string() })),
});
export type Sessions = z.infer<typeof Sessions>;
export const sessionsList = defineRpc({ name: 'sessions.list', input: z.strictObject({ deploymentId: DeploymentId }), output: Sessions });

const StartSession = z.strictObject({ deploymentId: DeploymentId, choiceKey: z.string().min(1).max(64), purpose: z.enum(['unblock', 'plan', 'open']), issue: issue.optional() });
export type StartSession = z.infer<typeof StartSession>;
const StartResult = z.union([z.strictObject({ agentId: z.string() }), z.strictObject({ refused: z.enum(['choice_unavailable', 'issue_required', 'failed']) })]);
export type StartResult = z.infer<typeof StartResult>;
export const sessionsStart = defineRpc({ name: 'sessions.start', input: StartSession, output: StartResult });
