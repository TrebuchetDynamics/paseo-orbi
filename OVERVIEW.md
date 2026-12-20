# Orbi observations in Paseo

Open **Orbi** in the sidebar on the host you want to inspect. The three tabs are **Home · Issues · Services**. Switch repositories when more than one is authorized.

- **Home** opens with **Needs you** and **Running now**. Below them, **Waiting**, **Next up** and **Recently merged** show where work stands. **Deployment** gives scheduler and capacity information and a **View services** link.
- **Issues** browses GitHub by state and one exact label. Choose an issue row or enter an issue number and select **Open**.
- **Services** lists observed service groups on this host, failures first. **Details** shows slot problems, a repository association and expandable slot and diagnostic data. **Back to Services** restores the list. **View repository** opens Issues only for a unique authorized match.

An issue row on Home or Issues opens the **Issue #N** detail, not a fourth tab. Read the status, decision or failure guidance, progress, pull request and attempts. Expand **Show Run activity** for attributed events and **Show Diagnostics** for dependency and source evidence. **Answer on GitHub** takes you to GitHub when a decision is requested. Recovery stays with Orbi and the operator.

## Setup and compatibility

The operator supplies an existing authorization JSON file through the daemon's startup environment variable `PASEO_ORBI_CONFIG`. It selects exact repositories, canonical local roots, TOML configuration, trusted report publisher logins and an adapter name. Authorization and configuration changes require an explicitly authorized plugin reload; Refresh only rereads observations. See the [operator guide](https://github.com/TrebuchetDynamics/paseo-orbi/blob/main/docs/operator-guide.md#setup) for the exact JSON/TOML example and operator procedure.

Without authorization, Home shows “Repositories aren’t linked. Link repositories to see GitHub issues.” The **Setup guide** explains the operator procedure; it cannot grant access. Invalid configuration shows repair instructions instead. Rejected entries grant no reads. Offline observations never fall through to another host.

The independent `PASEO_ORBI_HOST_INVENTORY=1` startup opt-in allows two bounded `systemctl` list reads for Orbi-prefixed user units. Otherwise Services says **Service check off · activity unknown**. Unit names do not grant repository access. A timer is not a worker and unit activity does not prove issue delivery. Partial counts cover only observed groups. **Last seen** marks retained observations; service actions stay hidden until a current read succeeds.

The baseline is Linux, Node 22.19.0 and Paseo daemon/app 0.15.4. The manifest declares admission `>0.15.0`: that is a policy check by the pinned evaluator, not tested interoperability, and installed 0.15.1, 0.15.4, 0.16.0-beta.2 and 0.16.0 rows remain NOT_RUN (#23). Existing user systemd/journal access and the daemon user's authenticated GitHub CLI with repository read permissions are required. No provider credentials are configured by the plugin. Deployment admission validates authorization, `orbi.toml` and public labels without inspecting Python source. Each feature checks its own document version.

## Data access and limitations

Plugins are trusted, unsandboxed code with the daemon user's permissions. This plugin reads the explicit authorization/TOML, public `src/orbi/labels.toml` relative to the configuration directory, bounded health/run/session records, fixed systemd properties and a bounded journal window. It sends read-only GitHub.com API requests using existing `gh` authentication. Validated projections cross the Paseo RPC connection to the selected host's clients; caches are memory-only. Git preparation downloads the locked `smol-toml` runtime dependency from npm with lifecycle scripts disabled. Runtime observation installs no software and sends no prompts or tool results to agent providers.

Workspace-shortcut inspection reads directory-entry metadata only (the configured parent and one named leaf) and transports no path, target, inode or error text. Safe activity is metadata, not raw logs: prompts, reasoning, arguments, targets, tool output, raw journals/test logs, environment values and private roots are not transported. Artifact contents are not opened. Partial/unavailable sources remain explicit; previous evidence may be retained stale with timestamps. Missing evidence never establishes idle, successful checks, an empty queue or permission to recover.

New readers use [public documents](ORBI-API.md) only: `orbi status --json [--issue N]`, `orbi explain N --json` and `orbi config --json`. The server coalesces identical calls per authorized deployment and pauses that deployment for 60 seconds on rate limit unless manually refreshed. Readers must check document versions, retain timestamped stale evidence on failure and project only documented fields (no paths or PIDs; path settings show set/unset). Host service inventory stays independent.

Monitoring writes nothing: no Orbi state, file, label or GitHub writes, no other Orbi commands (including bare ticks or `doctor`), no Git execution, no arbitrary command/path RPCs, no retries, merges, session attachment or live steering. Service controls are the one exception and are off by default: a deployment gains `services.control` actions only from an explicit operator grant naming the approved actions and the exact lifecycle argv per action, with `admittedClientsOperate` stating that every admitted client of that host may operate those targets. The plugin never invents `systemctl` mutation or a restart sequence, serializes actions per deployment, refuses stale/revoked/unapproved requests before execution, reports a timeout as unknown and re-reads the slot state instead of claiming unobserved success. Reported retry safety is never approval. Release cleanup may remove failed worktrees; retention settings do not guarantee presence or automatic cleanup.

## Qualification status

Offline checks compose real registrations, validation, adapters, QueryClient and the three tabs and issue detail with isolated filesystem fixtures and injected process/network responses. Deployment admission across engine changes and tracked Git production-only preparation are checked. This is installation readiness, not deployment or live-client qualification.

Not run: separately authorized test-daemon installation; consent to enable `pluginsEnabled` if absent/false; running-status confirmation; selected-host live RPC success/failure; wide/compact and light/dark physical clients, including the [phone Services and action review (#91)](https://github.com/TrebuchetDynamics/paseo-orbi/blob/main/docs/testing/qualification.md#phone-services-and-work-review-issue-91); reload cleanup. No installation approval, real-client screenshots, registry listing or npm publication is claimed.
