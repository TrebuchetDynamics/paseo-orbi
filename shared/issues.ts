import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
import { ticketCommand } from './jobs';
import { DeploymentId, Problem, observationSchema } from './common';

export const issueStates = ['Merged', 'Closed', 'Blocked', 'Needs detail', 'Coordination', 'Reviewing', 'Implementing', 'Planning', 'Paused', 'Ready candidate', 'Other'] as const;
// GitHub's server-side issue state filter. Browse defaults to open; closed and
// all are separate requests, never a local filter over one all-state page.
export const issueBrowseStates = ['open', 'closed', 'all'] as const;
export type IssueBrowseState = (typeof issueBrowseStates)[number];
// Browser shortcuts for the workflow labels this plugin already classifies.
// Both the Work first screen and the Issues route use the same exact filters.
export const issueLabelShortcuts = ['ai-ready', 'ai-planning', 'ai-blocked', 'ai-in-progress'] as const;
export const issueBrowseStateTitle = (state: IssueBrowseState) => state === 'all' ? 'All states' : state[0].toUpperCase() + state.slice(1);
// One concrete repair sentence, never a retry or a mutation affordance.
export const issueReadRepair = "If auth_denied: ask the operator to repair the daemon user's existing gh authentication, then Refresh. rate_limited: wait for GitHub's retry/reset gate; Refresh cannot bypass it.";
// One exact literal label: bounded printable text. A comma is excluded because
// GitHub reads its labels parameter as a comma-separated list, and surrounding
// whitespace would silently change the requested label. Everything else is
// accepted as written and URL-encoded, never interpolated into a command.
export function validIssueLabel(value: string) {
  return value.length >= 1 && value.length <= 100 && !/[\u0000-\u001f\u007f,]/.test(value) && value.trim() === value;
}
// Presentation only: GitHub label colors are six-digit hex without '#'; anything
// else is a neutral chip, never a guessed or invented color.
export const neutralLabelColor = '#6e7781';
export function labelColor(value: unknown): string {
  return typeof value === 'string' && /^[0-9a-fA-F]{6}$/.test(value) ? `#${value.toLowerCase()}` : neutralLabelColor;
}
// WCAG relative luminance. Pure black and pure white cross at L = 0.179, so
// choosing the lighter/darker ink at that crossover keeps every six-digit
// repository color at >= 4.5:1 contrast instead of guessing a mid-tone ink.
export function labelLuminance(color: string): number {
  const hex = /^#[0-9a-fA-F]{6}$/.test(color) ? color : neutralLabelColor;
  const [r, g, b] = [1, 3, 5].map(index => {
    const channel = parseInt(hex.slice(index, index + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function labelForeground(color: string): string {
  return labelLuminance(color) > 0.179 ? '#000000' : '#ffffff';
}
export const LabelPresentation = z.object({ role: z.string().optional(), name: z.string().max(100), color: z.string().regex(/^#[0-9a-f]{6}$/) }).strict();
export type LabelPresentation = z.infer<typeof LabelPresentation>;
const precedence = [
  ['ai-merged', 'Merged'], ['ai-blocked', 'Blocked'], ['ai-needs-detail', 'Needs detail'],
  ['ai-epic', 'Coordination'], ['ai-awaiting-merge', 'Reviewing'], ['ai-pr-opened', 'Reviewing'],
  ['ai-fix-needed', 'Reviewing'], ['ai-in-progress', 'Implementing'], ['ai-planning', 'Planning'],
  ['ai-paused', 'Paused'], ['ai-ready', 'Ready candidate'],
] as const;
// Not every configured role is a lifecycle stage (e.g. priority is still a useful chip).
export function lifecycleBadge(role?: string) {
  if (!role) return;
  const badge = role === 'queue' ? 'ai-ready' : `ai-${role.replaceAll('_', '-')}`;
  return precedence.find(([name]) => name === badge)?.[0];
}
export function classifyIssue(state: 'open' | 'closed', labels: string[], verifiedMerge = false) {
  const evidence = precedence.filter(([label]) => labels.includes(label));
  const selected = evidence[0];
  return {
    state: verifiedMerge || labels.includes('ai-merged') ? 'Merged' as const : state === 'closed' ? 'Closed' as const : selected?.[1] ?? 'Other' as const,
    badge: verifiedMerge ? 'PR merged_at' : state === 'closed' && !labels.includes('ai-merged') ? 'GitHub closed' : selected?.[0] ?? null,
    provenance: verifiedMerge ? 'verified' as const : labels.includes('ai-merged') ? 'reported' as const : 'github' as const,
    warning: evidence.length > 1,
  };
}
export const IssueSummary = z.object({
  number: z.number().int().positive(), title: z.string().max(1024), url: z.string(),
  githubState: z.enum(['open', 'closed']), updatedAt: z.iso.datetime(), labels: z.array(z.string().max(100)),
  // Literal label names stay in `labels` for classification; colors are only
  // presentation metadata and never change lifecycle state or provenance.
  labelDetails: z.array(LabelPresentation).optional(),
  state: z.enum(issueStates), badge: z.string().nullable(), provenance: z.enum(['verified', 'reported', 'github']), warning: z.boolean(),
}).strict();
export type IssueSummary = z.infer<typeof IssueSummary>;
export type CompleteCollection<T> = { complete: boolean; observedAt: string; records: T[]; problems: z.infer<typeof Problem>[] };
export const IssuePage = z.object({
  repo: z.string(), page: z.number().int().positive(), hasNextPage: z.boolean(), records: z.array(IssueSummary), dependencyStatus: z.literal('unknown'),
  state: z.enum(issueBrowseStates).default('open'), label: z.string().nullable().default(null),
}).strict();
export type IssuePage = z.infer<typeof IssuePage>;
const Attribution = z.object({ repo: z.string(), issue: z.number().int().positive(), commentId: z.number().int().positive(), updatedAt: z.iso.datetime() }).strict();
const classified = <T extends z.ZodType>(data: T) => z.discriminatedUnion('status', [
  z.object({ status: z.literal('available'), data, attribution: Attribution }).strict(),
  z.object({ status: z.enum(['missing', 'unsupported', 'invalid']), attribution: Attribution.nullable() }).strict(),
]);
export const Progress = z.object({ step: z.enum(['starting', 'implement', 'review', 'checks', 'merge', 'release']).nullable(), reported_at: z.iso.datetime(), activity: z.object({ at: z.iso.datetime().nullable(), kind: z.enum(['read', 'edit', 'command', 'analysis']), target: z.null() }).strict().nullable() }).strict();
export const Failure = z.object({ schema: z.literal(1), outcome: z.enum(['blocked', 'fix_needed']), reason_code: z.enum(['github_transient', 'tests_failed', 'review_budget_exhausted', 'human_decision_required', 'credential_missing', 'provider_quota', 'base_branch_missing', 'base_branch_changed', 'base_ci_red', 'checks_permission_missing', 'release_failed', 'no_commit_delivered', 'no_file_change', 'provider_balance', 'attachment_unavailable', 'pr_body_fixes_missing', 'unclassified']), action_code: z.enum(['requeue', 'fix_ticket', 'decide', 'check_credentials', 'wait_quota', 'top_up_balance']), retry_safe: z.boolean() }).strict();
export const StopAction = z.enum(['amend_requeue', 'link', 'close_external_pr', 'close_all']);
export const StopQuestion = z.object({
  decision_class: z.enum(['pick_best', 'missing_info', 'authority']), id: z.string(),
  summary: z.string(), question: z.string(), details: z.string().optional(), kind: z.enum(['choice', 'confirm', 'text']),
  options: z.array(z.strictObject({ label: z.string(), description: z.string(), consequence: z.string().optional(),
    recommended: z.boolean(), reason: z.string().optional(), action: StopAction })), action: StopAction.optional(),
}).strict();
export type StopQuestion = z.infer<typeof StopQuestion>;
export const Answer = z.object({ q: z.string().trim().min(1), action: z.enum(['accept', 'decline', 'cancel']), value: z.union([z.string().trim().min(1), z.boolean()]), by: z.string().trim().min(1) }).strict();
export const Scene = z.object({ run_id: z.string().regex(/^[0-9a-f]{8}$/), pr_url: z.string(), review_round: z.number().int().nonnegative() }).strict();
export const BaseCi = z.object({ state: z.enum(['waiting', 'resuming', 'merged', 'stale']), pr: z.number().int(), failing_checks: z.array(z.string()) }).strict();
export const Receipt = z.object({ merge_commit: z.string().regex(/^[0-9a-f]{40}$/), review_rounds: z.number().int().nonnegative(), commits: z.number().int().nonnegative(), external_commits: z.number().int().nonnegative(), run_id: z.string().regex(/^[0-9a-f]{8}$/), pr_url: z.string() }).strict();
export const PrIdentity = z.discriminatedUnion('status', [
  z.object({ status: z.literal('available'), number: z.number().int().positive(), url: z.string(), source: z.enum(['scene', 'receipt']), runId: z.string() }).strict(),
  z.object({ status: z.enum(['missing', 'invalid', 'conflict']) }).strict(),
]);
const Ticket = z.object({ command: ticketCommand, lines: z.array(z.string()), commentId: z.number().int().positive(), updatedAt: z.iso.datetime() }).strict();
export const ReportSelection = z.object({ proposal: Ticket.optional(), selectedRunId: z.string().nullable(), attribution: Attribution.nullable(), complete: z.boolean(), problems: z.array(Problem), progress: classified(Progress), failure: classified(Failure), question: classified(StopQuestion), questionUrl: z.string().nullable(), answer: classified(Answer), scene: classified(Scene), baseCi: classified(BaseCi), mergedReceipt: classified(Receipt), prIdentity: PrIdentity }).strict();
export type ReportSelection = z.infer<typeof ReportSelection>;
const RelabelAction = z.enum(['queue', 'unqueue', 'retry', 'stop', 'hold', 'release', 'drop', 'approve', 'unapprove', 'priority', 'unpriority', 'close', 'reopen']);
export type RelabelAction = z.infer<typeof RelabelAction>;
const RelabelResult = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), reason: z.enum(['stale', 'forbidden', 'rate_limited', 'failed']), partial: z.enum(['blocked_removed', 'in_progress_removed']).optional() }),
]);
export type RelabelResult = z.infer<typeof RelabelResult>;
export const IssueDetail = z.object({ ticket: Ticket.optional(), answerPending: z.boolean().default(false), canCancel: z.boolean().default(false), actions: z.array(RelabelAction).default([]), issue: IssueSummary, reports: ReportSelection, dependencies: z.object({ complete: z.boolean(), observedAt: z.iso.datetime(), records: z.array(IssueSummary), problems: z.array(Problem) }).strict(), mergeEvidence: z.enum(['verified', 'reported', 'unknown']) }).strict();
export type IssueDetail = z.infer<typeof IssueDetail>;
export const issuesList = defineRpc({ name: 'issues.list', input: z.object({
  deploymentId: DeploymentId, page: z.number().int().min(1).max(10),
  state: z.enum(issueBrowseStates).default('open'),
  label: z.string().max(100).refine(validIssueLabel).optional(),
}).strict(), output: observationSchema(IssuePage) });
export const issuesSearch = defineRpc({ name: 'issues.search', input: z.object({
  deploymentId: DeploymentId, text: z.string().trim().min(3),
}).strict(), output: observationSchema(IssuePage) });
export const issuesGet = defineRpc({ name: 'issues.get', input: z.object({ deploymentId: DeploymentId, issue: z.number().int().positive() }).strict(), output: observationSchema(IssueDetail) });

export const issuesCreate = defineRpc({ name: 'issues.create', input: z.strictObject({
  deploymentId: DeploymentId, title: z.string().trim().min(1).max(256).refine(value => !value.includes('\0')),
  body: z.string().max(60000).refine(value => !value.includes('\0')), queue: z.boolean(),
}), output: z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), issue: z.number().int().positive() }),
  z.strictObject({ ok: z.literal(false), reason: z.enum(['forbidden', 'rate_limited', 'failed', 'logged_out']) }),
]) });
export type CreateIssueResult = z.infer<typeof issuesCreate.output>;

const AnswerText = z.string().trim().min(1).max(2000).refine(text => !text.includes('\0'));
export const issuesAnswer = defineRpc({ name: 'issues.answer', input: issuesGet.input.extend({
  questionId: Answer.shape.q, action: Answer.shape.action, value: z.union([AnswerText, z.literal(true)]).optional(), reason: AnswerText.optional(),
}), output: z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), reason: z.enum(['stale', 'logged_out', 'failed']) }),
]) });
export type AnswerRequest = z.infer<typeof issuesAnswer.input>;
export type AnswerResult = z.infer<typeof issuesAnswer.output>;

export const issuesRelabel = defineRpc({ name: 'issues.relabel', input: issuesGet.input.extend({ action: RelabelAction }), output: RelabelResult });

// Public explain v3. Strip unknown keys at every level, including reason facts.
const issueNumbers = z.array(z.number().int().positive());
const reason = z.union([
  z.object({ code: z.literal('blocked_by'), issues: issueNumbers }),
  z.object({ code: z.literal('not_queued'), queue: z.string(), needs_detail: z.union([z.string(), z.boolean()]).optional() }),
  z.object({ code: z.literal('in_delivery'), label: z.string() }),
  z.object({ code: z.literal('outside_active_milestone'), milestone: z.string().nullable(), active: z.string() }),
  z.object({ code: z.literal('release_milestone_incomplete'), milestone: z.string(), open_issues: z.union([issueNumbers, z.number().int()]) }),
  z.object({ code: z.enum(['held_by_live_runner', 'waiting_for_idle_runner']), slot: z.number().int() }),
  z.object({ code: z.literal('other_executor_live'), by: z.string(), run: z.string() }),
  z.object({ code: z.literal('scene_invalid'), branch: z.enum(['blocked', 'external_route']) }),
  z.object({ code: z.enum(['closed', 'epic_not_claimed', 'no_local_run_state', 'checks_pending', 'no_valid_run_state', 'repo_config_invalid', 'terminally_retained']) }),
  z.object({ code: z.string().regex(/^scene_(?!invalid$)[a-z0-9_]+$/) }),
]);
const reasons = z.array(reason);
const pr_url = z.string().regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/).nullable();
export const Explanation = z.object({
  claim: z.object({ claimable: z.boolean(), reasons }).nullable(),
  resume: z.object({ state: z.enum(['running', 'not_resumable', 'waiting', 'to_dispatch_blocked', 'resumable']), reasons,
    keep: z.object({ pr_url, worktree: z.boolean() }) }).nullable(),
  attempts: z.array(z.object({ by: z.string().nullable(), run_id: z.string().nullable(), started_at: z.string().nullable(),
    ended: z.enum(['failed', 'merged', 'requeued', 'yielded']).nullable(), reason_code: z.string().nullable(), pr_url,
    review_rounds: z.number().int().nonnegative().nullable() })),
}).refine(data => (data.claim === null) !== (data.resume === null));
export type Explanation = z.infer<typeof Explanation>;
export const issuesExplain = defineRpc({ name: 'issues.explain', input: issuesGet.input.extend({ manualRefresh: z.boolean().optional() }), output: observationSchema(Explanation) });
