import { jobMinutes, type Job } from './jobs';
import type { GithubAccount } from './github-account';
import type { CreateIssueResult, RelabelAction, RelabelResult, ReportSelection } from './issues';
import type { Problem } from './common';
import type { InventoryProblem } from './services';

const problemMessages: Record<Problem['code'] | InventoryProblem['code'], string> = {
  invalid_config: 'The deployment configuration is invalid.',
  invalid_identity: 'The deployment identity is invalid.',
  duplicate_deployment: 'The same deployment is configured more than once.',
  too_many_deployments: 'The host has more deployments than Orbi can show.',
  multiple_repositories: 'This deployment lists more than one repository.',
  not_set_up: 'This deployment has not been set up.',
  adapter_unknown: 'Orbi does not recognize this deployment adapter.',
  config_mismatch: 'The configuration does not match this deployment.',
  unsafe_path: 'Orbi cannot safely access this location.',
  read_failed: 'Orbi could not read the requested information.',
  read_limit: 'The host returned more data than Orbi can read.',
  disposed: 'The plugin stopped before the read finished.',
  process_failed: "Couldn't read from the host.",
  process_timeout: 'The host took too long to respond.',
  process_limit: 'The host is busy. Retrying shortly.',
  refresh_failed: 'Refresh failed. Try again.',
  auth_denied: 'GitHub denied access.',
  rate_limited: "GitHub's limit was reached. Retrying in a minute.",
  not_found: 'The requested item could not be found.',
  network_failed: 'The network request failed.',
  invalid_response: 'Orbi could not understand the response.',
  incomplete: 'Some information is missing.',
  deadline: 'Time ran out before the read finished.',
  unsupported_version: 'This version of Orbi is not supported.',
  shortcut_invalid: 'The workspace shortcut is not configured correctly.',
  runtime_unsupported: 'This host cannot run the requested operation.',
  malformed_record: 'Some service records could not be read.',
  row_limit: 'The host has more services than Orbi can show.',
};
export function problemText(problem: Problem | InventoryProblem): string {
  return problemMessages[problem.code];
}

function lookup(table: Record<string, string>, code: string): string {
  return Object.hasOwn(table, code) ? table[code] : `Unknown reason (${code})`;
}

const labels = {
  queue: 'Queued', in_progress: 'In progress', pr_opened: 'Pull request open', fix_needed: 'Fix needed',
  merged: 'Merged', blocked: 'Blocked', awaiting_merge: 'Waiting for merge', priority: 'High priority',
  epic: 'Epic', release: 'Release', content_only: 'Content only', ops_only: 'Operations only',
  human_review: 'Human review', needs_detail: 'Needs more detail',
};
export const labelText = (role: string) => lookup(labels, role);

const stages = {
  starting: 'Starting', implement: 'Making changes', review: 'Reviewing changes', checks: 'Checking the pull request',
  merge: 'Merging', release: 'Releasing',
};
export const stageText = (step: string | null) => step === null ? 'Stage unknown' : lookup(stages, step);

const failures = {
  github_transient: 'GitHub was temporarily unavailable.',
  tests_failed: 'Tests failed.',
  review_budget_exhausted: 'Orbi reached its review limit.',
  human_decision_required: 'A person needs to decide how to proceed.',
  credential_missing: 'GitHub or provider credentials are missing or were rejected.',
  provider_quota: 'The model provider quota is used up.',
  base_branch_missing: 'The configured base branch does not exist.',
  base_branch_changed: 'The repository changed its base branch.',
  base_ci_red: 'The same check also fails on the base branch. Fix it there first.',
  checks_permission_missing: 'The installation owner must allow Orbi to read checks.',
  release_failed: 'The release failed.',
  no_commit_delivered: 'The task ended without a commit.',
  no_file_change: 'The commits changed no files.',
  provider_balance: 'The model provider account is out of funds.',
  attachment_unavailable: 'Orbi could not read an issue attachment.',
  pr_body_fixes_missing: 'The pull request description no longer closes the issue on merge.',
  unclassified: 'Orbi could not identify the cause.',
};
export const failureText = (reason: string) => lookup(failures, reason);

const actions = {
  requeue: 'Ask the operator whether to put the issue back in the queue.',
  fix_ticket: 'Review the issue and fix the underlying problem.',
  decide: 'Decide what should happen next.',
  check_credentials: 'Check access permissions and credentials.',
  wait_quota: 'Wait for the provider quota to reset.',
  top_up_balance: 'Top up the model provider account.',
};
export const actionText = (action: string) => lookup(actions, action);

export function failureGuidance(failure: ReportSelection['failure']): string {
  if (failure.status !== 'available') return `The failure report is ${failure.status}. The cause, next step and retry safety are unknown. Ask the operator for the failure report.`;
  const { outcome, reason_code, action_code, retry_safe } = failure.data;
  const result = outcome === 'blocked' ? 'Orbi reported a blocked delivery.' : 'Orbi reported that a fix is needed.';
  const retry = retry_safe ? 'Orbi marked a retry as safe, but this is not permission to retry.' : 'Orbi did not mark a retry as safe.';
  return `${result} ${failureText(reason_code)} ${actionText(action_code)} ${retry}`;
}

const reasons = {
  closed: 'The issue is closed.',
  not_queued: 'The issue is not in the queue.',
  in_delivery: 'Delivery has already started.',
  outside_active_milestone: 'This issue is outside the active milestone.',
  held_by_live_runner: 'A worker is already handling this issue.',
  epic_not_claimed: 'Orbi skips epics because they only group related issues.',
  release_milestone_incomplete: 'The release milestone still has open issues.',
  blocked_by: 'Other issues must be resolved first.',
  no_local_run_state: 'This host has no working copy for the run.',
  other_executor_live: 'Another account started a run that has not reported an end.',
  waiting_for_idle_runner: 'The issue is waiting for a free worker.',
  checks_pending: 'Pull request checks have not finished.',
  scene_human_review_wait: 'The pull request is waiting for human review.',
  scene_pending: 'Orbi is waiting to recover the saved state.',
  no_valid_run_state: 'The working copy has no valid run record.',
  repo_config_invalid: 'The repository settings are invalid.',
  scene_invalid: 'The saved state is missing or invalid.',
  terminally_retained: 'Only a failed run remains, and it cannot resume.',
};
export function explainReasonText(reason: string | { code: string }): string {
  const code = typeof reason === 'string' ? reason : reason.code;
  if (!Object.hasOwn(reasons, code) && /^scene_[a-z0-9_]+$/.test(code)) return 'Orbi cannot resume from the saved state.';
  return lookup(reasons, code);
}

export function attemptReasonText(code: string) {
  if (code === 'checks_failed') return 'Pull request checks failed.';
  if (Object.hasOwn(failures, code)) return failureText(code);
  return Object.hasOwn(reasons, code) || code.startsWith('scene_') ? explainReasonText(code) : 'The reason is unknown.';
}

const questions = {
  pick_best: 'Choose the option best supported by the evidence.',
  missing_info: 'Orbi needs information only you can provide.',
  authority: 'A person must approve this decision.',
};
export const questionClassText = (decision: string) => lookup(questions, decision);

const statusWords = {
  available: 'Current', complete: 'Current', partial: 'Partial', stale: 'Stale',
  unavailable: 'Unavailable', loading: 'Loading', off: 'Off',
};
export const statusWord = (state: keyof typeof statusWords, reach = true) => reach ? statusWords[state] : 'Offline';

// The view supplies relative time so this formatter never reads the clock.
export function freshnessText(claim: { state: keyof typeof statusWords; reach: boolean }, observedAt: string | null): string {
  const word = statusWord(claim.state, claim.reach);
  return observedAt ? `${word} · Updated ${observedAt}` : word;
}

export const refreshGithubText = 'Refresh GitHub';

export function githubAccountText(account: GithubAccount, host: string) {
  if (account.state === 'connected') return `GitHub: ${account.login}`;
  if (account.state === 'logged_out') return `GitHub isn't connected on ${host}. Run gh auth login on that computer.`;
  return account.reason === 'not_installed' ? `GitHub CLI (gh) isn't installed on ${host}.` : `GitHub account unavailable on ${host}.`;
}

export function githubBudgetText(name: 'REST' | 'GraphQL', remaining: number, limit: number, reset: string | null) {
  return `${name} ${remaining.toLocaleString('en-US')} of ${limit.toLocaleString('en-US')}${reset ? `, resets ${reset}` : ''}`;
}

export const controlWarning = {
  stop: 'Stops within about a minute. Work already committed is pushed to the task branch; no pull request is opened.',
  close: (issue: number) => `Close #${issue}?`,
};
export const createIssueText = {
  newIssue: 'New issue', title: 'Title', body: 'Description', create: 'Create', queue: 'Start with Orbi',
  toggle: (on: boolean) => `Start with Orbi: ${on ? 'On' : 'Off'}`,
  error(repo: string, reason: Extract<CreateIssueResult, { ok: false }>['reason']) {
    const reasons = {
      forbidden: `this GitHub account can't create issues in ${repo}.`,
      rate_limited: 'GitHub is limiting requests. Wait a minute, then try again.',
      logged_out: 'sign in to GitHub on the host, then try again.',
      failed: `check ${repo} on GitHub before trying again.`,
    };
    return `Couldn't create the issue: ${reasons[reason]}`;
  },
};

export const relabelText = {
  stop: { label: 'Stop delivery', success: 'Issue closed. Orbi will stop within about a minute.' },
  hold: { label: 'Hold merge', success: 'Merge on hold.' },
  release: { label: 'Release hold', success: 'Merge hold released.' },
  drop: { label: "Don't resume", success: 'Orbi will not resume this run.' },
  approve: { label: 'Approve checklist', success: 'Checklist approved.' },
  unapprove: { label: 'Remove approval', success: 'Checklist approval removed.' },
  priority: { label: 'Mark high priority', success: 'Marked high priority.' },
  unpriority: { label: 'Remove high priority', success: 'High priority removed.' },
  close: { label: 'Close', success: 'Issue closed.' },
  reopen: { label: 'Reopen', success: 'Issue reopened.' },
  queue: { label: 'Queue for Orbi', success: 'Queued — Orbi will pick it up on its next check.' },
  unqueue: { label: 'Take out of queue', success: 'Taken out of the queue.' },
  retry: { label: 'Retry', success: 'Sent back to Orbi.' },
};
export function relabelMessage(action: RelabelAction, result: RelabelResult) {
  if (result.ok) return relabelText[action].success;
  if (result.partial === 'in_progress_removed') return 'Run dropped, but the issue is still queued. Tap Take out of queue to finish.';
  if (result.partial) return 'Blocked label removed, but re-queueing failed. Tap Queue for Orbi to finish.';
  if (result.reason === 'stale') return 'This issue changed. Refreshing.';
  const reason = {
    forbidden: 'GitHub denied permission. Check write access.',
    rate_limited: 'GitHub rate limit reached. Wait a minute and refresh.',
    failed: 'the request failed. Refresh and try again.',
  };
  if (action === 'stop' || action === 'close' || action === 'reopen') return `Couldn't update the issue: ${reason[result.reason]}`;
  return `Couldn't change labels: ${reason[result.reason]}`;
}

export const confirmation = {
  stop: 'Stop finishes or stops running work, then disables the timers.',
  update: 'Update stops workers, updates the engine and starts again.',
  slots: 'Changing slots waits for running work to finish, then changes how many workers can run.',
};
export const missingHelper = (host: string) => `Kit's Orbi helper isn't installed on ${host}.`;
export const refusedCopy = {
  prune_target_changed: 'Things changed since the preview. Preview again.',
  already_deployed: 'Already deployed', checkout_conflict: 'Checkout conflict. Check the repository folder.',
  push_required: 'Check the repository name and your GitHub push access.',
  model_unavailable: 'Model unavailable. Reopen New deployment to refresh the choices.',
  busy: 'Another job is running. Try again when it finishes.',
  deployment_unavailable: 'This deployment is unavailable. Refresh services.',
  disposed: 'The plugin is stopping. Refresh services.',
};
const jobReasons: Record<string, string> = {
  pin_mismatch: "the engine checkout doesn't match its pinned version",
  update_busy: 'workers are still busy',
  command_timeout: 'the helper timed out waiting for a command',
  config_invalid: 'the deployment configuration is invalid',
  config_mismatch: "the configuration doesn't match this deployment",
  target_changed: 'the deployment changed during the operation',
  unknown_target: 'the deployment could not be found',
  scheduler_unavailable: 'the scheduler is unavailable',
  unit_conflict: 'another service uses the same unit name',
  source_unavailable: 'the engine source is unavailable',
  release_unverified: 'the engine release could not be verified',
  prerequisite_missing: 'a required tool is missing',
  unknown_status: 'the helper returned an unexpected status',
};
export const ticketText = {
  amend: { label: 'Add these criteria and start', verb: 'add the criteria', success: 'Added the criteria.' },
  split: { label: 'Create these issues', verb: 'create the issues', success: 'Child issues:' },
  fix_base: { label: 'Fix the base branch', verb: 'request a base fix', success: 'Base fix issues:' },
  rejected: "Orbi didn't apply it.", running: 'Running Orbi…', stale: 'The issue may have changed. Refresh it before trying again.',
  busy: 'Another job is running. Try again when it finishes.', unavailable: 'Could not check the result. Refresh the issue.',
  unverified: 'Orbi finished, but the changes could not be verified. Refresh the issue.',
};

const doctorFailures = {
  engine_source: 'the engine source check failed', deploy_home: 'the deployment folder check failed',
  transport: 'the connection check failed', unit_drift: 'service definitions differ from the expected settings',
  unmanaged_units: 'some services are not managed by Orbi', source_pool: 'the shared source check failed',
  model_provider: 'the model provider check failed', cli_source: 'the command-line tool source check failed',
  merge_gate: 'the merge requirements check failed', timer: "a worker timer isn't enabled",
};
const prerequisiteFailures = {
  python: 'Python check failed.', platform: 'Platform check failed.', commands: 'Required commands check failed.',
  gh: 'GitHub CLI check failed.', gh_auth: "GitHub CLI isn't logged in.", pi: 'Pi check failed.',
  config: 'Configuration check failed.', systemd_session: 'User systemd session check failed.',
  launchd_session: 'User launchd session check failed.', repo_access: 'Repository access check failed.',
  transport: 'Connection check failed.', model_provider: 'Model provider check failed.',
};
function healthText({ state, version, doctor, prerequisites, host_load: load }: NonNullable<Job['health']>) {
  const heading = { ok: 'Healthy', attention: 'Needs attention', unknown: 'Health unknown' }[state];
  const failures = doctor.failed?.map(name => doctorFailures[name]).join('; ');
  return [failures ? `${heading}: ${failures}.` : heading,
    `Doctor: ${doctor.state}`, doctor.unknown?.length ? 'Merge requirements unknown.' : '',
    ...(prerequisites.failed ?? []).map(name => prerequisiteFailures[name]), version && `Engine ${version}`,
    `Host load${load.load_1m === undefined ? '' : ` ${load.load_1m}`}${load.cpus === undefined ? '' : ` on ${load.cpus} CPUs`} (${load.state})`,
  ].filter(Boolean).join('\n');
}

const mutationWarning = ' Some changes may have been applied.';
export function updateRowText(row: NonNullable<Job['deployments']>[number]) {
  const status = row.status === 'failed' ? "Couldn't update" : row.status === 'pending' ? 'Pending'
    : row.status === 'updated' ? 'Updated' : 'Already up to date';
  return `${row.repo ?? 'Unknown repository'} · ${status}${row.error ? ` (${row.error})` : ''} · ${row.oldVersion ?? '?'} → ${row.newVersion ?? '?'}`
    + (row.mutated ? mutationWarning : '');
}
export function jobText(job: Job, slots?: number, now = Date.now()) {
  const { action, state, status, reason } = job;
  if (action === 'ticket') {
    const copy = ticketText[job.command];
    if (state === 'running' || state === 'rejected') return ticketText[state];
    if (state === 'failed') return `Couldn't ${copy.verb} (${reason}).`;
    return job.changes?.length ? [copy.success, ...job.changes].join('\n') : ticketText.unverified;
  }
  const settings = { model: 'Changing model', milestone: 'Setting milestone', update_all: 'Updating all deployments' };
  if (state === 'running') {
    if (action === 'create') return job.phase === 'clone' ? creation.clone : job.phase === 'slots' ? creation.setup : creation.starting;
    const progress = { ...settings, remove: 'Removing', health: 'Checking health', notify: 'Sending test message', prune: 'Checking cleanup', suggest: 'Reading the repository', start: 'Starting', stop: 'Stopping', update: 'Updating', slots: 'Setting slots' };
    return `${progress[action]}… ${Math.max(0, Math.floor((now - Date.parse(job.startedAt)) / 60000))} min`;
  }
  if (action === 'remove') {
    if (state === 'succeeded') return 'Removed. The archive can restore it.';
    if (reason === 'checkout_inside_deploy_home') return "Couldn't remove: the checkout is inside the deploy home. Separate them first.";
    if (reason === 'cross_device') return "Couldn't remove: the deploy home and archive must be on the same filesystem.";
    if (reason === 'insights_running') return "Couldn't remove: insights are running. Wait for them to finish.";
    if (reason === 'record_failed') return "Couldn't remove: the timer list couldn't be saved in ~/.local/state. Nothing was stopped.";
    if (reason === 'archive_failed' || reason === 'reload_failed' || reason === 'timeout' || reason === 'interrupted')
      return `Removal incomplete (${reason}). Check the archive and service timers before retrying.`;
    if (reason === 'process_failed' || reason === 'deployment_unavailable') return `Couldn't remove (${reason}). Refresh services and check the deployment.`;
    return `Couldn't remove: stopping didn't finish (${reason}).`;
  }
  if (action === 'health') return job.health ? healthText(job.health) : `Couldn't check health (${reason}).`;
  if (action === 'notify') return state === 'succeeded' ? 'Test message sent' : `Couldn't send (${reason}). Check the chat settings in orbi.toml.`;
  if (action === 'prune') {
    const error = reason === 'prune_target_changed' ? refusedCopy.prune_target_changed : `Couldn't clean up (${reason}). Preview again.`;
    if (state === 'failed' && job.removed) {
      const { units } = job.removed;
      return `Removed ${units} unit ${units === 1 ? 'file' : 'files'} before cleanup stopped. ${error}`;
    }
    if (job.removed) {
      const { worktrees, units } = job.removed;
      return `Removed: ${worktrees} ${worktrees === 1 ? 'worktree' : 'worktrees'}, ${units} ${units === 1 ? 'unit file' : 'unit files'}.`;
    }
    if (!job.candidates) return error;
    return job.candidates.map(item => item.kind === 'worktree' ? `Worktree: ${item.name}`
      : `Unit template: ${item.name} · ${item.reason === 'config_missing' ? 'Configuration missing' : 'Repository missing'}`).join('\n') || 'Nothing to clean up';
  }
  if (action === 'suggest') return state === 'succeeded' ? 'Suggestions ready' : `Couldn't get suggestions (${reason}).`;
  if (state === 'succeeded' && action === 'model') return `Model changed to ${job.model}`;
  if (state === 'succeeded' && action === 'milestone') return `Milestone set to ${job.title}`;
  if (action === 'update_all' && reason === 'incomplete') return "Some deployments didn't update";
  if (state === 'succeeded' && status) return {
    complete: 'All deployments updated',
    started: 'Started', 'already-running': 'Already running', stopped: 'Stopped', updated: 'Updated',
    unchanged: 'Already up to date', up_to_date: 'Already up to date', applied: slots ? `Slots set to ${slots}` : 'Slots updated',
  }[status];
  if (action === 'create' && job.phase === 'slots') return `Created with 1 slot; setting slots failed (${reason}).`;
  const verb = action === 'slots' ? 'set slots' : action === 'model' ? 'change the model'
    : action === 'milestone' ? 'set the milestone' : action === 'update_all' ? 'update all deployments' : action;
  const description = reason && Object.hasOwn(jobReasons, reason) ? jobReasons[reason] : null;
  const subject = action === 'model' || action === 'milestone' || action === 'update_all' ? settings[action]
    : action === 'slots' ? 'Setting slots' : action[0].toUpperCase() + action.slice(1);
  const message = action === 'model' && reason === 'provider_unavailable'
    ? `This deployment's model catalog doesn't include ${job.model}.`
    : reason === 'timeout'
    ? `${subject} didn't finish in ${jobMinutes[action === 'create' ? job.phase ?? 'start' : action]} minutes. The deployment may be paused.`
    : `Couldn't ${verb}${description ? `: ${description}` : ` (${reason})`}.`;
  return message + (job.mutated ? mutationWarning : '');
}

export const answerText = {
  pending: 'Answered — Orbi acts on it at its next check (within about 5 minutes).',
  stale: 'Question changed or already answered. Refresh the issue.',
  logged_out: 'Sign in to GitHub with gh on the daemon host, then refresh the issue.',
  failed: 'Could not verify the answer. Refresh the issue before trying again.',
};

export const creation = {
  title: 'New deployment', back: 'Back to Services', repo: 'Search or enter OWNER/REPO', deployed: 'Already deployed',
  model: 'Model', paid: 'Allow a paid (metered) model', slots: 'Slots', decrease: 'Decrease slots', increase: 'Increase slots',
  submit: 'Create', loading: 'Loading repositories…', unavailable: 'Check GitHub access on this host and try again.',
  none: 'No models found. Configure a Pi provider and model on an existing Orbi deployment first.',
  starting: 'Starting…', setup: 'Setting up…', clone: 'Cloning…',
  unknown: 'Request outcome unknown. Check Services before trying again.',
  success: 'Created. Waiting for the linked service…',
  modelLabel: (provider: string, model: string, count: number) => `${provider}/${model} · used by ${count}`,
  conflict: (repo: string) => `A different repository already uses /…/${repo.split('/')[1]}'s folder name.`,
};

export const suggestText = {
  suggest: 'Suggest', confirm: 'Get suggestions', create: 'Create issue', open: (issue: number) => `Open #${issue}`,
  budget: 'Orbi reads the repository with your model. This uses model budget and takes a few minutes.',
  failed: "Couldn't get suggestions (suggest_failed).", empty: 'No suggestions this time.',
};
