import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

const budget = z.object({
  remaining: z.int().nonnegative(), limit: z.int().nonnegative(), resetAt: z.iso.datetime(),
}).strict();
const empty = { login: z.null(), rest: z.null(), graphql: z.null(), observedAt: z.iso.datetime() };
const account = z.discriminatedUnion('state', [
  z.object({ state: z.literal('connected'), login: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/),
    rest: budget, graphql: budget, observedAt: z.iso.datetime() }).strict(),
  z.object({ state: z.literal('logged_out'), ...empty }).strict(),
  z.object({ state: z.literal('unavailable'), reason: z.enum(['not_installed', 'read_failed']), ...empty }).strict(),
]);
export type GithubAccount = z.infer<typeof account>;
export const githubAccount = defineRpc({
  name: 'github.account', input: z.object({ manualRefresh: z.boolean().optional() }).strict(), output: account,
});
