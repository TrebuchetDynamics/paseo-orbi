# paseo-orbi operator guide

Operational detail for [paseo-orbi](../README.md): authorization, data flow and permissions, repair codes, observation limits and installation preparation. Read the [README](../README.md) first for what the plugin is and how to start. Paseo plugin contracts live in [the development reference](paseo-plugins.md); the installed qualification harness lives in [testing/qualification.md](testing/qualification.md).

## Status

Open **Orbi** on the intended Paseo host. The tabs are **Services**, **Needs you** and **Issues**. Select an issue under **Needs you** or in **Issues** to open its **Issue #N** detail.

The plugin observes; it does not plan or execute work:

- **Kit** plans work and creates GitHub Issues.
- **Orbi** owns execution, recovery, code review, and PR delivery.
- **Paseo** observes that work. This plugin is not another scheduler or orchestrator. Reported recovery actions and retry safety never grant permission; recovery stays Orbi/operator-owned.

Monitoring stays read-only: no merging, unapproved Orbi commands, Git commands, arbitrary shell/path RPCs, or timer/unit mutation invented by this plugin. Only [explicit deployment actions](#deployment-jobs) run the Kit helper. No raw logs, prompts, reasoning, or interactive Pi attachment. External Pi sessions are not Paseo-managed sessions. Reading their projected activity does not establish interactive attachment, live steering, token streaming, or that a process is still alive. Future feature work may share entry files and must reconcile edits there.

## Setup

Open **Orbi** on the intended host. There is no separate plugin configuration. The daemon must be able to read the same systemd user manager, files and local Orbi installation as the deployment owner. Protect the user units, configuration and executable: discovery runs the local CLI and exposes validated repository observations to connected clients.

1. Discovery groups `orbi` and `orbi-<name>` families from [user units](#host-service-inventory). Weekly `-insights` units are auxiliary, not deployments.
2. The daemon checks the lowest loaded service instance (`@1` for a template) using `systemctl --user show <unit> -p WorkingDirectory -p Environment`. Check these properties locally; do not share the environment. Absolute `ORBI_CONFIG` selects the TOML, otherwise the daemon looks for `orbi.toml` in the working directory.
3. Check `repo_dir` and `deploy_home` (relative paths resolve from the TOML directory), one `source_repos` value such as `["Example/project"]`, a matching `unit_name` if set, and `max_concurrency` from 1 to 5. The public `src/orbi/labels.toml` must be readable beside the configuration. Retention defaults to 72 hours and `keep_failed_worktrees = true`. The host's signed-in `gh` user is the only trusted publisher; without a login no publisher is trusted.
4. Select the repository in Issues, or tap a service in Services. Discovery runs at startup, on manual Services refresh, and on reads at most once per minute otherwise. Adding or removing a deployment needs no plugin reload.

Discovery checks `orbi --version` for up to four deployment homes at a time. It reuses each successful display label for 10 minutes, even on manual **Refresh**. If a later check fails, the last known label stays visible and discovery retries next time. An update clears saved versions, including results still in flight.

### Failure and repair

- **No Orbi deployments found on &lt;host&gt;.** Check that the intended user has Orbi units. A checkout alone is not discovered.
- **Not set up: no Orbi config found**: restore readable TOML or correct the unit properties, then **Refresh**. These groups and groups with only masked or missing units do not count as needing attention.
- `multiple_repositories`: use one source per deployment. `config_mismatch`: check family name, fields and labels. `duplicate_deployment`: give each family a distinct deployment ID and repository. Rejected entries are not selectable. The catalog limit is 32.
- `adapter_unknown`: check the local executable and `--version` output. Other reads remain available.
- `systemd: process_limit` ("The host is busy. Retrying shortly."): wait for host reads to finish, then **Refresh**.

### Read-only Orbi commands

Besides discovery’s `--version`, the monitoring runner accepts only `orbi status --json [--issue N]`, `orbi explain N --json` and `orbi config --json`. The board reads status and reuses deployment settings for five minutes. Settings are informational and never grant permissions. Issue detail requests `explain` v3 on selection or Refresh, never on a timer. If `unsupported_version` appears, use a deployment binary that emits v3 and Refresh. The [document rules](../ORBI-API.md) specify versions and refresh budgets. A bare tick, `doctor`, `suggest` and all other forms are forbidden.

Trust and protect the deployment executable and its parent directories. Use `<deploy_home>/.orbi/bin/orbi` with a target inside the deployment home. The child runs in `deployHome` without a shell, with only inherited `PATH` and `HOME` plus `ORBI_CONFIG` set to the authorized `configPath`. Monitoring allows one request in flight per deployment and exact command, with a 20-second timeout and a 1 MiB combined output cap.

`systemctl`, `journalctl`, `gh`, `git` and Orbi each have four child slots. All deployment binaries share the Orbi slots, so slow status reads cannot occupy `systemctl` slots. Each queue serves manual reads first, then background reads, in arrival order within each group. A read can wait up to 15 seconds or its shorter timeout. Queue time counts against inventory and GitHub request deadlines.

For `process_failed`, check the executable, permissions and configuration. For `process_timeout` or `read_limit`, check command duration or output size. For `invalid_response` or `unsupported_version`, check the document format and reader support. For `rate_limited`, wait 60 seconds or use manual Refresh to clear that deployment's pause. Only the affected feature loses current data; readers retain timestamped stale evidence. Host systemd inventory remains independent. Only documented projections may reach clients, never raw documents, stderr, paths or PIDs. Path-valued settings show set/unset.

## Data flow and permissions

Discovery validates local deployment data; it is **not an OS sandbox**. Server and preparation code run with the daemon user's filesystem/process/network access, and client code runs in connected Paseo apps. Trust the code, dependency and future updates before consenting to installation.

Local TOML/labels, Orbi status, session records, fixed systemd properties and bounded journal data are projected on the daemon. Only validated fields travel over Paseo RPC to the selected host's clients; observations/cursors are memory-only. Monitoring sends fixed read-only API requests to GitHub.com via the daemon user's existing `gh` authentication. That identity needs repository metadata, issues/comments/dependencies, PR and checks read access for the selected repositories; no new token or write permission is requested. Confirming a retry writes GitHub issue labels and requires existing permission to change them. Private-repository access must already be authorized. Authentication repair is external, not a plugin action.

Preparation downloads only the locked runtime TOML parser (`smol-toml` 1.9.1) from npm, with project/dependency lifecycle scripts disabled. Runtime observation downloads/installs no software and sends no prompts or tool results to agent providers. Starting a Paseo session is different: it opens the deployment's checkout and can use the operator's model account. A session to unblock an issue gets a fixed prompt that names the repository and issue number, a session to plan issues gets one that names only the repository, and a plain session gets none. A prompt never contains issue titles or comments. Paseo keeps the session; the plugin stores nothing. There is no plugin-owned persistent cache, telemetry service or raw-log transport. Read-only means no runtime/config/GitHub mutation by monitoring, not a promise that trusted plugin code lacks the user's underlying privileges.

## Navigation and shared setup

The sidebar opens the [Services board](#services) for the selected host. Switching hosts never falls back to a different host, even if their labels match. To switch repositories, open **Issues** and tap the repository name. Rejected entries cannot be selected.

- **Needs you** lists open issues marked `ai-blocked`, `ai-needs-detail` or `ai-awaiting-merge`. Open it directly with **Open Orbi Needs you** in Command Center. Unanswered questions appear first. Confirm a short choice here, or open the issue for more context. Other issues are grouped by deployment and cause. Choose **Show issues** for groups larger than three. Issues already resuming appear last under **Recovering on their own**.
- **Retry N** includes only retryable issues. Check the repository and numbers before choosing **Confirm retry**. Orbi retries one at a time, skips issues that changed, stops on the first error and refreshes the list. **Not tried** counts the remaining issues. If an issue was unblocked but not queued, choose **Open #N** and then **Queue for Orbi**. If the outcome is uncertain, check the issue before retrying. For a stopped deployment, **Open service** to start it yourself; retrying never starts a service.
- Expand **Recently merged** to see the first five closed issues labeled `ai-merged`. **Show more** reveals up to ten.
- **Host** offers **New deployment**, **Update all** and **Clean up**. Confirm an update or review the cleanup preview before removing anything. Check the job result before retrying.

### Paseo sessions

Tap **Session** beside a configured service or on an issue. Older Paseo apps
without agent navigation hide this button. Tap a title to reopen that session
on the selected host. Sessions labelled with the current issue appear first.
Opening a session does not send a message or take control of a running worker.

To start an agent, choose **Unblock #N** from the issue, or choose **Plan new
issues** or **Empty session** from either screen. The first model is selected
by default. If none are listed, start any session in Paseo once and come back.
Check the model and host: only **Start session** creates the agent and can use
your model account. If the start is uncertain, check the refreshed list for
the session before trying again to avoid starting a second agent.

## What the data means

- **Current** describes a successful observation, not a guarantee that the process is still running. Foreground summaries normally refresh every 30 seconds while connected. Issue detail reads on selection or Refresh. A failed refresh or 60 seconds without success can leave **Stale** evidence. **Offline** means the selected host is disconnected. Reconnect and refresh before acting.
- **Partial** means some sources or records could not be read. **Unavailable** or missing evidence does not mean zero issues, idle workers or successful checks. Counts describe the observed scope, not repository totals. The overview reads the reports of every issue it finds that needs you, up to 100 per GitHub search; beyond that the section is **Partial**. A direct issue lookup does not prove membership in a list.
- A held slot is an Orbi status observation. The timer schedules a check and the worker runs it: they are two parts of one slot, not two workers. A waiting timer does not prove an issue is queued. Unit activity does not establish issue delivery. A unit-name match is display-only, not verified origin or authorization.
- Reported stages, labels, receipts and retained history do not verify a merge or prove live execution. Check the associated GitHub PR and its current head. A retained failure may be historical. Automatic review or a maintainer merge wait is not a terminal failure. Missing artifacts do not clear a blocker, and presence does not guarantee retention.
- Guidance and reported retry safety are **not permission to retry**. The plugin cannot requeue, approve or merge an issue. Orbi and the operator own recovery.

## Issues and GitHub authentication

Open **Issues** and check the repository in the heading. The default filter is **Open**. Choose **Closed** or **All**, and optionally one literal label. For another label, select **Other label…**, enter the exact value and choose **Apply**. Filters run on GitHub; changing either returns to page one. Label chips show the names, not actions. Select a row, or enter **Issue number** and choose **Open** to look beyond the current page or filter.

**Issue #N** shows **Status**, an optional **Needs you** section, **Progress**, **Pull request** and **Attempts**. Review any question, recommendation and consequences before answering on GitHub. **Show Run activity** reveals session and event evidence for the selected run. **Show Diagnostics** reveals dependencies, report provenance and merge evidence. Use Refresh in the issue heading to reread detail, or choose **Issues** to browse again.

Use the separate **Open on GitHub** link to deliberately open an issue or an available attributed PR. Links accept only the exact canonical GitHub destination for the currently selected catalog repository and issue/PR number; invalid, foreign or conflicting identity stays noninteractive text. Opening does not inspect an issue, change pages, make an extra RPC or mutate GitHub. Source, reported/verified and stale badges keep their meaning; retained stale evidence is navigable only for its still-selected repository. Paseo's `ExternalLink` uses the system browser on Electron, a new `noopener,noreferrer` tab on web, and the OS URL handler on native. A resolved opener does **not** prove the page opened or loaded, and popup blocking cannot reliably be detected. A rejected opener shows only “Could not open GitHub. Try again using the link.” Retry explicitly after checking the platform's browser/URL handler. Selection changes replace/remove mounted links and clear their error feedback; the SDK cannot revoke a retained old callback or cancel an already-dispatched open. Offline fixtures verify validation and opener invocation, not a real browser/OS launch; actual opening remains unrun pending the #12/#13 browser/native qualification gates.

Authentication belongs to the operator and the daemon user's existing `gh` context, not plugin settings. The plugin does not extract tokens, source `.orbi/env`, authenticate, or change permissions. For repository reads it runs only fixed `gh api --hostname github.com --method GET --include` requests with `Accept: application/vnd.github+json` and API version `2022-11-28`, without CLI caching or verbose output. Endpoints are constructed from authorized repository identities and validated positive issue/PR numbers; supplied URLs are never fetched. These reads cover only repository issues, selected-issue comments/details/dependencies, exact-repo PR metadata, and that PR head's check metadata.

Lifecycle precedence is: verified associated PR merge or `ai-merged`; closed without merge evidence; `ai-blocked`; `ai-needs-detail`; `ai-epic`; reviewing (`ai-awaiting-merge`, `ai-pr-opened`, `ai-fix-needed`, with the specific label badge); `ai-in-progress`; `ai-planning` / `ai-paused`; `ai-ready`; Other. `ai-human-review` alone is not a wait state. Conflicting lifecycle labels remain visible as evidence warnings. A selected issue's newly read facts update its displayed group. Labels and receipts are **reported**, not verified merge evidence: verification requires the authorized PR's `merged_at`. GitHub terminal/manual facts outrank reported progress. Ready candidate never promises pickup; dependencies remain unknown until requested, and unavailable/incomplete dependency reads never mean unblocked. Foreign-repository dependencies are unavailable rather than incorrectly attributed locally.

Browsing uses numbered pages of 100, sorted by updated time descending, excludes PR objects, and explicitly does not establish active membership. Observation and cache identity include the repository, state, exact label and page, so one filter's page can never be served as another's; a page that contains only pull requests still offers **Next page** instead of claiming no issues. The server-only `GitHubReader.listIssueScope` completely paginates **open** issues for the board; consumers must check `complete`. The scope request orders issues by creation time ascending, unlike the browser's updated-descending order, because the label and comment updates Orbi performs constantly would otherwise move an issue between pages of a live page-number scan; a scan that observes the same issue number twice is reported as `incomplete` instead of returning complete membership with a duplicate and a gap. Remaining limit: an issue closed, transferred or deleted during a multi-page scan can still shift a later open issue out of that one scan; the next scan, at most 30 seconds later, corrects it. Collections stop at ten pages or 60 seconds, with child deadlines reduced to the remaining cycle budget. A cap/failure never installs partial active membership or a new current run. Previous complete evidence is retained stale, or an initial incomplete result has no established members/run. Detail reads are on demand, not a sweep of historical issue comments. Identical requests coalesce and use a bounded memory-only, 30-second cache. An incomplete detail refresh can still show a newly confirmed closed/terminal fact while retaining explicitly incomplete report evidence. Report selections carry safe typed problems (including comment authentication failures), which also appear on the detail observation. A failed refresh of the same run's associated PR retains its previously verified merge stale; a different or conflicting identity cannot borrow that verification.

Formal metadata follows the [pinned public contracts](https://github.com/orbi-build/orbi/blob/fbafd09fe49a20299e96565f100633bca61ae2af/docs/public-contracts.mdx). Only the signed-in GitHub login authenticates publication; `authorAssociation` and copied markers grant no trust. A formal run prefix selects the newest updated run (numeric comment-ID tie break), then that run's newest progress. A newer missing/invalid report never borrows an older run. The reader validates the closed progress/failure/base-CI vocabularies and scene schema, strips every activity target, and does not parse arbitrary prose. The pinned base-CI writer's final block is accepted only on its formal validated base-CI failure, excluding quotes/fences. Legacy prose is missing; unknown versions are unsupported. Attribution includes repository, issue, REST comment ID and update time.

A selected run's formal merged comment must carry one unquoted details block with all six unique fixed machine rows. Duplicate/missing/malformed rows, invalid commit/numeric values, mismatched run IDs and foreign PR URLs are invalid. A valid receipt can identify a PR without a scene; conflicting valid scene/receipt identities expose **conflict**, with no selected PR. A malformed present source cannot disappear behind a valid fallback.

### GitHub failure and repair

- `auth_denied`: no empty/ready success. Ask the operator to repair the daemon user's `gh` authentication/repository permissions outside the plugin, then Refresh.
- `rate_limited`: wait for `Retry-After`, rate-limit reset, or the 60-second fallback. All GitHub reads on this plugin installation share the gate; manual Refresh cannot bypass it. A 403 without quota exhaustion is `auth_denied` and also applies backoff.
- `not_found` on dependencies: unknown/unavailable, not an empty blocker set. Check repository access/API availability outside the plugin.
- `network_failed`, bounded process/read failures, `invalid_response`, `deadline`, or `incomplete`: retain previous complete evidence stale and retry after repair/the polling interval. Do not broaden authorization or infer an empty queue.

Offline fixture tests exercise the registered RPC, real reader and React Native screen path, including auth failure/repair, pagination, stale retention and forbidden canaries. A separate Playwright fixture preview exercised the actual screen components with React Native Web, registered RPCs and a bounded fake-gh executable at desktop/tablet/mobile widths (light/dark), including auth failure and repair/Refresh, with no browser errors or horizontal overflow. Neither is live GitHub or installed Paseo qualification; those remain separately authorized live checks, not part of offline qualification. No installation, credential change or GitHub mutation is part of this feature.

## Run activity and log privacy

The reported run ID identifies evidence for this issue. An incomplete report read does not establish the current run. A historical run link can expand that run’s activity without changing which PR checks are shown. Missing session activity is not evidence of an idle agent. Check the session writer externally and refresh the issue.

Discovery is confined to `<repoDir>/.worktrees/orbi-<owner>-<repo>-issue-<N>-<8hex>/`, with exact 42/420 separation. More than 200 matching entries per requested scope or 16 JSONL sessions per run yields `read_limit`, not an arbitrary filename/mtime-selected subset. The plugin does not consult private run state for branch, creation time or commit evidence.

Session reads validate the complete first header within 64 KiB and read at most 256 KiB tail/increment per session, with 64 KiB records. In-memory offsets reset on observed truncation/replacement. Incomplete fragments are dropped; malformed data or missing identity means **unavailable activity, not idle**. From these files only session ID, activity timestamp and `read|edit|command|analysis` kind cross the boundary. No prompt, reasoning, message, tool arguments/targets/output, raw session/journal/test logs or command/path text is exposed. Run activity has no terminal embedding, session creation/attachment, Git read/fetch, process signaling or lock probing.

The fixed journal query is `journalctl --user -u <authorized-service> --no-pager --since '-1 hour' -n 200 -o json`, independently for configured slots. JSONL plus strict Orbi grammar permits only exact scoped `run_start` and `run_end`. Prefix and run/issue fields must agree; duplicate/ambiguous fields and free-text tails are rejected. Only journal `__REALTIME_TIMESTAMP`, event, run ID and issue number are projected, at most 200 events / 64 KiB. Ticket-only `run_end` need not carry PR/commit. Failure details belong to structured reports, never `run_failed`/heartbeat parsing. This bounded window always reports `journal: incomplete`: gaps/rotation are not fabricated into continuous history.

PR identity comes **only** from Issues' trusted `readIssueReports.prIdentity`; missing/invalid/conflicting identity triggers no guessed lookup. PR number/URL/state/`merged_at`/`head.sha` and safe check name/status/conclusion/GitHub URL are evidence, never check output/annotations. Only checks explicitly matching that observed head qualify it; absent, missing, pending, inaccessible or stale-head checks are **not passed**. Reported stage `checks` is not test success.

For `auth_denied`/`rate_limited`, follow [GitHub failure and repair](#github-failure-and-repair). For filesystem `read_failed`, `invalid_response`, `incomplete` or `read_limit`, inspect the attributed writer/retention externally, repair it without broadening authorization, then Refresh. Refresh never repairs files or controls Orbi. These limits are planner bounds, not inherited Orbi latency promises.

## Failure evidence and recovery limits

Only the selected run's trusted formal failure schema 1 supplies outcome (`blocked` / `fix_needed`), the closed reason/action enums, and strict boolean `retry_safe`. Explanations are plugin-owned, including legacy `tests_failed`. Missing, invalid, unsupported or unknown metadata never falls back to free-text diagnostics. **Reported retry safety is metadata, never permission to retry.** Base-CI `waiting`, `resuming`, `merged` and `stale` remain separate reported states; resuming is not delivery success, and reported merged does not independently verify delivery success. Source: [pinned failure vocabulary](https://github.com/orbi-build/orbi/blob/fbafd09fe49a20299e96565f100633bca61ae2af/src/orbi/failure.py#L45).

For a complete, valid, exact-run scene with nonconflicting repository PR identity, the server derives the pinned `gitops.worktree_path` name under the authorized repository's `.worktrees`. It does not use a supplied scene path, enumerate directories, scan alternate roots, or search renamed worktrees. Only the worktree directory and `.orbi/run-state.json`, `.orbi/test.log`, `.orbi/plan.md`, `.orbi/verify.md` are metadata candidates. The port performs bounded `lstat`/canonical-path checks, rejects symlinks/nonregular artifacts, and exposes only a fixed relative name, presence status, byte size and modification time. Sizes are stat sizes, not recursive worktree totals. No artifact is opened or read; even run-state contents are not inspected as proof of identity. Missing, unreadable, invalid, present and unattributed evidence remain distinct. No absolute scene paths, artifact contents, raw failure diagnostics, prompts, tokens or downloads cross the RPC boundary. A missing/cleaned scene never removes a GitHub blocker or triggers recreation/cleanup.

Retention settings are discovery observations, not promises:

`worktree_retain_hours` defaults to 72 and must be finite and positive. `keep_failed_worktrees` defaults to true and must be boolean for every version.

Invalid supported values reject that deployment as `invalid_config`; repair the TOML and refresh. **72 hours does not imply automatic reclamation of an open blocked scene.** Only observed presence is reported. Source: [release cleanup](https://github.com/orbi-build/orbi/blob/fbafd09fe49a20299e96565f100633bca61ae2af/src/orbi/runner.py#L1121) and [installed retention profile](https://github.com/orbi-build/orbi/tree/1a8b2f9603f6258cb105293f238a8d3f775f3393).

## Services

Each runner appears once. The summary counts services, not slots. Failed services come first, then running services, then idle or stopped services with decisions, then the remaining idle, stopped and unknown services. Each group sorts by repository label. Tap a row to inspect its slots and repository association.

The host supplies state and model independently of GitHub and `orbi status`. Each running service shows its issue number and title when known. After 20 seconds, the board shows what it has, even if some services are still reading. For a slow or failed status check, it can reuse a successful check from the last two minutes. If the whole refresh fails or goes stale, the board keeps the issue already shown for that host.

**Reading issue…** means a check is pending. **No issue reported yet** means the check finished without naming an issue. For **Issue unavailable**, check that deployment’s `orbi status --json` command and choose **Refresh**.

An incomplete queue or decision read hides only that count. **Check orbi.toml** means the configuration is invalid; **Not set up** means it is missing. For **Setup not read yet**, refresh before changing anything.

A partial read may omit services. Only a complete empty check says **No Orbi units found**. After a failed refresh or disconnect, retained rows say **Last seen** and the current summary disappears.

- **Running**: a worker is active, starting or finishing. Open the service to check individual slots.
- **Failed**: a timer failed, or a worker failed while its schedule is on.
- **Idle**: the schedule is on and no worker is running.
- **Stopped**: no schedule is on and no worker is running. **Stopped · last run was interrupted** means the last worker ended early. It does not count as needing attention; choose **Start** to resume.
- **Unknown**: the host read was incomplete, or systemd reported a state Orbi cannot interpret. An incomplete read never claims Stopped.

A failed weekly insights job does not change this state. Open a linked service to see its repository and state. Tap the running issue number and title to open its detail. Tap **Model** to change the displayed provider and model; the row also shows the thinking level when configured.

**Needs you** groups only this deployment’s issues, with the same answer and retry controls as the tab. **Sessions** shows up to three recent sessions. Tap one to resume it, or choose **Session** or **All sessions** to browse and start sessions. If sessions are unavailable, check host access and reopen **Session**.

The GitHub line at the bottom of Services uses the daemon user's `gh api user` and `gh api rate_limit`, independent of repository configuration and service inventory permissions. It shows the login and remaining REST and GraphQL budgets. Below 10%, each low budget shows its own reset time in your local time zone. **Refresh** bypasses the 60-second account cache. The rate-limit check itself doesn't consume budget.

If GitHub isn't connected, run `gh auth login` as the daemon user on the named computer, then refresh. If `gh` isn't installed, install GitHub CLI on the daemon's PATH. The plugin never signs in or stores tokens.

Use **Slots (N)** to see each worker and timer together. **Diagnostics** reveals capacity, dispatch label, the slot explanation, full association context and original unit data. “Not observed” is not proof of absence. Select **Services** to return to the board. **Refresh** rereads host inventory and GitHub account information. If the selected service is no longer in the evidence, return to the list and refresh; the plugin will not substitute another host or unit.

The state comes from systemd, not PR or issue history. A running worker may have no attributed issue. The **need you** count describes repository decisions, not failed units.

Association is display-only. A family whose unit prefix uniquely and exactly matches one validated, available configured deployment says so and offers **More → Issues**, which opens Issues with that deployment selected. Unit origin is not verified. Duplicate claims are explained as ambiguous. Every other discovered family is explained as discovery-only, with **no disabled action** pretending to be a repair. A matched prefix whose deployment is missing from the current authorized catalog offers no action until authorization is restored, because missing, invalid and rejected catalogs still block every privileged read on every route (and never hide opted-in host inventory).

### Configured deployment observations

Service details use a separate repository-scoped read.

For instances `1..max_concurrency`, the deployment reader independently reads `orbi-<unit_name>@<instance>.timer` and `.service`, or `orbi@<instance>` when `unit_name` is absent. The fixed read is `systemctl --user show <authorized-instance> --property=Id,LoadState,ActiveState,SubState,UnitFileState,Result,ExecMainCode,ExecMainStatus,NRestarts,LastTriggerUSec,NextElapseUSecRealtime,NextElapseUSecMonotonic --no-pager`. No `Environment`, `ExecStart`, unrestricted properties, control commands, locks or PID probes are requested. Only safe state fields and recognized trigger timestamp strings reach the UI; unknown/missing fields remain unavailable. Monotonic trigger values are not guessed into wall-clock times.

The board shares one `orbi status --json` v1 read per deployment between slot and run observations, cached for 30 seconds.

If a read fails, the previous status stays **Stale** with its last success time and reason. Without a successful reading, occupancy is unknown. For `orbi: rate_limited`, wait for the reset and Refresh. For `orbi: unsupported_version`, configure a binary that emits status v1 and Refresh. Host service inventory is independent of these failures.

Discovered deployments have no workspace shortcut. The repository directory is not treated as a symlink.

## Host service inventory

`services.inventory({manualRefresh?: boolean})` is always enabled. These fixed reads supply the families for discovery:

```
systemctl --user list-units --all --type=service,timer --plain --no-legend --no-pager --full 'orbi*.service' 'orbi*.timer'
systemctl --user list-unit-files --type=service,timer --no-legend --no-pager --full 'orbi*.service' 'orbi*.timer'
```

The literal globs are single argv elements; shell is off, stdin ignored, and `LC_ALL`/`LANG` are `C` with `SYSTEMD_COLORS=0`. Both reads use the four-slot `systemctl` pool. Each child has a 1 MiB combined stdout/stderr ceiling, a timeout and process-group kill/reap. Both reads share one overall 10-second deadline: a child that reaches the byte or time limit is stopped and the second read is not launched after the deadline. Discovery then reads the two unit properties described in [Setup](#setup). No other user or system manager is queried.

Rows are parsed from validated `ID LOAD ACTIVE SUB` (loaded runtime state) and unit-file `ID state` (installed names) only; descriptions, vendor presets, paths, environment and stderr are never stored or transported. Service and timer sightings are deduplicated by ID while keeping per-source availability, and runtime and installed facts stay separately nullable: a timer schedule is never reported as runner execution, and an installed name is not a running service. Units are grouped by sanitized unit-family prefix with kind `runner-family`, `auxiliary` (the known `orbi-exporter`) or `other` (other safe orbi-prefixed names). Default/named templates and their observed slots stay in one group; unpaired service/timer records are retained; no slot, occupancy or authentication claim is synthesized.

Association is display-only. A group is `matched` (and only then carries a deployment ID) only when its prefix uniquely and exactly equals the expected runner prefix of one validated, available deployment declaration. Duplicate prefixes are `ambiguous`; other, auxiliary, unmatched or out-of-profile names stay `unmatched`; none grants repository authority or bypasses `ConfigRepository.resolve`.

The response is `off`, `complete`, `partial` or `unavailable` with observation time, per-source completeness/observation times and fixed problem codes (`malformed_record`, `process_failed`, `process_timeout`, `process_limit`, `read_limit`, `row_limit`, `deadline`, `disposed`). At most 256 accepted rows are retained per inventory, sorted deterministically before display; a cap or any failed source is incomplete rather than a confirmed empty result, and no total is invented. A `complete` empty group list is the only confirmed "no Orbi-named user units observed" result. One host-level snapshot is coalesced across concurrent callers and cached in memory for at most 30 seconds with no disk state and no repeated reads per family or viewer. Manual refresh discards the cached snapshot.

Repair: `process_failed` (including authorization/DBus failures), `process_timeout` or `process_limit` means the selected host's user `systemctl`/DBus access or child limits need external repair, then call again after the snapshot window. `malformed_record`/`row_limit`/`read_limit` mean the host output exceeded the bounded parser/limits; do not infer an empty inventory. This RPC reports user-unit candidates only; it never controls, enables, disables or restarts a unit.

[Services](#services) uses a host-specific cache. Switching hosts discards the previous service selection. A late result cannot replace another host's observations. An off response clears the previous families.

## Deployment jobs

### Create a deployment

On the intended Linux host, choose **Services → Host → New deployment**. The daemon user needs Kit’s Orbi helper, Git, a signed-in GitHub CLI with push access, and an existing Orbi deployment with a configured Pi provider and model. The form cannot install Orbi or Pi, provision credentials, or write `.orbi/env`. With no discovered models, configure the first deployment outside the plugin and refresh Services.

Search recent repositories or type `OWNER/REPO`. Already deployed repositories are disabled. Choose a model already used on this host (most used by default), leave **Allow a paid (metered) model** off unless you intend to allow charges, and select 1–5 slots (default 1).

**Create** clones a missing checkout under the most common parent of existing checkouts (otherwise `$HOME/git`). It reuses a folder only if its GitHub HTTPS or SSH origin matches. A folder conflict changes nothing: check the existing checkout on the host or choose another repository. Kit prepares and starts scheduling, then applies extra slots. If changing slots fails, open the service and retry **More → Slots** instead of creating again. After a successful job, Services opens the rediscovered repository’s details. Use **Stop** there to disable scheduling, not to delete the deployment or checkout.

### Manage an existing deployment

Tap a deployment in **Services** on the selected host. Anyone with access to these plugin RPCs can act on every valid deployment. Actions affect the entire deployment, not an individual slot. The plugin never accepts a client-supplied command, unit or path.

- **Start** is immediate when no timer is active. **Stop** appears for active timers or workers. Confirm Stop to finish or stop work and disable the timers.
- Open **More** for **Issues**, **Update**, **Slots**, **Milestone**, **Check health**, **Send test message** or **Remove deployment**.
- Confirm **Update** to stop workers, update the engine and start again.
- Tap **Slots: N**, choose 1–5 with −/+, then **Apply**. Workers may take up to 30 minutes to drain.

If controls are disabled and Kit's helper is missing, install or repair Kit for the daemon user on the named host, then Refresh services. Only the installed plugin entry is used, never a cached version selected by directory search. For a pinned version mismatch, restore the engine checkout to its pinned version before retrying.

Progress refreshes every five seconds. A busy response means this deployment or both host job slots are occupied; wait for completion. Start and Update time out after 20 minutes, Stop after 15, Slots after 35. A timeout kills the helper process group and can leave scheduling paused. If changes may have been applied, Refresh and check timers and configuration before acting again. Disabling, updating or reloading the plugin or stopping the daemon kills running jobs and logs them as failed (`interrupted`); job history does not survive a restart.

### Remove and restore a deployment

After selecting a service, choose **More → Remove deployment**. Check the repository and host, type the repository name shown (without the owner), then choose **Remove**. This stops Orbi and archives the setup, leaving the checkout and GitHub alone. Allow up to 40 minutes. On success, Services shows **Removed. The archive can restore it.**

Wait for other jobs and insights to finish. The checkout must be outside the deploy home, and the deploy home and `~/.local/state` must share a filesystem. For `stop_unverified`, check the host’s workers and timers and resolve the stop failure before retrying. If archiving or reloading failed, check both the original locations and the archive for a partial move first. The timers that were enabled before the first attempt stay recorded in `~/.local/state/orbi-removing-<id>.txt`; keep that file so a retry can include them. A completed removal moves it into the archive as `enabled-timers.txt`. If you decide to keep the deployment instead, delete it yourself.

Restore manually as the same user on that host. In `~/.local/state/orbi-removed-<UTC YYYYMMDD-HHMMSS>-<id>/`:

1. Move `.config/systemd/user/*` back under `~/.config/systemd/user/`. Merge links into existing `.wants/` directories, preserving symlinks and drop-ins. Do not overwrite another installation.
2. Move `.local/share/<deploy home>` back to `~/.local/share/<deploy home>` (use the original location for a custom deploy home).
3. Run `systemctl --user daemon-reload`, then `systemctl --user enable --now <timer>` for each name in `enabled-timers.txt`. Leave unlisted timers disabled. Refresh Services.

## Authorized installation (not performed here)

Plugins are trusted, unsandboxed host code. Obtain explicit operator approval before enabling plugins or installing. Once approved, inspect the target daemon's root `pluginsEnabled` switch. If absent/false, obtain separate explicit consent before enabling it; do not assume plugin installation grants that consent. Use the [official direct-Git flow](https://paseo.sh/docs/plugins/publishing.md#share-through-github-or-git):

```sh
paseo plugin add git:TrebuchetDynamics/paseo-orbi
paseo plugin ls
paseo plugin logs paseo-orbi
```

Without `--ref`, Paseo installs the repository's current default HEAD (`main`) at install time, not a GitHub Release. The offline checks do not promise that every `main` commit has passed live qualification. The commands above are instructions only: **none were run for this delivery**. Require `running` on the intended host, then open the three tabs and issue detail and exercise selected-host RPC success/failure and Refresh. An existing Git installation stays at its installed revision until the operator reviews and applies `paseo plugin update paseo-orbi`; that update checks the current default HEAD, shows the current and proposed revision and asks for approval, and declining or a failed update keeps the installed content. The daemon host needs Node 22.19.0 and Paseo `>0.15.0` (0.15.4 is the tested baseline); the daemon checks its version before installing or loading the plugin, and a rejected update keeps the installed revision. Git preparation runs the manifest argv `npm ci --omit=dev --ignore-scripts` using committed `package-lock.json`; npm must be on the daemon's PATH. Paseo supplies host libraries; they are not bundled.

**Historical offline evidence (reproducing that revision only).** Commit `875c69a101a102a8f14b064f0664069b5e603f4f` is the historical offline-tested Git candidate (Node 22.19.0; 97 tests, typecheck, boundary guard, pack inspection and isolated locked production preparation passed). It is not needed for a fresh install and is not a permanent update pin. To reproduce it deliberately:

```sh
paseo plugin add git:TrebuchetDynamics/paseo-orbi --ref 875c69a101a102a8f14b064f0664069b5e603f4f
paseo plugin ls
paseo plugin logs paseo-orbi
```

An initial `--ref` does not pin later ordinary updates; inspect and authorize updates separately.

### Live qualification not run

- Separately authorized installation of that exact revision on a test daemon.
- Inspection of `pluginsEnabled` and explicit consent if it is absent/false.
- Confirmation of `running` status and safe logs on the intended host.
- Selected-host real RPC success and failure for the three tabs and issue detail, including configuration errors and repair/Refresh.
- Wide/compact and light/dark physical clients (desktop and native mobile), including accessibility behavior.
- Authorized reload cleanup of registrations, timers, reads and process groups.
- Installed rows for the declared `>0.15.0` admission — 0.15.1, 0.15.4, 0.16.0-beta.2 and 0.16.0 — are **NOT_RUN** for #23; declared admission never qualifies an installed version.

No daemon/plugin installation or reload, live Orbi issue, credentials change, service activation, human-review approval, registry submission, npm publication, release/tag or branch-protection change was performed. Historical fixture previews are not physical-client screenshots or live approvals.

## Related documents

- [Paseo plugin development reference](paseo-plugins.md) - contracts, cautions and repository development checks.
- [Installed Paseo qualification](testing/qualification.md) - pinned browser harness, evidence and native gates.
- [Listing overview](../OVERVIEW.md).
