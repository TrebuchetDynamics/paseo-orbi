import { z } from 'zod';
import { Progress, Failure, StopAction, StopQuestion, Answer, Scene, BaseCi, Receipt, type ReportSelection } from '../shared/issues';

// Contracts checked against Orbi v0.7.48: public-contracts, journal, progress_summary,
// comment_kind, failure, scene, base_ci_red and delivery_comment. No prose fallback.
export const Comment = z.object({ created_at: z.iso.datetime().optional(), html_url: z.string().optional(), id: z.number().int().positive(), updated_at: z.iso.datetime(), user: z.object({ login: z.string() }), body: z.string() });
export type Comment = z.infer<typeof Comment>;
const RunId = z.string().regex(/^[0-9a-f]{8}$/);
const SceneInput = z.object({ schema: z.literal(1), run_id: RunId, base_branch: z.string().min(1), base_sha: z.string().min(1), pr_url: z.string().min(1), external: z.string(), review_round: z.number().int().nonnegative(), base_advance_round: z.number().int().nonnegative().optional(), verdict_head_unknown_round: z.number().int().nonnegative().optional() }).strict();
const ProgressInput = Progress.extend({ activity: z.object({ at: z.iso.datetime().nullable(), kind: z.enum(['read', 'edit', 'command', 'analysis']), target: z.string().nullable() }).strict().nullable() });
const BaseInput = z.object({ schema: z.literal(1), state: z.enum(['waiting', 'resuming', 'merged', 'stale']), base_branch: z.string().min(1), base_sha: z.string().min(1), pr: z.number().int(), failing_checks: z.array(z.string().min(1)) }).strict();

// Orbi 69e9cfe, question.py: validate the full stop but keep confirm
// criteria, answer reasons and option URLs out of the read model.
const Text = z.string().trim().min(1);
const Option = z.strictObject({
  label: Text, description: Text, action: StopAction, url: Text.optional(), consequence: Text.optional(),
  recommended: z.boolean().optional(), reason: Text.optional(),
}).refine(o => o.action !== 'link' || o.url).transform(o => ({ ...o, recommended: o.recommended ?? o.label.endsWith('(Recommended)') }))
  .refine(o => !o.recommended || o.reason);
const prompt = { id: Text, summary: Text, question: Text, details: Text.optional(), header: Text.optional() };
const QuestionInput = z.strictObject({
  schema: z.literal(1), decision_class: StopQuestion.shape.decision_class,
  question: z.union([
    z.strictObject({ ...prompt, kind: z.literal('choice').optional(), options: z.array(Option).min(2).max(4).refine(list => list.filter(o => o.recommended).length <= 1) }),
    z.strictObject({ ...prompt, kind: z.literal('confirm'), action: StopAction.exclude(['link']), criterion: Text.optional() }).refine(q => q.action !== 'amend_requeue' || q.criterion),
    z.strictObject({ ...prompt, kind: z.literal('text').optional() }),
  ]),
}).transform(({ decision_class, question: q }) => ({
  decision_class, id: q.id, summary: q.summary, question: q.question, details: q.details,
  kind: q.kind ?? ('options' in q ? 'choice' as const : 'text' as const),
  options: 'options' in q ? q.options.map(({ url, ...option }) => option) : [],
  action: 'action' in q ? q.action : undefined,
}));
const AnswerInput = Answer.extend({ reason: Text.optional() }).transform(({ q, action, value, by }) => ({ q, action, value, by }));

export function repositoryPr(repo: string, url: string): number | null {
  const prefix = `https://github.com/${repo}/pull/`;
  if (!url.startsWith(prefix)) return null;
  const suffix = url.slice(prefix.length);
  const number = Number(suffix);
  return /^[1-9][0-9]*$/.test(suffix) && Number.isSafeInteger(number) ? number : null;
}
function unquoted(body: string, omitted: string[] = []): string {
  let fence: string | null = null;
  return body.split(/\r?\n/).flatMap(line => {
    const delimiter = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length) fence = null;
      return omitted;
    }
    return !fence && !/^\s*>/.test(line) && !/^ {4}|^\t/.test(line) ? [line] : omitted;
  }).join('\n');
}
type Formal = { comment: Comment; run: string | null; kind: string | null; prefix: string };
function formal(comment: Comment): Formal | null {
  const run = comment.body.match(/^<!-- orbi:run=([0-9a-f]{8}) -->(?:\r?\n|$)/);
  // Human answers have their own prefix, and cannot establish a run.
  if (!run && !comment.body.startsWith('<!-- orbi:answer:')) return null;
  const rest = comment.body.slice(run?.[0].length ?? 0);
  const kind = rest.match(/^<!-- orbi:comment=([a-z-]+) -->(?:\r?\n|$)/);
  if (rest.startsWith('<!-- orbi:comment=') && (!kind || !['started', 'failure', 'review-round', 'merged', 'requeued'].includes(kind[1]))) return null;
  // Automatic requeue decisions are read separately, never as scene or progress.
  if (kind?.[1] === 'requeued') return { comment, run: run?.[1] ?? null, kind: kind[1], prefix: '' };
  // Only contiguous hidden blocks are official. Never scan prose/fences for metadata.
  let prefix = '', remaining = rest;
  while (remaining.startsWith('<!-- orbi:')) {
    const end = remaining.indexOf('-->');
    if (end < 0) { prefix += remaining; break; }
    prefix += remaining.slice(0, end + 3) + '\n';
    remaining = remaining.slice(end + 3);
    if (!remaining.startsWith('\n') && !remaining.startsWith('\r\n')) break;
    remaining = remaining.replace(/^\r?\n/, '');
  }
  return { comment, run: run?.[1] ?? null, kind: kind?.[1] ?? null, prefix };
}
// The blocked exit adds the help line, then the GitHub writer adds the runner footer.
function reportTail(record: Formal) {
  const tail = unquoted(record.comment.body, ['#']).trimEnd()
    .replace(/\n\n<!-- runner=[^>\n]+ -->$/, '');
  return record.kind === 'failure' ? tail.replace(/\n\n(?:Need help\? Join the Orbi community: |需要帮助？加入 Orbi 用户群：)https:\/\/t\.me\/\+kJRTTpFGBRU0M2Y9$/, '') : tail;
}
// Stop authority follows creation, not the edit timestamps used by run reports.
function proposal(comments: Comment[]): ReportSelection['proposal'] {
  const stop = comments.find(c => /^(?:@\S+\r?\n)?<!-- orbi:run=[0-9a-f]{8} -->\r?\n<!-- orbi:clarify-stop:[0-9a-f]{64} -->/.test(c.body));
  if (!stop) return;
  const body = stop.body.split(/\r?\n/);
  const start = body.findIndex(line => line.trim().startsWith('<!-- orbi:suggestion:'));
  const kind = body[start]?.trim().match(/^<!-- orbi:suggestion:v1 kind=(criteria|split) -->$/)?.[1];
  const end = body.findIndex((line, i) => i > start && line.trim() === '<!-- /orbi/suggestion -->');
  if (!kind || end < 0) return;
  const lines = body.slice(start + 1, end).filter(line => line.trim());
  if (!lines.length) return;
  if (kind === 'criteria') {
    if (!lines.every(line => /^- \S/.test(line.trim()))) return;
  } else {
    const seen = new Set<number>();
    for (let i = 0; i < lines.length; i += 2) {
      const item = lines[i].trim().match(/^(\d+)\. \S/);
      const after = lines[i].trim().match(/(?:\(after |（等第 )(\d+)(?:\)| 条）)$/);
      if (!item || seen.has(+item[1]) || (after && !seen.has(+after[1]))
        || !/^   (?:Acceptance: |验收：)\S/.test(lines[i + 1] ?? '')) return;
      seen.add(+item[1]);
    }
  }
  return { command: kind === 'criteria' ? 'amend' : 'split', lines, commentId: stop.id, updatedAt: stop.updated_at };
}

export function trustedComments(raw: unknown[], trusted: readonly string[]) {
  return raw.flatMap(value => {
    const parsed = Comment.safeParse(value);
    return parsed.success && trusted.some(login => login.toLowerCase() === parsed.data.user.login.toLowerCase()) ? [parsed.data] : [];
  }).sort((a, b) => (a.created_at && b.created_at ? Date.parse(b.created_at) - Date.parse(a.created_at) : 0) || b.id - a.id);
}

export function selectReports(repo: string, issue: number, raw: unknown[], trusted: readonly string[], complete: boolean): ReportSelection {
  const missing = () => ({ status: 'missing' as const, attribution: null });
  const result: ReportSelection = { selectedRunId: null, attribution: null, complete, problems: complete ? [] : [{ source: 'github', code: 'incomplete' }], progress: missing(), failure: missing(), question: missing(), questionUrl: null, answer: missing(), scene: missing(), baseCi: missing(), mergedReceipt: missing(), prIdentity: { status: 'missing' } };
  // Initial incomplete reads cannot establish a current run.
  if (!complete) return result;
  const comments = trustedComments(raw, trusted);
  const suggestion = proposal(comments);
  if (suggestion) result.proposal = suggestion;
  const records = comments.flatMap(comment => {
    const record = formal(comment); return record ? [record] : [];
  }).sort((a, b) => Date.parse(b.comment.updated_at) - Date.parse(a.comment.updated_at) || b.comment.id - a.comment.id);
  const latest = records.find(r => r.run);
  if (!latest) return result;
  result.selectedRunId = latest.run;
  const current = records.filter(r => r.run === result.selectedRunId);
  const attribution = (r: Formal) => ({ repo, issue, commentId: r.comment.id, updatedAt: r.comment.updated_at });
  result.attribution = attribution(latest);
  function block<T>(name: string, schema: z.ZodType<T>, eligible: (r: Formal) => boolean = () => true) {
    const r = current.find(r => eligible(r) && (name === 'failure' || name === 'base-ci-red' || (name === 'scene' && r.kind === 'review-round') || r.prefix.includes(`<!-- orbi:${name}:`)));
    if (!r) return missing();
    let source = r.prefix;
    // base_ci_red.comment_body ends with the block, optionally followed by
    // the engine's fix-issues receipt. Strip only that literal final paragraph
    // before checking the block's position and ignoring quoted/fenced examples.
    if (name === 'base-ci-red' && result.failure.status === 'available' && result.failure.data.reason_code === 'base_ci_red') {
      // Keep a placeholder for excluded lines so filtering can't create a valid tail.
      const tail = reportTail(r)
        .replace(/\n\n<!-- orbi-base-ci-red-fix-issues scene=[0-9a-f]{16} -->$/, '');
      if (/\n<!-- orbi:base-ci-red:[^\n]*$/.test(tail)) source = tail.split('\n').filter(line => line.startsWith('<!-- orbi:base-ci-red:')).join('\n');
    }
    return parseBlock(name, schema, r, source);
  }
  function parseBlock<T>(name: string, schema: z.ZodType<T>, r: Formal, source: string) {
    const attr = attribution(r);
    if (!source.includes(`<!-- orbi:${name}:`)) return { status: 'missing' as const, attribution: attr };
    const tokens = source.match(new RegExp(`<!-- orbi:${name}:[^\\n]*`, 'g')) ?? [];
    if (tokens.length !== 1) return { status: 'invalid' as const, attribution: attr };
    const match = tokens[0].match(new RegExp(`^<!-- orbi:${name}:v([0-9]+) ([\\s\\S]*?) -->$`));
    if (!match) return { status: 'invalid' as const, attribution: attr };
    if (match[1] !== '1') return { status: 'unsupported' as const, attribution: attr };
    try {
      const data = schema.parse(JSON.parse(match[2]));
      return { status: 'available' as const, data, attribution: attr };
    } catch { return { status: 'invalid' as const, attribution: attr }; }
  }
  const progress = block('progress', ProgressInput, r => r.kind === null && r.prefix.startsWith('<!-- orbi:progress:'));
  result.progress = progress.status === 'available' ? { ...progress, data: { ...progress.data, activity: progress.data.activity ? { ...progress.data.activity, target: null } : null } } : progress;
  result.failure = block('failure', Failure, r => r.kind === 'failure');
  const stop = current.find(r => r.kind === 'failure' || r.kind === 'requeued');
  if (stop) {
    // failure_report + stop_comment append the question before the help line;
    // question.py ends an automatic requeue with a question/answer pair.
    // comment_format.with_runner_marker appends a final paragraph on GitHub.
    const tail = reportTail(stop);
    const automatic = stop.kind === 'requeued'
      ? tail.match(/\n(<!-- orbi:question:[^\n]*)\n(<!-- orbi:answer:[^\n]*)$/) : null;
    let source = stop.prefix.includes('<!-- orbi:question:') ? stop.prefix : automatic?.[1];
    if (stop.kind === 'failure' && result.failure.status === 'available') {
      const final = tail
        .match(/\n\n(<!-- orbi:question:[^\n]*)$/);
      if (final) source = (source ?? '') + final[1];
    }
    const question = source ? parseBlock('question', QuestionInput, stop, source) : missing();
    result.question = question;
    if (question.status === 'available') {
      result.questionUrl = stop.comment.html_url ?? null;
      for (const r of records) {
        if (r.run && r.run !== stop.run) continue;
        const reply = r === stop ? automatic?.[2] : r.kind === null ? r.prefix : undefined;
        if (reply?.startsWith('<!-- orbi:answer:')) {
          const answer = parseBlock('answer', AnswerInput, r, reply);
          if (answer.status !== 'available' || answer.data.q === question.data.id) {
            result.answer = answer;
            break;
          }
        }
        if (r === stop) break;
      }
    }
  }
  const scene = block('scene', SceneInput);
  result.scene = scene.status === 'available'
    ? scene.data.run_id !== result.selectedRunId || !repositoryPr(repo, scene.data.pr_url) ? { status: 'invalid', attribution: scene.attribution }
      : { ...scene, data: Scene.parse({ run_id: scene.data.run_id, pr_url: scene.data.pr_url, review_round: scene.data.review_round }) }
    : scene;
  const base = block('base-ci-red', BaseInput, r => r.kind === 'failure');
  result.baseCi = base.status === 'available' ? { ...base, data: BaseCi.parse({ state: base.data.state, pr: base.data.pr, failing_checks: base.data.failing_checks }) } : base;
  const merged = current.find(r => r.kind === 'merged');
  if (merged) {
    const attr = attribution(merged);
    result.mergedReceipt = { status: 'invalid', attribution: attr };
    // Remove quoted/fenced lookalikes before recognizing a real details element.
    const body = unquoted(merged.comment.body);
    const blocks = [...body.matchAll(/<details><summary>[^\n]*<\/summary>\n([\s\S]*?)<\/details>/g)];
    if (blocks.length === 1 && (body.match(/<details\b/g) ?? []).length === 1) {
      const fields: Record<string, string | number> = {};
      let valid = true;
      for (const line of blocks[0][1].split('\n')) {
        if (!line.trim()) continue;
        const row = line.match(/^- (merge_commit|review_rounds|commits|external_commits|run_id|pr_url)=(\S+)$/);
        if (!row || row[1] in fields) { valid = false; break; }
        const numeric = ['review_rounds', 'commits', 'external_commits'].includes(row[1]);
        if (numeric && !/^(0|[1-9][0-9]*)$/.test(row[2])) valid = false;
        fields[row[1]] = numeric ? Number(row[2]) : row[2];
      }
      const parsed = Receipt.safeParse(fields);
      if (valid && parsed.success && parsed.data.run_id === result.selectedRunId && repositoryPr(repo, parsed.data.pr_url)) result.mergedReceipt = { status: 'available', data: parsed.data, attribution: attr };
    }
  }
  const s = result.scene, receipt = result.mergedReceipt;
  if (s.status === 'invalid' || receipt.status === 'invalid' || s.status === 'unsupported' || receipt.status === 'unsupported') result.prIdentity = { status: 'invalid' };
  else if (s.status === 'available' && receipt.status === 'available' && (s.data.pr_url !== receipt.data.pr_url || s.data.run_id !== receipt.data.run_id)) result.prIdentity = { status: 'conflict' };
  else {
    const identity = s.status === 'available' ? s.data : receipt.status === 'available' ? receipt.data : null;
    if (identity) result.prIdentity = { status: 'available', number: repositoryPr(repo, identity.pr_url)!, url: identity.pr_url, runId: identity.run_id, source: s.status === 'available' ? 'scene' : 'receipt' };
  }
  return result;
}
