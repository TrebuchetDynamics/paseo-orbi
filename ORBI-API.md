# Orbi — host services and API surface

Reference for listing and inspecting every Orbi service on a host, plus the
commands and the one HTTP API Orbi actually exposes. Project/repo names in the
examples are anonymized as `orbi-project-01` … `orbi-project-08`.

---

## 0. Public read-only documents

`deployments.list({manualRefresh?: boolean})` discovers up to 32 deployments from the [host inventory](docs/operator-guide.md#host-service-inventory). For each runner family the daemon reads `systemctl --user show <unit> -p WorkingDirectory -p Environment` (lowest loaded service instance, otherwise `@1`). It parses named properties, not positional values. Absolute `ORBI_CONFIG` wins over `WorkingDirectory/orbi.toml`. Only a validated single-repository deployment can be read by ID. Environment, configuration paths and CLI locations stay on the daemon. Local `<deploy_home>/.orbi/bin/orbi --version` supplies the retention profile once per home per discovery; failure yields `orbi-unknown` without disabling reads. Startup and manual refresh bypass the one-minute discovery interval.

The monitoring reader allows exactly these [public contracts](https://github.com/orbi-build/orbi/blob/69e9cfe84fe52429e25ea5ddb1d02b4646dc4a09/docs/public-contracts.mdx#machine-readable-output). `N` is a positive safe integer. Other commands below are host reference, **not** plugin permissions.

| Invocation | Document | When a reader may request it |
|---|---|---|
| `orbi status --json [--issue N]` | v1: capacity, slots, active or confirmed deliveries, ready and result issues | Only while a consuming screen is visible; cache for 30 seconds |
| `orbi explain N --json` | v3: issue, claim or resume reasons, delivery attempts | Issue selection, Refresh or rechecking stop, drop, approve and close |
| `orbi config --json` | v1: repository policy and effective settings with sources | Deployment detail, issue actions or manual Refresh; recheck before relabeling |

Separately, `github.account({ manualRefresh?: boolean })` reads the host's `gh api user` and `gh api rate_limit` without a deployment ID. It returns `state` (`connected`, `logged_out` or `unavailable`), `observedAt`, `login`, `rest` (core) and `graphql`. Each budget contains `remaining`, `limit` and ISO `resetAt`. Login and budgets are null when disconnected; `unavailable` distinguishes `not_installed` from `read_failed`. Cache for 60 seconds unless manually refreshed. The rate-limit endpoint does not spend API budget.

Issues and Blockers use `issues.explain` for the selected issue. Configured repositories reads effective settings through the server runner. Each reader declares supported integer document versions, not an engine release. Require one JSON object and exit zero, except for config v1 policy diagnostics (exit 1 with `read_failed`, exit 3 with `invalid`). Any other nonzero exit (even with stdout), `*_failed`, timeout, output overflow, malformed response or unsupported version fails only that feature. Keep its last good observation stale with its timestamp. Never couple host systemd inventory to a command.

Use the discovered deployment binary and configuration [described in setup](docs/operator-guide.md#setup). Share identical in-flight requests per deployment. A rate limit in a `*_failed ... reason=` line pauses all its commands for 60 seconds or until manual Refresh. Never send raw output, stderr, local paths or PIDs over RPC. Project documented fields only; path settings become set/unset. Monitoring writes no Orbi state, GitHub data, labels or files. Issue label and state changes require an explicit action.

### Issue detail actions

`issues.get({deploymentId, issue})` returns the permitted `actions` with the issue. `issues.relabel({deploymentId, issue, action})` takes only the actions below, never a repository, label or URL from the client. The daemon uses the discovered `labels.toml` roles and the matching repository’s effective `keys.dispatch_label.value` from `orbi config --json` (fallback when unset: role `queue`). If the config read fails, the daemon does not guess the dispatch label or write. It reads the issue again without using cached labels before writing with the daemon user's `gh` credentials. Only `reopen` applies to closed issues. For controls that depend on runner or review status, the daemon checks `orbi explain N --json` v3 again, matching repository and issue. An unavailable explanation is not evidence that a runner stopped.

| Action | Fresh precondition and effect |
|---|---|
| Queue for Orbi (`queue`) | Open, no dispatch label and no `in_progress`, `pr_opened`, `fix_needed`, `awaiting_merge`, `merged`, `needs_detail`, `human_review`, `blocked` or `epic` label. Add dispatch. |
| Take out of queue (`unqueue`) | Dispatch label present. Remove it. |
| Retry (`retry`) | `blocked` present without a merge stage (`pr_opened`, `fix_needed`, `awaiting_merge`) and a complete fresh report scan shows no outstanding stop question. Look up `repos/OWNER/REPO/pulls?state=open&head=OWNER:orbi/OWNER-REPO-issue-N` first. Remove `blocked`, then add `fix_needed` for an open PR, otherwise dispatch. |
| Stop delivery (`stop`) | `in_progress` and `held_by_live_runner` in `resume.reasons`. Confirm to close as `not_planned`. Orbi stops within about a minute, pushing committed work without opening a PR. |
| Hold merge (`hold`) / Release hold (`release`) | At a merge stage, add `blocked` if absent or remove only `blocked` if present. |
| Don't resume (`drop`) | `in_progress` with resume reasons containing neither `held_by_live_runner` nor `other_executor_live`. Remove `in_progress`, then dispatch if present. |
| Approve checklist (`approve`) / Remove approval (`unapprove`) | Add `human_review` only when absent and `resume.reasons` includes `scene_human_review_wait`. Remove it when present. |
| Mark high priority (`priority`) / Remove high priority (`unpriority`) | Non-epic. Add the `priority` label if absent or remove it if present. |
| Close (`close`) | No `held_by_live_runner` in resume reasons. Confirm to close as `completed`. |
| Reopen (`reopen`) | Closed issue. Set state to `open`. |

State changes use `gh api --method PATCH repos/R/issues/N -f state=closed -f state_reason=not_planned` (Stop), the same command with `state_reason=completed` (Close), or `gh api --method PATCH repos/R/issues/N -f state=open` (Reopen). Pull requests are not valid targets.

The only label writes are `gh api --method POST repos/R/issues/N/labels -f 'labels[]=NAME'` and `gh api --method DELETE repos/R/issues/N/labels/ENCODED_NAME`. The result is `{ok:true}` or `{ok:false, reason}`. A changed precondition returns `stale` without writing. Other reasons are `forbidden` (403 without a rate limit), `rate_limited` (a write pauses GitHub requests for 60 seconds), and `failed`. If the second Retry write fails, the result is `{ok:false, reason:'failed', partial:'blocked_removed'}`. Tap **Queue for Orbi** to finish. If the second Drop write fails, `partial` is `in_progress_removed`. Tap **Take out of queue** to finish. The server invalidates cached reads and the screen requests the issue and explanation again after each action.

### New issue

`issues.create({deploymentId, title, body, queue})` trims the title (1–256 characters) and accepts a description up to 60,000 characters. The daemon resolves the deployment repository and runs `gh api --method POST repos/R/issues -f title=TITLE -f body=BODY` as argv. **Start with Orbi** defaults on: only when `queue` is true, append `-f 'labels[]=NAME'` using the same effective dispatch label and fallback as Queue above. With it off, no workflow config read or label is required.

On `{ok:true, issue:N}`, invalidate issue lists and open issue N. On `{ok:false, reason}`, keep the draft. `forbidden` means check repository permissions, `logged_out` means sign in on the host, `rate_limited` pauses GitHub requests for 60 seconds, and `failed` means check GitHub before retrying to avoid duplicates.

### Ticket commands

`issues.get` can include `ticket: {command, lines, commentId, updatedAt}`. The lines are read-only. On an open issue with `needs_detail`, only the newest trusted clarification stop in creation order counts (optional mention, run marker, `orbi:clarify-stop:<digest>`). A missing or invalid suggestion there supersedes older proposals. `kind=criteria` offers `amend` unless the body already contains `<!-- orbi:acceptance:v1 -->`; `kind=split` offers `split`. For `blocked`, `fix_base` requires the current trusted failure to be `base_ci_red` with a `waiting` base CI block.

`issues.command({deploymentId, issue, command: 'amend' | 'split' | 'fix_base'})` re-reads the issue and comments. The issue screen also supplies the optional `expected: {commentId, updatedAt}` from the displayed ticket so another reader refreshing the server cache cannot authorize a different proposal. It returns `{refused: 'stale' | 'busy'}` or `{jobId}`. The daemon runs `<deploy_home>/.orbi/bin/orbi <amend|split|fix-base> --config <config> --repo <R> --issue <N>` in `deploy_home`, never a slash comment. One ticket job per issue, ten-minute timeout.

Follow the ID in `jobs.list({deploymentId})` (`kind: 'ticket'`, `issue`, `command`). Only exit 0 means `succeeded`. On exit 1 a new trusted `orbi-<command>-command-rejected` receipt means `rejected`; `-failed step=<step>` means `failed` with that step, otherwise `failed` with `exit_1`. `changes` lists the observed marked Acceptance section or child/fix issue numbers from the new receipt, not process output. Refresh issue detail on completion.

### Stop answers

`issues.answer({deploymentId, issue, questionId, action, value?, reason?})` answers the latest unanswered `orbi:question:v1` from `issues.get`. Confirm once in issue detail. For `accept`, send the exact option label, free text (up to 2,000 characters), or `true` for Yes. No and Decline require `decline` plus a nonblank `reason`, copied to both `value` and `reason`. Only a blocked issue permits `cancel` (`value: true`). This does not answer draft questions or change labels.

The daemon resolves the repository and GitHub login, re-reads the issue and comments, then runs `gh api --method POST repos/R/issues/N/comments -f body=…` without a shell. The first line is JSON with `>` escaped as `\u003e`, followed by a blank line and the visible answer:

```text
<!-- orbi:answer:v1 {"q":"q1","action":"accept","value":"Use REST","by":"octo"} -->

Answered from Paseo: Use REST
```

The daemon account must be a repository writer or the runner. `logged_out` means sign in on the host; `stale` means refresh before answering a changed or already answered stop. For `failed`, check the issue before retrying. On `{ok:true}` the screen refreshes the invalidated issue. `canCancel` reflects the blocked label. `answerPending` tracks the matching answer while the pre-answer stage label remains (in memory on this daemon). Orbi checks within about five minutes; there is no public receipt marker.

### Suggest issues

**Issues → Suggest → Get suggestions** confirms model spend. `issues.suggest({deploymentId, count})` accepts an integer from 1 to 3 and returns `{jobId}` or `{refused}` (`busy`, `deployment_unavailable`, `disposed`). Follow `action: 'suggest'` in `jobs.list`. The same deployment and host concurrency limits apply, with a 20-minute timeout. This job does not use the Kit helper. In the discovered deployment home it runs:

```text
<deploy_home>/.orbi/bin/orbi suggest --config <config> --repo <R> --json --count <count>
```

Only Suggest and Notify may read the fixed `<deploy_home>/.orbi/env` as a systemd EnvironmentFile. Both add those assignments to PATH and HOME and pin ORBI_CONFIG to the selected config. No shell expansion, environment values, stderr or session directory are exposed. Success requires exit zero and one Suggestions v1 object for the selected repository. Other versions fail with `unsupported_version`; invalid output and nonzero exits fail with `suggest_failed`. Check the deployment’s provider configuration before retrying.

`issues.suggestions({deploymentId})` returns `null` or the last successful `{observedAt, items:[{kind, issue, title, why, code, body}]}` in memory for 24 hours. A failed attempt does not replace it. **Create issue** opens a draft with **Start with Orbi** on; only **Create** submits it. Existing issues open by number. **Queue for Orbi** requires `queue` in `issues.get` actions and uses the same checked label operation as issue detail.

### Deployment jobs

`deployments.list` includes configured `capacity` and `helperInstalled` for Service Details. `deployments.act({deploymentId, action})` accepts `start`, `stop`, `remove`, `update`, `health`, `notify`, or `slots` (only this last action requires `slots: 1..5`, integer). It returns `{jobId}` or `{refused}` (`busy`, `deployment_unavailable`, `helper_missing`, `disposed`). One job per deployment and two per host can run concurrently.

The daemon resolves the ID through discovery and reads `plugins["kit@kit"][0].installPath` from `~/.claude/plugins/installed_plugins.json` before each Kit job. It launches `python3 -B <installPath>/skills/orbi/scripts/orbi_control.py` without a shell in `repo_dir`, followed by exactly one of:

- `start|stop|update|health --repo-dir <repo_dir> --config <config> --json`
- `set <config> slots <N> --json`

**Remove deployment** (`remove`, 40 minutes) excludes all jobs for that deployment, including ticket jobs. Before stopping, the job fails with `checkout_inside_deploy_home`, `cross_device` or `insights_running` if the checkout is in the deploy home, the state filesystem differs or an insights service is active. It records enabled timers and requires a successful Kit `stop` receipt (`status: stopped`). It then disables active scheduling for enabled insights timers with `systemctl --user disable --now`, archives the family units, drop-ins, wants links and deploy home by rename under `~/.local/state/orbi-removed-<UTC YYYYMMDD-HHMMSS>-<id>/`, runs `systemctl --user daemon-reload` and `systemctl --user reset-failed '<prefix>@*' '<prefix>-insights@*'`, and rediscovers services. No checkout or GitHub changes.

To restore, move the archive’s `.config/systemd/user/*` (merge `.wants/` contents) and `.local/share/<deploy home>` back to their corresponding paths under HOME without overwriting existing entries. Run `systemctl --user daemon-reload`, then `systemctl --user enable --now <timer>` for each line in `enabled-timers.txt`. [Operator steps](docs/operator-guide.md#remove-and-restore-a-deployment).

**Check health** (3 minutes) is read-only. `jobs.list` reports `health: {state, doctor: {state, failed?, unknown?}, prerequisites: {failed?}, version?, host_load: {state, load_1m?, cpus?}}`. Only known check names cross RPC, not reasons, paths or raw diagnostics.

**Send test message** (1 minute) uses the deployment CLI, not Kit: `<deploy_home>/.orbi/bin/orbi notify test --config <config>`. It uses the guarded EnvironmentFile described above, ignores output and reports success on exit 0 or `exit_<code>` on failure.

**Services → Clean up** is host-wide. `deployments.act({action: 'prune'})` previews with `prune --json` (15 minutes, `deploymentId: null`). Both modes fetch the base and exclude all other jobs (`busy`). Neither accepts deployment selectors. `jobs.list({})` reports `candidates`: unit templates named by prefix with `config_missing` or `repo_missing`, and worktrees named `OWNER/REPO#issue`. No paths are returned.

Only **Remove N items** on the same screen submits `deployments.act({action: 'prune', previewId: jobId})` for the latest successful nonempty preview. This runs `prune --apply --json` (15 minutes). The helper rechecks candidates; `removed: {units, worktrees}` counts actual unit files and worktrees, not preview entries. If cleanup stops after deleting unit files, the failure includes their count. After `prune_target_changed`, preview again.

`deployments.candidates({})` returns `{repositories: [{nameWithOwner, pushedAt, deployed}], models: [{key, provider, model, count}]}`. The daemon reads `gh api 'user/repos?affiliation=owner,organization_member&sort=pushed&per_page=100'` and keeps only pushable repositories. Models come from existing deployments’ `orbi.toml`, most used first. The key is the first 16 hex characters of SHA-256 over `provider/model/absolutePath`, resolving `pi_providers` relative to its TOML. The file and its location stay on the host.

Service Details reads the current `pi_provider`/`pi_model` and `active_milestone` (null means **None**) from `deployments.config` and re-reads it after a job finishes.

- `deployments.candidates({modelsOnly: true})` returns the same model keys without listing GitHub repositories. `deployments.act({action: 'model', deploymentId, modelKey, allowMetered?: boolean})` runs Kit `set <config> model <provider>/<model> [<thinking>] [--allow-metered] --json` (35 minutes). Only the source deployment supplies `pi_thinking`. Paid models require explicit permission. A missing choice is refused as `model_unavailable`; the target catalog can still reject a choice with `provider_unavailable`.
- `deployments.milestones({deploymentId})` returns titles from `gh api 'repos/OWNER/REPO/milestones?state=open&per_page=100'`. `deployments.act({action: 'milestone', deploymentId, title})` runs `<deploy_home>/.orbi/bin/orbi milestone set --config <config> <title>` without Kit (2 minutes). Exit 0 succeeds, otherwise the reason is `exit_<code>`. Clearing is not supported.
- Services → **Update all** confirms `deployments.act({action: 'update_all'})`. This exclusive host job (`deploymentId: null`) refuses `busy` if another job is running and blocks other jobs until it finishes. Kit runs `update all --wait-minutes 50 --json` (60 minutes). Exit 0 with `complete` succeeds; exit 1 with `incomplete` retains that reason and all rows. `jobs.list({})` includes `deployments: [{deploymentId, repo, status, oldVersion, newVersion, error, mutated}]`. `error` is a code or null. The server matches config paths to IDs (null if unmatched) and discards paths and helper prose.

`deployments.act({action: 'create', repo, modelKey, slots, allowMetered?: boolean})` also accepts typed `OWNER/REPO`. It checks `gh api repos/OWNER/REPO` for push access. Additional refusals: `already_deployed`, `push_required`, `model_unavailable`, `checkout_conflict`. The daemon selects the most common checkout parent (otherwise `$HOME/git`) and checks the repository folder’s GitHub origin. A create job has `deploymentId: null`; follow its job ID in `jobs.list({})`. Its `phase` identifies the current or final step:

- `clone` (only if absent, 10 minutes): `gh repo clone OWNER/REPO <dir>`.
- `start` (20 minutes): the same Kit helper with `start --repo-dir <dir> --pi-providers <path> --pi-provider <provider> --pi-model <model> [--allow-metered] --json`.
- `slots` (only for 2–5, 35 minutes): `set <config> slots <N> --json`, using `preparation.target` or a freshly discovered repository match. Failure here leaves the successful start visible as a partial result.

`jobs.list({deploymentId?})` returns newest first: `{id, deploymentId, action, phase?, model?, title?, deployments?, health?, candidates?, removed?, state, status, reason, mutated, startedAt, endedAt}`. Times are ISO UTC; `endedAt` is null while `running`. For start, stop, update, slots and model, only exit 0 and matching JSON action/status yield `succeeded`: `started`/`already-running`, `stopped`, `updated`/`up_to_date`/`unchanged`, or `applied` for `set`. Otherwise `failed` carries a bounded error code and mutation flag from exit 1/2, `unknown_status`, `exit_<code>` or `timeout`. No helper text or paths cross RPC. Completion invalidates discovery and inventory. History is in memory only (50 jobs, 24 hours); see [operating limits](docs/operator-guide.md#deployment-jobs).

---

## 1. Services (systemd user units)

| Unit | Role |
|---|---|
| `orbi@.service` (template) | One Runner tick. `Type=simple`, `ExecStart=%h/.local/bin/orbi` (the bare CLI *is* one tick). Two `ExecStartPre` steps under `flock .orbi/base-sync.lock`: (1) CLI probe and, on failure, `uv tool install --force --reinstall --editable` self-heal; (2) `orbi sync-engine-source` (applies `engine_source_track`). `WorkingDirectory` / `ORBI_CONFIG` are rendered from the `{{ORBI_REPO_DIR}}` placeholder at install time. |
| `orbi@.timer` (template) | `OnCalendar=*-*-* *:00/5`, `AccuracySec=30s`, `RandomizedDelaySec=240`, `FixedRandomDelay=true`, `Unit=orbi@%i.service`, `WantedBy=timers.target`. |
| `<prefix>@.service` / `<prefix>@.timer` | Per-deployment names from `scheduler_units.unit_names()`: prefix `orbi` (default) or `orbi-<unit_name>`, instances `1..max_concurrency` (hard cap `MAX_RUNNER_INSTANCES = 5`, generated names only). |
| `orbi-exporter.service` | Prometheus exporter. **Not** installed or managed by `orbi install-units`; `Restart=always`, `RestartSec=5`, and its paths are hardcoded (see section 5). |
| `launchd/org.orbi.runner.plist` | macOS equivalent, one agent per instance. Contract: `launchctl enable gui/<uid>/<label>` **then** `bootstrap gui/<uid> <plist>` (enable first — a stale record in the disabled DB makes bootstrap fail); `bootout` to unload (it kills a running instance); `launchctl print gui/<uid>/<label>` for state. |

Install semantics (`orbi install-units` / `orbi setup`): copy templates,
`daemon-reload`, enable `1..max_concurrency` timer instances and disable the
surplus up to 5. It **never** starts, stops or restarts the service, and never
touches a hand-written non-templated unit.

---

## 2. Commands to list services on the host

```bash
# installed templates and instances
systemctl --user list-unit-files 'orbi*'

# loaded units with ACTIVE/SUB state
systemctl --user list-units 'orbi*' --all

# next/last trigger per timer instance
systemctl --user list-timers 'orbi*' --all --no-pager

# single instance facts
systemctl --user show orbi@1.service -p ActiveState  --value
systemctl --user show orbi@1.service -p LoadState    --value
systemctl --user show orbi@1.service -p FragmentPath --value
systemctl --user is-enabled orbi@1.timer     # non-zero exit + state word is normal

# the journal the exporter reads
journalctl --user -u 'orbi@*' -o json --no-pager
journalctl --user -u orbi@1.service -n 200 --no-pager -q

# unit file sanity
systemd-analyze --user verify orbi@1.service
```

For plugin inspection use only the three documents in section 0. Host diagnostics and follow modes are outside the allowlist.

Key journal fields to grep when a unit looks dead: `run_start`, `activity`,
`heartbeat` (≤ every 30s, line prefixed `[run_id]`), `model_wait`,
`model_wait_dead`, `pi_idle{,_term,_kill}`, `run_failed`, `run_end`,
`progress_publish_failed`, `unit_drift result=auto_synced`, `runner_source_stale`,
`transport_check_failed`.

---

## 3. HTTP API — Prometheus exporter

`3rd/monitoring/prometheus/orbi-exporter.py` — stdlib only, no third-party
runtime dependency, separate process from the Runner.

| Endpoint | Behavior |
|---|---|
| `GET /metrics` | Prometheus text exposition (`text/plain; version=0.0.4`). A `journalctl` failure returns **500** with `# exporter error (fail fast, no fallback)` + `exporter_error <repr>`; no fallback, no swallowed error. |
| `GET /health` | `200 ok`. |
| anything else | `404`. |

| Flag | Default |
|---|---|
| `--bind` | `127.0.0.1` |
| `--port` | `9106` |
| `--units` | `orbi@*` |
| `--instances` | `1,2` |
| `--cache-ttl` | `5.0` s |

Source chain: user systemd journal of `orbi@*` → exporter → Prometheus → Grafana.
It also probes `systemctl --user is-active` per instance.

Metrics emitted:

- Gauges: `orbi_service_active`, `orbi_run_active`, `orbi_run_idle_seconds`,
  `orbi_run_seconds`
- Counters: `orbi_run_start_total`, `orbi_run_end_total`,
  `orbi_run_failed_total`, `orbi_progress_publish_failed_total`,
  `orbi_model_wait_total`, `orbi_pi_idle_total`, `orbi_pi_idle_term_total`,
  `orbi_pi_idle_kill_total`

Label contract (low cardinality, anything wider is a bug): only `slot`, `repo`,
`issue`, `role`, `phase`, `state`, `reason`, `result`. Never `run_id`, branch,
worktree, command or prompt text. The per-Runner dimension is **`slot`**, not
`instance` — a scraped `instance` label is renamed `exported_instance`, otherwise
`sum by (instance)` would group by the scrape target instead of the slot.

Independence is a design rule: a failure of the exporter, Prometheus or Grafana
can never affect Issue claiming, Pi execution, review, merge or fail-fast.

---

## 4. CLI command surface (operator reference only)

```
orbi                                              # NO subcommand = one Runner tick
                                                  # (what the service ExecStart runs)

add <title> [--body] [--repo]                     # create Issue + ai-ready
suggest [--json] [--count {1,2,3}]                 # propose issues; JSON mode writes no issues
draft [--session-dir] [--create]                  # one request -> deliverable Issues
status [--repo] [--issue] [--follow] [--json]     # --follow and --json are mutually exclusive
explain <issue> --json
config --json
session [--follow] [--pretty]
install-units [--installed-dir]                   # idempotent, never restarts a Runner
sync-engine-source                                # apply engine_source_track (ExecStartPre)
doctor [--installed-dir]
check
setup [--repo] [--installed-dir] [--json]
milestone set <title>                             # manual active_milestone advance
notify <subcommand>                               # send / check notification setup
fix-base --config <path> --repo <R> --issue <N>   # ticket command, same receipt as the comment
amend --config <path> --repo <R> --issue <N>
split --config <path> --repo <R> --issue <N>
```

Global flags: `-h/--help`, `--version`, `--config <path>` (default from
`ORBI_CONFIG`, else `./orbi.toml`). The help text is pinned by a golden test;
`orbi.py` must never exist at the checkout root (it would shadow the package).

Ticket commands are driven by `ticket_command_registry.TICKET_COMMANDS`
(`fix-base`, `amend`, `split`, `milestone set`, `answer`): the registry is the
source, so a registered command gets its terminal spelling without edit.

---

## 5. Observed host state (anonymized)

8 deployments installed → 16 unit files (8 templates × service+timer), 21 loaded
units, 10 timer instances:

```
orbi-project-01@1  dead      orbi-project-01@3  failed
orbi-project-02@1  running   (timer running)
orbi-project-03@1  dead
orbi-project-04@1  running   (timer running)
orbi-project-05@1  dead, timer inactive dead (~17h since last trigger)
orbi-project-06@1  dead
orbi-project-07@1  dead      @2 dead      @3 dead
orbi-project-08@1  dead
```

Reading this state: `inactive dead` with `ExecMainStatus=0` is a oneshot tick
that finished — the timer starts the next one. That is the design working, not
breakage. A `failed` instance and an `inactive dead` timer are the two states
worth investigating.

Exporter: **not deployed** on this host —
`systemctl --user list-unit-files '*exporter*'` returns 0 units and nothing
listens on `127.0.0.1:9106`.

Recommended deploy (template is self-contained, stdlib only):

```bash
mkdir -p ~/.config/systemd/user
cp 3rd/monitoring/prometheus/orbi-exporter.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now orbi-exporter.service
curl -s http://127.0.0.1:9106/health && curl -s http://127.0.0.1:9106/metrics | head
```

---

## 6. Known inconsistency in the shipped exporter unit

`systemd/orbi@.service` became path-independent (`{{ORBI_REPO_DIR}}` placeholder
substituted by `orbi install-units`), but `systemd/orbi-exporter.service` still
hardcodes:

```
WorkingDirectory=%h/Documents/orbi/orbi
ExecStart=/usr/bin/python3 %h/Documents/orbi/orbi/3rd/monitoring/prometheus/orbi-exporter.py
```

Consequences: the exporter only runs from that one directory layout, it points at
the system `python3` rather than the deployment's interpreter, it is not part of
`orbi install-units`, and it is not covered by `orbi doctor`'s `unit_drift`
comparison. Either the template should take the same placeholder treatment and
join `install-units`/`unit_drift`, or the asymmetry should be stated in the docs —
it is currently neither, which is what makes a manual copy the de-facto install
step.

Note also: the unit ships as `orbi-exporter.service` without `[Unit]`
`WantedBy=`-time enablement by Orbi, and its description does not include the
`Orbi — ` prefix the Runner units use.
