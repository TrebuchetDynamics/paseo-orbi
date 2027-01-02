# Orbi — host services and API surface

Reference for listing and inspecting every Orbi service on a host, plus the
commands and the one HTTP API Orbi actually exposes. Project/repo names in the
examples are anonymized as `orbi-project-01` … `orbi-project-08`.

---

## 0. Control reference

Choose the Paseo host first. The daemon acts as its own user, including for GitHub writes. Anyone with access to the RPCs can act on the host's validated deployments. Refresh reads state; it never confirms an action. Issue writes recheck the issue and relevant policy, labels and reports. On `stale`, refresh before deciding again.

Commands below use `R` for the discovered `OWNER/REPO`, `N` for an issue number, `C` for its deployment config and `D` for the checkout. `Kit` means `python3 -B <installPath>/skills/orbi/scripts/orbi_control.py` from the daemon user's installed `kit@kit` manifest. `orbi` means the deployment's `.orbi/bin/orbi`. For GitHub writes, `POST`, `DELETE` and `PATCH` mean `gh api --method METHOD` under `repos/R/issues/N`; label names are resolved from the workflow, not supplied by the client. `dispatch` is the effective `dispatch_label` or the queue role when unset.

| Control (RPC and action) | Screen | Command or data source | When offered |
|---|---|---|---|
| `deployments.list` Discover | All tabs | `systemctl --user show` → TOML, labels and `orbi --version` (up to four homes at once) | Startup, refresh or discovery due. Separate four-slot pools for `systemctl`, `journalctl`, `gh`, `git` and Orbi. Reuse successful display versions per `deploy_home` for 10 minutes even on Refresh; keep the last success on failure and clear on update. Only valid single-repo entries authorize actions |
| `home.overview` Overview | Home | GitHub issue search, service inventory and `orbi status --json` | Host overview, across discovered repositories |
| `attention.list` Needs attention | RPC only | GitHub open issues and reports | Selected deployment |
| `github.account` Account and budgets | Services | `gh api user` and `gh api rate_limit` | Even without deployments; refresh after signing in |
| `services.board` Service board | Services | Host inventory and cached deployment discovery | State, setup and Pi selection for every runner family; expired discovery refreshes in the background unless manually refreshed |
| `services.work` Current work | Services | Host inventory and concurrent `orbi status --json` reads | One row per working slot: issue, latest activity and `read` (`done`, `reading` or `failed`). Answers within 20 s including discovery; `observedAt` is answer time. Missing inventory at the deadline returns `unavailable` with `config/deadline`. Pending reads (including `process_limit`) and failures reuse successes up to 2 minutes old as `done`. Failures still make the result `partial`; late reads populate the cache |
| `services.inventory` Refresh services | Services | `systemctl --user list-units` and `list-unit-files` | Host inventory, including unlinked units |
| `fleet.read` Worker status | Service Details | `systemctl --user show` and `orbi status --json` | Linked deployment |
| `deployments.config` Effective settings | Service Details | `orbi config --json` (read-only, v1) | Linked deployment; also checked before workflow writes |
| `workspace.shortcut` Shortcut status | RPC only | Presence and type metadata, never target contents | Selected deployment; discovery returns not configured |
| `deployments.candidates` Repositories and models | New deployment, Model | `gh api user/repos` and discovered Pi settings | Pushable repositories; model-only requests skip GitHub |
| `deployments.act` `create` New deployment | Services | Check `gh api repos/R`; `gh repo clone R D` if absent; `git -C D remote get-url origin`; Kit `start --repo-dir D --pi-providers P --pi-provider PROVIDER --pi-model MODEL [--allow-metered] --json`, then Slots if >1 | Undeployed repository, push access, matching or absent checkout, existing model and Kit |
| `deployments.act` `start` Start | Service Details | Kit `start --repo-dir D --config C --json` | No active timer or worker; immediate |
| `deployments.act` `stop` Stop scheduling | Service Details | Kit `stop --repo-dir D --config C --json` | Active timer or worker; confirm |
| `deployments.act` `update` Update | Service Details → More | Kit `update --repo-dir D --config C --json` | Confirm worker interruption and restart |
| `deployments.act` `update_all` Update all | Services | Kit `update all --wait-minutes 50 --json` | Confirm with no other job running; inspect each deployment result |
| `deployments.act` `slots` Resize | Service Details → More | Kit `set C slots COUNT --json` | Apply 1–5 slots; workers may need to drain |
| `deployments.act` `model` Change model | Service Details | Kit `set C model PROVIDER/MODEL [THINKING] [--allow-metered] --json` | Choose an available model; paid use requires explicit permission |
| `deployments.milestones` List milestones | Service Details | `gh api repos/R/milestones?state=open&per_page=100` | Opening the milestone picker |
| `deployments.act` `milestone` Set milestone | Service Details | `orbi milestone set --config C TITLE` | Select an open title; no clear operation |
| `deployments.act` `health` Check health | Service Details | Kit `health --repo-dir D --config C --json` | Inspect doctor, prerequisites and host load |
| `deployments.act` `notify` Send test message | Service Details | `orbi notify test --config C` | Test the deployment's notification setup |
| `deployments.act` `prune` Preview | Services → Clean up | Kit `prune --json` | Host-wide, no other jobs; fetches the base |
| `deployments.act` `prune` Remove items | Services → Clean up | Kit `prune --apply --json` | Confirm latest nonempty preview by ID; preview again on `prune_target_changed` |
| `deployments.act` `remove` Remove deployment | Service Details | Check insights and enabled timers; Kit `stop`; disable insights timers, archive units and deploy home, `systemctl --user daemon-reload` and `reset-failed` | Type repository name; no active insights or conflicting jobs. [Restore from archive](docs/operator-guide.md#remove-and-restore-a-deployment); checkout and GitHub stay intact |
| `jobs.list` Progress and results | Services, Service Details, Issues | Daemon memory, newest first | Follow `jobId` until terminal state; filters by deployment are optional |
| `issues.list` Browse | Issues | `gh api repos/R/issues` | Page by state and optional exact label |
| `issues.search` Search | Issues | `gh api search/issues` | Search titles in the selected repository |
| `issues.get` Open issue | Home, Issues → Issue detail | GitHub issue, comments and dependencies, config and explanation | Select an issue or open by number; returned actions determine available buttons |
| `issues.explain` Explain | Issue detail | `orbi explain N --json` (read-only, v3) | Selection, refresh and checks for stop, drop, approve and close |
| `issues.create` Create | Issues → New issue or suggestion | `gh api --method POST repos/R/issues -f title=TITLE -f body=BODY` | Nonblank title; Start with Orbi defaults on and adds `-f labels[]=dispatch` |
| `issues.relabel` `queue` Queue for Orbi | Issue detail, suggestions | `POST /labels` add dispatch | Open and unqueued; excludes work in progress, merge stages, merged, blocked, needs detail, human review and epics |
| `issues.relabel` `unqueue` Take out of queue | Issue detail | `DELETE /labels/dispatch` | Dispatch present |
| `issues.relabel` `retry` Retry | Issue detail | Look up open Orbi PR; delete blocked, then add fix_needed for a PR or dispatch otherwise | Blocked outside merge stage, complete reports and no unanswered question |
| `issues.relabel` `stop` Stop delivery | Issue detail | `PATCH state=closed state_reason=not_planned` | In progress and held by live runner; confirm |
| `issues.relabel` `drop` Don't resume | Issue detail | Delete in_progress, then dispatch if present | In progress with explanation showing neither live runner nor other live executor |
| `issues.relabel` `hold` Hold merge | Issue detail | `POST /labels` add blocked | PR opened, fix needed or awaiting merge, not already blocked |
| `issues.relabel` `release` Release hold | Issue detail | `DELETE /labels/blocked` | Blocked at a merge stage |
| `issues.relabel` `approve` Approve checklist | Issue detail | `POST /labels` add human_review | `scene_human_review_wait` without approval |
| `issues.relabel` `unapprove` Remove approval | Issue detail | `DELETE /labels/human_review` | Already approved |
| `issues.relabel` `priority` Mark high priority | Issue detail | `POST /labels` add priority | Non-epic without priority |
| `issues.relabel` `unpriority` Remove high priority | Issue detail | `DELETE /labels/priority` | Non-epic with priority |
| `issues.relabel` `close` Close | Issue detail | `PATCH state=closed state_reason=completed` | Confirm when explanation shows no live runner holding the issue |
| `issues.relabel` `reopen` Reopen | Issue detail | `PATCH state=open` | Only relabel action on a closed issue |
| `issues.answer` `accept` Answer | Issue detail | `POST /comments` with `orbi:answer:v1` and visible answer | Confirm an option, text or Yes on the latest unanswered stop |
| `issues.answer` `decline` Decline | Issue detail | `POST /comments` with decline and reason | No or Decline requires a nonblank reason |
| `issues.answer` `cancel` Cancel delivery | Issue detail | `POST /comments` with cancel and `value: true` | Unanswered stop on a blocked issue |
| `issues.command` `amend` Amend | Issue detail | `orbi amend --config C --repo R --issue N` | Needs detail, latest trusted criteria proposal, no marked Acceptance yet |
| `issues.command` `split` Split | Issue detail | `orbi split --config C --repo R --issue N` | Needs detail and latest trusted split proposal |
| `issues.command` `fix_base` Fix base | Issue detail | `orbi fix-base --config C --repo R --issue N` | Blocked with trusted `base_ci_red` failure and waiting base checks |
| `issues.suggest` Get suggestions | Issues → Suggest | `orbi suggest --config C --repo R --json --count COUNT` | Confirm model spend for 1–3 suggestions; does not create issues |
| `issues.suggestions` View suggestions | Issues → Suggest | Last successful cards in memory | Up to 24 hours; open an existing issue or draft a new one |
| `sessions.list` Paseo sessions | RPC only | Paseo `agents.list`, filtered on the server by checkout or `orbi.deployment` label | Selected deployment; returns no paths. Also lists the models a new session can use |
| `sessions.start` Start a session | RPC only | Paseo `workspaces.open(D)`, then create an agent labelled with the deployment and issue | Purpose is `unblock` (needs an issue), `plan` or `open`; the model must be in the current list. Can use the operator's model account |
| `runs.list` Attempts | RPC only | `orbi status --json`, local records and GitHub evidence | Selected deployment, optionally filtered by issue |
| `runs.read` Show Run activity | Issue detail | Run and session records, bounded `journalctl --user -u` | Selected attempt; no raw logs or prompts |
| `blockers.list` Blocked issues | RPC only | GitHub open issues and reports | Page within a deployment |
| `blockers.read` Blocker evidence | RPC only | Issue reports, dependencies and artifact metadata | Selected blocker |

Issue actions require an open issue except Reopen. Kit actions need the installed helper. A job ID means accepted, not succeeded. Wait on `busy`; host-wide cleanup and Update all are exclusive. Job history lasts at most 24 hours or 50 jobs and is lost on restart. Check state before retrying a failed write. If Retry only removed blocked, queue the issue; if Drop only removed in_progress, take it out of the queue. See [deployment jobs](docs/operator-guide.md#deployment-jobs) and [host inventory](docs/operator-guide.md#host-service-inventory).

The daemon checks [public document versions](https://github.com/orbi-build/orbi/blob/69e9cfe84fe52429e25ea5ddb1d02b4646dc4a09/docs/public-contracts.mdx#machine-readable-output), not engine releases. Status v1 also supports `--issue N`. Only projected fields cross RPC, not private paths, PIDs, credentials or stderr. The host commands below are operator examples, not additional plugin permissions.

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

For plugin operations see the control reference in section 0. Host diagnostics and follow modes are outside the allowlist.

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
