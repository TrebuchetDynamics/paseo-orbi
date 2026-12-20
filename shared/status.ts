import { z } from 'zod';

const number = z.number().int().positive();
const issue = z.object({ number, title: z.string() });
export const RunId = z.string().regex(/^[0-9a-f]{8}$/);
export const StatusActivity = z.object({
  run_id: RunId, session_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).nullable(),
  at: z.iso.datetime({ offset: true }).nullable(),
  kind: z.enum(['read', 'edit', 'command', 'analysis']).nullable(),
  target: z.string().min(1).max(500).refine(path =>
    !/^[a-z]:|[\\<>\r\n\0]/i.test(path) && !path.split('/').some(part => ['', '.', '..', '.git'].includes(part))).nullable(),
}).refine(entry => entry.target === null || entry.kind === 'read' || entry.kind === 'edit');
const delivery = issue.extend({ state: z.string(), url: z.string(), labels: z.array(z.string()), observations: z.array(StatusActivity) });
// Project only the selected repository and public display fields. In particular,
// slot process IDs and any extra fields never enter the cache or RPC payload.
export const DeploymentStatus = z.object({
  capacity: number,
  slots: z.array(z.object({ slot: number, held: z.boolean(), repo: z.string().nullable(), issue: number.nullable() })),
  base: z.object({ branch: z.string(), sha: z.string().nullable() }),
  confirmed: delivery.nullable(), active: z.array(delivery),
  ready: issue.nullable(), result: issue.extend({ url: z.string() }).nullable(),
});
export type DeploymentStatus = z.infer<typeof DeploymentStatus>;
