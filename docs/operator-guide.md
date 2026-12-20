# paseo-orbi operator guide

Operational detail for [paseo-orbi](../README.md): authorization, data flow and permissions, repair codes, observation limits and installation preparation. Read the [README](../README.md) first for what the plugin is and how to start. Paseo plugin contracts live in [the development reference](paseo-plugins.md); the installed qualification harness lives in [testing/qualification.md](testing/qualification.md).

## Status

Open **Orbi** on the intended Paseo host. The three tabs are **Home · Issues · Services**. Select an issue on Home or Issues to open its **Issue #N** detail.

The plugin observes; it does not plan or execute work:

- **Kit** plans work and creates GitHub Issues.
- **Orbi** owns execution, recovery, code review, and PR delivery.
- **Paseo** observes that work. This plugin is not another scheduler or orchestrator. Reported recovery actions and retry safety never grant permission; recovery stays Orbi/operator-owned.

Monitoring stays read-only: no merging, unapproved Orbi commands, Git commands, arbitrary shell/path RPCs, or timer/unit mutation invented by this plugin. Service controls are off unless the operator grants named actions on named deployments, and then they run only the operator's own bound lifecycle command (see [service controls](#service-controls-operator-grant-default-off)). No raw logs, prompts, reasoning, or interactive Pi attachment. External Pi sessions are not Paseo-managed sessions. Reading their projected activity does not establish interactive attachment, live steering, token streaming, or that a process is still alive. Future feature work may share entry files and must reconcile edits there.

## Setup

Baseline: Linux, Node **22.19.0**, Paseo daemon and app **0.15.4**. The manifest declares admission `>0.15.0`; that check only gates installing/loading, and installed 0.15.1, 0.15.4, 0.16.0-beta.2 and 0.16.0 rows remain NOT_RUN (#23). Issues uses the daemon user's existing authenticated GitHub CLI. Home uses existing user systemd units and Orbi status, which reads GitHub; Issues never invokes systemd. No provider/model/auth changes are required or performed.

An operator supplies an existing JSON file via the daemon environment's absolute `PASEO_ORBI_CONFIG`. That variable must be visible to the running daemon/plugin subprocess at startup: exporting it in a later CLI shell does not change an already running daemon's environment. Arrange it through the daemon's existing operator-managed launch environment; the plugin does not alter that launcher or activate services. Authorization, TOML, public labels and retention settings are read once at plugin startup; changes require an explicitly authorized plugin reload. **Refresh does not reload configuration.** The plugin does not write configuration or discover repositories. All paths and logins below are placeholders.

```json
{
  "schema": 1,
  "deployments": [{
    "id": "example",
    "label": "Example deployment",
    "repo": "owner/repository",
    "configPath": "/srv/example/orbi.toml",
    "repoDir": "/srv/example/repo",
    "deployHome": "/srv/example/home",
    "trustedPublisherLogins": ["trusted-publisher"],
    "adapter": "orbi-0.7.41-release"
  }]
}
```

The TOML is parsed as inert data, never imported or executed:

```toml
repo_dir = "/srv/example/repo"
deploy_home = "/srv/example/home"
source_repos = ["owner/repository"]
unit_name = "example"
max_concurrency = 2
```

Paths must be absolute in the JSON, canonical and free of symlink components or environment expansion. TOML paths resolve against its directory and must match those exact roots. One `source_repos` repository must match; capacity is 1..5. `unit_name` is optional (default Orbi units); when present, use letters, numbers, `_` or `-` (maximum 80 characters). IDs match `^[a-z][a-z0-9-]{0,63}$`; labels have 1..80 printable characters. At most 16 deployments; IDs and GitHub repositories are unique (repositories case-insensitively). No credentials belong in the authorization file. Unknown JSON fields are rejected. An optional per-deployment `controls` object grants service actions; without it that deployment stays read-only.

Install the public label document at `src/orbi/labels.toml` relative to the directory containing `orbi.toml` (`/srv/example/src/orbi/labels.toml` above). It must contain `[[label]]` entries with unique roles and valid names. No Python files or checkout are needed. Legacy `engineSourcePath` strings are accepted but ignored. `adapter` is a name, not a release allowlist. Each feature checks the version of the document it consumes, so an engine upgrade that preserves these contracts needs no plugin release.

### Failure and repair

- Missing `PASEO_ORBI_CONFIG`: `unconfigured`, no entries; UI explains operator setup.
- Malformed file, invalid identity, duplicate ID/repository, or over 16 entries: global `invalid`, no entries. Repair the operator-owned authorization and reload.
- Mismatched TOML, missing/unsafe roots: entry-local `invalid_config` with a safe code. Correct the exact authorization/TOML; do not broaden access to make it pass.
- Missing or invalid public labels: entry-local `invalid_config` with `labels: read_failed` or `labels: config_mismatch`. Restore the public label file or correct its TOML and reload. Other valid entries remain usable.

The RPC returns only IDs, labels, repository names, adapter names, status and allowlisted problem codes. It never returns private roots, publisher logins, environment values or raw error prose. Invalid entries cannot resolve into read capabilities. No `.orbi/env`, provider, Git metadata or lock reads are permitted. Config, TOML, labels and approved JSON reads are bounded to 256 KiB and a 10-second caller deadline, and reject nonregular files and symlinks, with opened-file identity checks to narrow check/use races. Startup directory checks use the same 10-second deadline. Disposal aborts initialization as well as pending port reads, clears their deadlines, and closes handles; a stuck kernel filesystem operation itself cannot be forcibly cancelled, so late completions are discarded and late-opened handles closed.

Existing telemetry process ports use fixed `systemctl show`, bounded `journalctl`, and GitHub.com `gh api --method GET` forms. Shell is off, stdin ignored, two children maximum, 10 seconds and 1 MiB combined output per child; timeout and disposal kill each operation's isolated Linux process group (including helpers holding output pipes), then reap the direct child. Internal raw output is not a public RPC. The GitHub reader validates and projects it before transport; future collectors must do the same. Caches are memory-only. Client observations poll mounted foreground/connected surfaces every 30 seconds, coalesce refreshes, retain failed data as stale, mark it stale after 60 seconds without success, and guard cancelled host/deployment generations.

### Read-only Orbi commands

The server runner accepts only `orbi status --json [--issue N]`, `orbi explain N --json` and `orbi config --json`. Home reads status and reuses deployment settings for five minutes. Settings are informational and never grant permissions. Issue detail requests `explain` v3 on selection or Refresh, never on a timer. If `unsupported_version` appears, use a deployment binary that emits v3 and Refresh. The [document rules](../ORBI-API.md) specify versions and refresh budgets. A bare tick, `doctor`, `suggest` and all other forms are forbidden.

Trust and protect the deployment executable and its parent directories. The default is `<deploy_home>/.orbi/bin/orbi`. To override it, add e.g. `"orbiCli": "/srv/example/bin/orbi"` to the authorization entry and reload. Use a canonical absolute regular file without symlinks. The child runs in `deployHome` without a shell, with only inherited `PATH` and `HOME` plus `ORBI_CONFIG` set to the authorized `configPath`. It shares the two-child pool, with one request in flight per deployment and exact command, a 20-second timeout and a 1 MiB combined output cap.

For `process_failed`, check the executable, permissions and configuration. For `process_timeout` or `read_limit`, check command duration or output size. For `invalid_response` or `unsupported_version`, check the document format and reader support. For `rate_limited`, wait 60 seconds or use manual Refresh to clear that deployment's pause. Only the affected feature loses current data; readers retain timestamped stale evidence. Host systemd inventory remains independent. Only documented projections may reach clients, never raw documents, stderr, paths or PIDs. Path-valued settings show set/unset.

## Data flow and permissions

The operator authorization grants narrow read capabilities inside this plugin; it is **not an OS sandbox**. Server and preparation code run with the daemon user's filesystem/process/network access, and client code runs in connected Paseo apps. Trust the code, dependency and future updates before consenting to installation.

Local authorization/TOML/labels, Orbi status, session records, fixed systemd properties and bounded journal data are projected on the daemon. Only validated fields travel over Paseo RPC to the selected host's clients; observations/cursors are memory-only. GitHub.com receives fixed read-only API requests via the daemon user's existing `gh` authentication. That identity needs repository metadata, issues/comments/dependencies, PR and checks read access for the selected repositories; no new token or write permission is requested. Private-repository access must already be authorized. Authentication repair is external, not a plugin action.

Preparation downloads only the locked runtime TOML parser (`smol-toml` 1.9.1) from npm, with project/dependency lifecycle scripts disabled. Runtime observation downloads/installs no software and sends no prompts or tool results to agent providers. There is no plugin-owned persistent cache, telemetry service or raw-log transport. Read-only means no runtime/config/GitHub mutation by this implementation, not a promise that trusted plugin code lacks the user's underlying privileges.

## Navigation and shared setup

The sidebar opens **Home**. Check the repository name first. If several repositories are available, select the one you want. A rejected entry shows diagnostics and cannot be selected. Switching hosts does not fall back to a different host, even if their labels match.

- **Needs you** lists open issues marked `ai-blocked`, `ai-needs-detail` or `ai-awaiting-merge`. A reported base-CI failure that is waiting or resuming appears in **Waiting** instead. If a decision is needed, open the issue and follow **Answer on GitHub** to respond outside Paseo.
- **Running now** shows held slots and any attributed issue or activity. **Waiting** also includes active issues without a held slot. **Next up** shows the ready issue reported by Orbi. **Recently merged** lists up to five closed issues labeled `ai-merged`.
- **Deployment** shows scheduler state, capacity and the dispatch label. **View services** opens the selected host's [Services](#services) tab.

If you see **Repositories aren’t linked. Link repositories to see GitHub issues.**, open **Setup guide**. The operator must provide the authorized JSON file through `PASEO_ORBI_CONFIG` at startup. If Home says “Issue reads are unavailable: the configured repository catalog is invalid.”, repair that file. Explicitly reload the plugin after either change, then reopen Home and verify the repository name. Refresh cannot change startup authorization. The independent Services inventory can still work without a repository.

## What the data means

- **Current** describes a successful observation, not a guarantee that the process is still running. Foreground summaries normally refresh every 30 seconds while connected. Issue detail reads on selection or Refresh. A failed refresh or 60 seconds without success can leave **Stale** evidence. **Offline** means the selected host is disconnected. Reconnect and refresh before acting.
- **Partial** means some sources or records could not be read. **Unavailable** or missing evidence does not mean zero issues, idle workers or successful checks. Counts describe the observed scope, not repository totals. Home reads reports for at most 20 attention candidates. A direct issue lookup does not prove membership in a list.
- A held slot is an Orbi status observation. The timer schedules a check and the worker runs it: they are two parts of one slot, not two workers. A waiting timer does not prove an issue is queued. Unit activity does not establish issue delivery. A unit-name match is display-only, not verified origin or authorization.
- Reported stages, labels, receipts and retained history do not verify a merge or prove live execution. Check the associated GitHub PR and its current head. A retained failure may be historical. Automatic review or a maintainer merge wait is not a terminal failure. Missing artifacts do not clear a blocker, and presence does not guarantee retention.
- Guidance and reported retry safety are **not permission to retry**. The plugin cannot requeue, approve or merge an issue. Orbi and the operator own recovery. Service controls require a separate explicit grant.

## Issues and GitHub authentication

Open **Issues** and check the repository in the heading. The default filter is **Open**. Choose **Closed** or **All**, and optionally one literal label. For another label, select **Other label…**, enter the exact value and choose **Apply**. Filters run on GitHub; changing either returns to page one. Label chips show the names, not actions. Select a row, or enter **Issue number** and choose **Open** to look beyond the current page or filter.

**Issue #N** shows **Status**, an optional **Needs you** section, **Progress**, **Pull request** and **Attempts**. Review any question, recommendation and consequences before answering on GitHub. **Show Run activity** reveals session and event evidence for the selected run. **Show Diagnostics** reveals dependencies, report provenance and merge evidence. Use Refresh in the issue heading to reread detail, or choose **Issues** to browse again.

Use the separate **Open on GitHub** link to deliberately open an issue or an available attributed PR. Links accept only the exact canonical GitHub destination for the currently selected catalog repository and issue/PR number; invalid, foreign or conflicting identity stays noninteractive text. Opening does not inspect an issue, change pages, make an extra RPC or mutate GitHub. Source, reported/verified and stale badges keep their meaning; retained stale evidence is navigable only for its still-selected repository. Paseo's `ExternalLink` uses the system browser on Electron, a new `noopener,noreferrer` tab on web, and the OS URL handler on native. A resolved opener does **not** prove the page opened or loaded, and popup blocking cannot reliably be detected. A rejected opener shows only “Could not open GitHub. Try again using the link.” Retry explicitly after checking the platform's browser/URL handler. Selection changes replace/remove mounted links and clear their error feedback; the SDK cannot revoke a retained old callback or cancel an already-dispatched open. Offline fixtures verify validation and opener invocation, not a real browser/OS launch; actual opening remains unrun pending the #12/#13 browser/native qualification gates.

Authentication belongs to the operator and the daemon user's existing `gh` context, not plugin settings. The plugin does not extract tokens, source `.orbi/env`, authenticate, or change permissions. For repository reads it runs only fixed `gh api --hostname github.com --method GET --include` requests with `Accept: application/vnd.github+json` and API version `2022-11-28`, without CLI caching or verbose output. Endpoints are constructed from authorized repository identities and validated positive issue/PR numbers; supplied URLs are never fetched. These reads cover only repository issues, selected-issue comments/details/dependencies, exact-repo PR metadata, and that PR head's check metadata.

Lifecycle precedence is: verified associated PR merge or `ai-merged`; closed without merge evidence; `ai-blocked`; `ai-needs-detail`; `ai-epic`; reviewing (`ai-awaiting-merge`, `ai-pr-opened`, `ai-fix-needed`, with the specific label badge); `ai-in-progress`; `ai-planning` / `ai-paused`; `ai-ready`; Other. `ai-human-review` alone is not a wait state. Conflicting lifecycle labels remain visible as evidence warnings. A selected issue's newly read facts update its displayed group. Labels and receipts are **reported**, not verified merge evidence: verification requires the authorized PR's `merged_at`. GitHub terminal/manual facts outrank reported progress. Ready candidate never promises pickup; dependencies remain unknown until requested, and unavailable/incomplete dependency reads never mean unblocked. Foreign-repository dependencies are unavailable rather than incorrectly attributed locally.

Browsing uses numbered pages of 100, sorted by updated time descending, excludes PR objects, and explicitly does not establish active membership. Observation and cache identity include the repository, state, exact label and page, so one filter's page can never be served as another's; a page that contains only pull requests still offers **Next page** instead of claiming no issues. The server-only `GitHubReader.listIssueScope` completely paginates **open** issues for Home; consumers must check `complete`. The scope request orders issues by creation time ascending, unlike the browser's updated-descending order, because the label and comment updates Orbi performs constantly would otherwise move an issue between pages of a live page-number scan; a scan that observes the same issue number twice is reported as `incomplete` instead of returning complete membership with a duplicate and a gap. Remaining limit: an issue closed, transferred or deleted during a multi-page scan can still shift a later open issue out of that one scan; the next scan, at most 30 seconds later, corrects it. Collections stop at ten pages or 60 seconds, with child deadlines reduced to the remaining cycle budget. A cap/failure never installs partial active membership or a new current run. Previous complete evidence is retained stale, or an initial incomplete result has no established members/run. Detail reads are on demand, not a sweep of historical issue comments. Identical requests coalesce and use a bounded memory-only, 30-second cache. An incomplete detail refresh can still show a newly confirmed closed/terminal fact while retaining explicitly incomplete report evidence. Report selections carry safe typed problems (including comment authentication failures), which also appear on the detail observation. A failed refresh of the same run's associated PR retains its previously verified merge stale; a different or conflicting identity cannot borrow that verification.

Formal metadata follows the [pinned public contracts](https://github.com/orbi-build/orbi/blob/fbafd09fe49a20299e96565f100633bca61ae2af/docs/public-contracts.mdx). Only configured `trustedPublisherLogins` authenticate publication; `authorAssociation` and copied markers grant no trust. A formal run prefix selects the newest updated run (numeric comment-ID tie break), then that run's newest progress. A newer missing/invalid report never borrows an older run. The reader validates the closed progress/failure/base-CI vocabularies and scene schema, strips every activity target, and does not parse arbitrary prose. The pinned base-CI writer's final block is accepted only on its formal validated base-CI failure, excluding quotes/fences. Legacy prose is missing; unknown versions are unsupported. Attribution includes repository, issue, REST comment ID and update time.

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

Session reads validate the complete first header within 64 KiB and read at most 256 KiB tail/increment per session, with 64 KiB records. In-memory offsets reset on observed truncation/replacement. Incomplete fragments are dropped; malformed data or missing identity means **unavailable activity, not idle**. From these files only session ID, activity timestamp and `read|edit|command|analysis` kind cross the boundary. No prompt, reasoning, message, tool arguments/targets/output, raw session/journal/test logs or command/path text is exposed. There is no terminal embedding, session creation/attachment, Git read/fetch, process signaling or lock probing.

The fixed journal query is `journalctl --user -u <authorized-service> --no-pager --since '-1 hour' -n 200 -o json`, independently for configured slots. JSONL plus strict Orbi grammar permits only exact scoped `run_start` and `run_end`. Prefix and run/issue fields must agree; duplicate/ambiguous fields and free-text tails are rejected. Only journal `__REALTIME_TIMESTAMP`, event, run ID and issue number are projected, at most 200 events / 64 KiB. Ticket-only `run_end` need not carry PR/commit. Failure details belong to structured reports, never `run_failed`/heartbeat parsing. This bounded window always reports `journal: incomplete`: gaps/rotation are not fabricated into continuous history.

PR identity comes **only** from Issues' trusted `readIssueReports.prIdentity`; missing/invalid/conflicting identity triggers no guessed lookup. PR number/URL/state/`merged_at`/`head.sha` and safe check name/status/conclusion/GitHub URL are evidence, never check output/annotations. Only checks explicitly matching that observed head qualify it; absent, missing, pending, inaccessible or stale-head checks are **not passed**. Reported stage `checks` is not test success.

For `auth_denied`/`rate_limited`, follow [GitHub failure and repair](#github-failure-and-repair). For filesystem `read_failed`, `invalid_response`, `incomplete` or `read_limit`, inspect the attributed writer/retention externally, repair it without broadening authorization, then Refresh. Refresh never repairs files or controls Orbi. These limits are planner bounds, not inherited Orbi latency promises.

## Failure evidence and recovery limits

Only the selected run's trusted formal failure schema 1 supplies outcome (`blocked` / `fix_needed`), the closed reason/action enums, and strict boolean `retry_safe`. Explanations are plugin-owned, including legacy `tests_failed`. Missing, invalid, unsupported or unknown metadata never falls back to free-text diagnostics. **Reported retry safety is metadata, never permission to retry.** Base-CI `waiting`, `resuming`, `merged` and `stale` remain separate reported states; resuming is not delivery success, and reported merged does not independently verify delivery success. Source: [pinned failure vocabulary](https://github.com/orbi-build/orbi/blob/fbafd09fe49a20299e96565f100633bca61ae2af/src/orbi/failure.py#L45).

For a complete, valid, exact-run scene with nonconflicting repository PR identity, the server derives the pinned `gitops.worktree_path` name under the authorized repository's `.worktrees`. It does not use a supplied scene path, enumerate directories, scan alternate roots, or search renamed worktrees. Only the worktree directory and `.orbi/run-state.json`, `.orbi/test.log`, `.orbi/plan.md`, `.orbi/verify.md` are metadata candidates. The port performs bounded `lstat`/canonical-path checks, rejects symlinks/nonregular artifacts, and exposes only a fixed relative name, presence status, byte size and modification time. Sizes are stat sizes, not recursive worktree totals. No artifact is opened or read; even run-state contents are not inspected as proof of identity. Missing, unreadable, invalid, present and unattributed evidence remain distinct. No absolute scene paths, artifact contents, raw failure diagnostics, prompts, tokens or downloads cross the RPC boundary. A missing/cleaned scene never removes a GitHub blocker or triggers recreation/cleanup.

Retention settings are inert startup observations, not promises:

`worktree_retain_hours` defaults to 72 and must be finite and positive. `keep_failed_worktrees` defaults to true and must be boolean, except for the legacy `orbi-0.7.41-release` adapter which ignores that setting.

Invalid supported values reject that deployment as `invalid_config`; repair configuration externally and authorize a reload. **72 hours does not imply automatic reclamation of an open blocked scene.** Only observed presence is reported. Source: [release cleanup](https://github.com/orbi-build/orbi/blob/fbafd09fe49a20299e96565f100633bca61ae2af/src/orbi/runner.py#L1121) and [installed retention profile](https://github.com/orbi-build/orbi/tree/1a8b2f9603f6258cb105293f238a8d3f775f3393).

## Services

Open **Services** on the intended host. The heading names the selected host. All observed groups are listed, failures first. Choose **Details** on a group to see its slot problems and repository association.

Only current complete/partial evidence publishes the failed-group attention count, and a partial reading qualifies it as observed groups (**1 of 3 observed groups needs attention**) rather than a host total; only a current complete empty check says **No Orbi units found**, while a partial empty reading says **Partial · no units confirmed; units may be missing.** and undecided states claim neither. After a failed refresh or disconnect every retained row is marked **Last seen** with the last successful time even when the header is offscreen, publishes no current count, and the marker clears on the next successful read; a host switch keeps no other host's rows or markers. Off means activity unknown and offers **Set up service access**, not Refresh or counts. Groups remain sorted failed first, then running, timer waiting and other, with stable exact-label ties. A failed group names its first failed slot and unit kind (**Slot 3 · Worker failed**, or **Worker failed** for a non-slot unit) plus a remaining count; readable facts are **Running**, **Idle**, **Timer waiting**, **Installed** or **Unknown / transitional**. Running requires active/running service evidence; Idle requires every service instance in the group to be observed loaded and positively inactive/dead, so an active/exited, activating, not-found, unfamiliar/error or not-observed worker keeps the unknown or transitional fact instead. Worker and timer facts change independently: Running, Idle and Timer waiting can coexist, and a failed slot is named without attributing another running worker to it.

The GitHub line below the title uses the daemon user's `gh api user` and `gh api rate_limit`, independent of repository configuration and service inventory permissions. It shows the login and remaining REST and GraphQL budgets. Below 10%, each low budget shows its own reset time in your local time zone. **Refresh services** (or **Refresh GitHub** when service checks are off) bypasses the 60-second account cache. The rate-limit check itself doesn't consume budget.

If GitHub isn't connected, run `gh auth login` as the daemon user on the named computer, then refresh. If `gh` isn't installed, install GitHub CLI on the daemon's PATH. The plugin never signs in or stores tokens.

Use **View N slots** to see each worker and timer together. **Show diagnostics** reveals the slot explanation, full association context and original unit data. “Not observed” is not proof of absence. **Back to Services** returns to the same list position. **Refresh services** rereads host inventory and GitHub account information. If the selected service is no longer in the evidence, return to the list and refresh; the plugin will not substitute another host or unit.

Observed unit activity is not an active delivery, and this section attributes no issue: **Unlinked** means the configured catalog confirms no authorized match. Reported PR/issue history is never converted into a process status. The Services attention line describes observed service problems, not repository blockers, and performs no per-repository read.

Association is display-only. A family whose unit prefix uniquely and exactly matches one validated, available configured deployment says so and offers **View repository**, which opens Issues with that deployment selected in one activation. Unit origin is not verified. Duplicate claims are explained as ambiguous. Every other discovered family is explained as discovery-only, with **no disabled action** pretending to be a repair. A matched prefix whose deployment is missing from the current authorized catalog offers no action until authorization is restored, because missing, invalid and rejected catalogs still block every privileged read on every route (and never hide opted-in host inventory).

### Configured deployment observations

Home uses a separate repository-scoped read. The host inventory opt-in does not authorize any repository, and a configured deployment does not enable host discovery.

For instances `1..max_concurrency`, the deployment reader independently reads `orbi-<unit_name>@<instance>.timer` and `.service`, or `orbi@<instance>` when `unit_name` is absent. The fixed read is `systemctl --user show <authorized-instance> --property=Id,LoadState,ActiveState,SubState,UnitFileState,Result,ExecMainCode,ExecMainStatus,NRestarts,LastTriggerUSec,NextElapseUSecRealtime,NextElapseUSecMonotonic --no-pager`. No `Environment`, `ExecStart`, unrestricted properties, control commands, locks or PID probes are requested. Only safe state fields and recognized trigger timestamp strings reach the UI; unknown/missing fields remain unavailable. Monotonic trigger values are not guessed into wall-clock times.

Home shares one `orbi status --json` v1 read per deployment between slot and run observations, cached for 30 seconds.

If a read fails, the previous status stays **Stale** with its last success time and reason. Without a successful reading, occupancy is unknown. For `orbi: rate_limited`, wait for the reset and Refresh. For `orbi: unsupported_version`, configure a binary that emits status v1 and Refresh. Host service inventory is independent of these failures.

**Workspace shortcut (presence and type only).** A deployment entry may carry one optional shortcut descriptor in the authorized JSON:

```json
{ "id": "demo", "repo": "Example/project", "workspaceShortcut": { "directory": "/srv/aliases/demo", "name": "checkout" } }
```

`directory` must be a canonical absolute parent dedicated to that name (at most 4096 UTF-8 bytes and 64 components, no dot segments, empty components or `/`), and `name` must be 1-128 ASCII characters starting alphanumeric and otherwise alphanumeric, dot, underscore or hyphen. Nothing is validated against the filesystem at startup, no path comes from the client and there is no default. A malformed descriptor disables only the shortcut (`config: shortcut_invalid`) and never changes deployment authorization, other entry fields or schema-1 compatibility.

The `workspace.shortcut({deploymentId})` RPC reports presence and type only. It is not part of Home or issue detail. A dangling symlink is still a symlink; the result does not prove a checkout exists or opens. No path, target, inode or error string is transported.

The server requires Linux with the real `O_DIRECTORY`/`O_NOFOLLOW` constants and genuine procfs at `/proc`, acquires `/` and each configured component with held directory descriptors (`/proc/self/fd/<parent-fd>/<component>`, no-follow), and then observes **only the named leaf** with `lstat` relative to that held parent. It never calls `readlink`, never opens the leaf, never resolves, follows, compares or displays the target, never enumerates the directory and never writes. Only a final `ENOENT` under an established, revalidated anchor is **Not present**; a missing or unsafe parent, a symlink or non-directory component, denied access, unsupported routing, a stalled lookup or any other indeterminate error is **Cannot inspect**. One inspection runs at a time with a 1000 ms budget; a second press while one is outstanding answers **Cannot inspect** with `filesystem: read_limit`, and a timed-out lookup keeps its reservation until it settles and its descriptors are closed (`filesystem: deadline`).

Repair: `config: shortcut_invalid` means the descriptor needs an operator fix plus an authorized reload. `filesystem: not_found`/`unsafe_path` means the configured parent is missing, replaced by a symlink, or not a directory. `filesystem: read_failed` means denied or unreadable access; do not weaken directory permissions for this feature. `filesystem: runtime_unsupported` means the platform or procfs route is unsupported. A shortcut is a possible convenience for terminal, editor and file-manager users; it is **not** a Paseo workspace registration, and presence never proves that a checkout exists or that the link opens. Mounting the view performs zero inspections. Installed visual and physical-client proof of this block remains NOT_RUN under the unchanged installed-test consent gate.

## Host service inventory (opt-in)

A separate host-scoped, read-only `services.inventory({})` RPC can discover Orbi-named user service and timer candidates even when this host has zero authorized repositories. Disclosure is opt-in at plugin startup only: `PASEO_ORBI_HOST_INVENTORY=1` in the daemon's launch environment permits connected clients on that host to read it; any other value leaves the RPC `off`, spawns nothing and reveals nothing. It is independent of `PASEO_ORBI_CONFIG`, and a later environment change needs an explicitly authorized reload. Nothing is enabled by default.

The inventory executes exactly two fixed reads and nothing else:

```
systemctl --user list-units --all --type=service,timer --plain --no-legend --no-pager --full 'orbi*.service' 'orbi*.timer'
systemctl --user list-unit-files --type=service,timer --no-legend --no-pager --full 'orbi*.service' 'orbi*.timer'
```

The literal globs are single argv elements; shell is off, stdin ignored, and `LC_ALL`/`LANG` are `C` with `SYSTEMD_COLORS=0`. Both reads share the existing two-child cap, 1 MiB combined stdout/stderr ceiling, per-child timeout and process-group kill/reap, plus one overall 10-second deadline: a child that reaches the byte or time limit is stopped and the second read is not launched after the deadline. There is no system-manager or other-user access, sudo, broad process scan, `systemctl show/cat`/`Environment`/`ExecStart`, journal read for discovery, guessed file path, installed symlink follow or GitHub request. A discovery name match never becomes a repository read capability.

Rows are parsed from validated `ID LOAD ACTIVE SUB` (loaded runtime state) and unit-file `ID state` (installed names) only; descriptions, vendor presets, paths, environment and stderr are never stored or transported. Service and timer sightings are deduplicated by ID while keeping per-source availability, and runtime and installed facts stay separately nullable: a timer schedule is never reported as runner execution, and an installed name is not a running service. Units are grouped by sanitized unit-family prefix with kind `runner-family`, `auxiliary` (the known `orbi-exporter`) or `other` (other safe orbi-prefixed names). Default/named templates and their observed slots stay in one group; unpaired service/timer records are retained; no slot, occupancy or authentication claim is synthesized.

Association is display-only. A group is `matched` (and only then carries a deployment ID) only when its prefix uniquely and exactly equals the expected runner prefix of one validated, available deployment declaration. Duplicate prefixes are `ambiguous`; other, auxiliary, unmatched or out-of-profile names stay `unmatched`; none grants repository authority or bypasses `ConfigRepository.resolve`.

The response is `off`, `complete`, `partial` or `unavailable` with observation time, per-source completeness/observation times and fixed problem codes (`malformed_record`, `process_failed`, `process_timeout`, `process_limit`, `read_limit`, `row_limit`, `deadline`, `disposed`). At most 256 accepted rows are retained per inventory, sorted deterministically before display; a cap or any failed source is incomplete rather than a confirmed empty result, and no total is invented. A `complete` empty group list is the only confirmed "no Orbi-named user units observed" result. One host-level snapshot is coalesced across concurrent callers and cached in memory for at most 30 seconds with no disk state and no repeated reads per family or viewer. A successful **Start**, **Stop** or **Restart** action discards that snapshot, so the next **Refresh services** or 30-second check reads the host again and shows the state after the action; `failed`, `unknown`, `pending` and `denied` outcomes keep the existing snapshot.

**Revocation.** The startup grant ends when the operator disables, removes or reloads this plugin, or stops the daemon. The plugin lifetime aborts: the in-memory snapshot is discarded, a read still in flight is abandoned before its next `systemctl` call, late output from an already-running read is never parsed, returned or cached, and later `services.inventory({})` calls answer `off` with zero host reads. Services replaces the families it had observed with **Service check off · activity unknown** when it receives that answer; former unit names are not retained as stale rows.

**No in-app Save on the pinned host.** The pinned native plugin settings surface exists, but session admission at the pinned and published versions grants every admitted client owner permissions, plugin observation and settings mutation share the `daemon.manage` capability, and the plugin handler context carries no independent authenticated operator identity. A settings write therefore cannot enforce viewer denial, so this plugin keeps the startup-only operator opt-in and offers no Save control, settings toggle or settings-write RPC. A per-host setting returns only when a supported host-enforced operator/viewer boundary exists and a real host proves operator allow and viewer deny; a client flag, hidden button, revision number or plugin-specific token is not that boundary. The same missing boundary is why service controls are a startup-only operator grant that must state `admittedClientsOperate`, and why no in-app grant, role switch or action history is offered.

Repair: `process_failed` (including authorization/DBus failures), `process_timeout` or `process_limit` means the selected host's user `systemctl`/DBus access or child limits need external repair, then call again after the snapshot window (or reload for a startup opt-in change). `malformed_record`/`row_limit`/`read_limit` mean the host output exceeded the bounded parser/limits; do not infer an empty inventory. This RPC reports user-unit candidates only; it never controls, enables, disables or restarts a unit.

[Services](#services) uses a host-specific cache. Switching hosts discards the previous service selection. A late result cannot replace another host's observations. An off response clears the previous families.

## Service controls (operator grant, default off)

A deployment is **read-only unless the operator grants controls on it**. The grant is part of the operator-owned startup authorization and is read once at startup, exactly like every other setting: changing it needs an explicitly authorized plugin reload, and no client, Refresh, or in-app control can grant, widen, or extend it. Absent `controls`, `deployments.list` reports `controls: null`, the diagnostic view shows no Actions control and `services.control` answers `denied`/`action_not_approved` without running anything.

**Trust model this grant states explicitly.** At the pinned and published Paseo versions, ordinary session admission grants every admitted client owner permissions, plugin RPCs share the `daemon.manage` capability, and a plugin handler is given only `{ paseo }` — no authenticated operator identity, no viewer/operator split. A viewer cannot be denied while an operator is allowed. The grant therefore requires `"admittedClientsOperate": true`: an explicit statement that every admitted client of this host may operate the approved targets. Do not grant controls when that is not acceptable; the plugin offers no client role flag, hidden button, caller-supplied identity or plugin token as a substitute for the missing host boundary. **An actual host authorization proof (operator allow, viewer deny) has not been run and is not claimed.** Recording the authenticated actor is likewise impossible here, so each result records `actor: null` instead of inventing one.

```json
{
  "schema": 1,
  "deployments": [{
    "id": "example",
    "label": "Example deployment",
    "repo": "owner/repository",
    "configPath": "/srv/example/orbi.toml",
    "repoDir": "/srv/example/repo",
    "deployHome": "/srv/example/home",
    "trustedPublisherLogins": ["trusted-publisher"],
    "adapter": "orbi-0.7.41-release",
    "controls": {
      "admittedClientsOperate": true,
      "actions": ["start", "stop"],
      "commands": {
        "start": ["/srv/example/bin/orbi-lifecycle", "start", "{unit}"],
        "stop": ["/srv/example/bin/orbi-lifecycle", "stop", "{unit}"]
      }
    }
  }]
}
```

Grant rules, all entry-local (`invalid_config` for that entry only):

- `actions` is a non-empty unique subset of `start`, `stop`, `restart`. Anything else is rejected.
- `commands` must contain exactly one array per approved action and nothing else. Each argv has 1..8 non-empty tokens of at most 200 printable characters, exactly one literal `{unit}` token, and an `argv[0]` that is an absolute, canonical path under the same rules as every other authorized root. `{unit}` is replaced only by the server-derived, validated unit name `orbi[-<unit_name>]@<slot>.service`; a caller can never supply a unit, verb, path, argv or environment value.
- Shell is never used: the tokens are passed as separate argv elements, so metacharacters are inert. There is no globbing or expansion.
- `argv[0]` must be the operator's own lifecycle entry point. A grant that names a system-manager or privilege-escalation program directly (`systemctl`, `systemd-run`, `env`, `sudo`, `doas`, `pkexec`, `su`) is refused as `config_mismatch`, so `restart` can never be a raw `systemctl restart` and no action can escalate privilege. A wrapper script the operator owns remains allowed; it is then that script's own behaviour that acts on the unit.
- **The bound `restart` command must protect the active slot itself.** The plugin refuses `restart` when the slot is not observed `failed` or `inactive/dead` with a loaded unit (`active_delivery`), and when that state cannot be read (`observe_failed`). That check is not atomic with the command: it is a separate `systemctl show` read, and the slot's timer or any other owner of systemd can start a delivery after the read and before, or while, the command runs. The plugin therefore does not stop a restart from interrupting an active delivery at execution time — the command must refuse or drain an active slot when it runs (for example by re-checking the unit state inside the operator's own lifecycle entry point). A `restart` argv that stops the slot unconditionally is an operator defect the plugin cannot detect.

**Lifecycle ownership stays with Orbi.** This plugin never assembles `systemctl` start/stop/restart/enable/disable, refuses a grant whose program is `systemctl`, and never invents a restart sequence. The command above is the operator's binding to the supported Orbi lifecycle: for `start`/`stop` it must be the Orbi lifecycle entry point that preserves the runner's scheduler, draining, ownership checks and explicit pauses. The inspected Kit helper (`orbi_control.py`) exposes `status|setup|start|update|stop` and **no restart verb**, so a `restart` action must be bound to an operator-documented drained sequence; the plugin never substitutes a raw `systemctl restart`. In addition the plugin refuses `restart` unless the slot is observed `failed` or `inactive/dead` with a loaded unit, and refuses when that state cannot be read. That refusal only covers the moment of the read: it is not atomic with the command, so guarding a slot that becomes active between the check and the command is the operator's restart command's job, as the grant rule above requires. Start/Stop preserve the semantics of whatever Orbi lifecycle command the operator bound.

**One submission per deployment.** Operations are serialized per deployment: a second request while one is in flight returns `pending`/`busy` and submits nothing. The result vocabulary is closed: `succeeded`, `failed`, `unknown`, `pending` and `denied`, always with the bounded reason code and the state re-read afterwards through the ordinary bounded `systemctl show` read. A timeout returns `unknown`/`process_timeout` — never success and never a claim that the submitted job was cancelled. A command that exited 0 but whose state could not be re-read returns `unknown`/`observe_failed`, so the UI never reports an unobserved success. Nothing is retried automatically; the operator rechecks the slot and decides.

Denials happen before any execution: `deployment_unavailable` (unknown, rejected, foreign or stale deployment id), `action_not_approved` (no grant, or this action not granted), `target_out_of_range` (slot outside `1..max_concurrency`), `active_delivery` (restart refused for a running/transitional slot), `observe_failed` (restart state unreadable), `disposed` (grant withdrawn or plugin stopping), `busy` (another operation in flight). Authorization is rechecked immediately before execution, so a grant revoked while an earlier observation was awaited still refuses the action.

**Revocation.** Disabling, removing or reloading the plugin, or stopping the daemon, aborts the grant lifetime: no new action starts, a pending authorization is rechecked and refused, and no result is retained. Each result carries a server-generated operation id, the approved deployment/slot/action and the outcome; no argv, path, environment value or secret is ever transported or logged.

**Evidence limits.** Offline tests cover the grant parser, the adapter (exact target, denial, serialization, timeout/unknown, re-observation) and the Services diagnostic flow (confirmation, single submission, honest outcomes, host isolation) with injected ports and a real bounded child process. **Not run:** an actual host authorization proof, an installed lifecycle binding (no operator-approved lifecycle entry point has been bound and exercised on a host), any live Start/Stop/Restart against an existing runner, and any check that a bound `restart` command refuses or drains a slot that became active after the plugin's read. Use only an explicitly approved disposable target with scoped cleanup for a live check — never an existing production worker.

**UI flow.** On Services, choose **Details** for a linked group, open **Actions**, choose an action for an observed slot, and confirm. Actions exist only on current evidence: after a failed refresh, a disconnect or 60 s without a successful read the details show **Last seen** and **Actions are hidden until services are read again.** instead of the disclosure, the slot buttons and the confirmation. Reconnect or **Refresh services** to read the host again; the disclosure then returns collapsed and an unsubmitted confirmation is not restored. The confirmation names the selected host, the repository, the exact target (`orbi-example@1.service`) and the effect; confirmation is not authorization, and the daemon rechecks the grant. Every control is disabled while a submission is in flight, results are host-qualified (a result or an action can never appear on another host), and the row falls back to read-only when the catalog has no grant for that deployment.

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
