# Operating Orbi in Paseo

Open **Orbi** in the sidebar on the host you want to inspect. To open a tab directly, press **Ctrl+K** (**Cmd+K** on macOS) to open the Command Center, search for **Orbi**, and choose **Open Orbi Home**, **Open Orbi Issues**, or **Open Orbi Services**. Switch repositories when more than one is authorized.

- **Home** opens with **Needs you** and **Running now**. Below them, **Waiting**, **Next up** and **Recently merged** show where work stands. **Deployment** gives scheduler and capacity information and a **View services** link.
- **Issues** browses GitHub by state and one exact label. Choose an issue row or enter an issue number and select **Open**.
- **Services** lists observed service groups on this host, failures first. **Details** shows slot problems, a repository association and expandable slot and diagnostic data. **Back to Services** restores the list. **View repository** opens Issues only for a unique authorized match.

An issue row on Home or Issues opens the **Issue #N** detail, not a fourth tab. Read the status, decision or failure guidance, progress, pull request and attempts. Expand **Show Run activity** for attributed events and **Show Diagnostics** for dependency and source evidence. Answer or decline a stop question here. Depending on the current issue, you can queue, unqueue, retry, stop delivery, drop a resume, hold or release a merge, toggle approval or priority, close or reopen, and run Amend, Split or Fix base. Issues also offers new issues and model-generated suggestions; review a draft before creating it.

In **Services**, check the host's GitHub account, create a deployment, update all deployments or preview cleanup before removing anything. Open **Details** to start, stop, update, resize, change model or milestone, check health, send a test notification or archive a deployment. Follow the job result before retrying. See the [control reference](ORBI-API.md#0-control-reference) for each action and when it appears.

## Setup and compatibility

The plugin discovers repositories from the daemon user's Orbi systemd units and each deployment's `orbi.toml`. Home and Issues show validated repositories; Services includes unlinked units and groups weekly insights with its runner. No plugin configuration file is needed. Discovery runs at startup, on manual Home or Services refresh and at most once a minute otherwise. See [setup and repair](docs/operator-guide.md#setup).

The baseline is Linux, Node 22.19.0 and Paseo daemon/app 0.15.4. The manifest declares admission `>0.15.0`: that is a policy check by the pinned evaluator, not tested interoperability, and installed 0.15.1, 0.15.4, 0.16.0-beta.2 and 0.16.0 rows remain NOT_RUN (#23). Existing user systemd/journal access and the daemon user's authenticated GitHub CLI with repository read permissions are required. No provider credentials are configured by the plugin. Deployment admission validates `orbi.toml` and public labels without inspecting Python source. Each feature checks its own document version.

## Data access and limitations

Plugins are trusted, unsandboxed code with the daemon user's permissions. This plugin reads the discovered TOML, public `src/orbi/labels.toml` relative to the configuration directory, bounded health/run/session records, fixed systemd properties and a bounded journal window. GitHub reads and explicit writes use the daemon user’s `gh` authentication. Writes require the corresponding repository permissions. Validated projections cross the Paseo RPC connection to the selected host's clients; caches are memory-only. Git preparation downloads the locked `smol-toml` runtime dependency from npm with lifecycle scripts disabled. Suggest can incur provider charges.

Discovered deployments have no workspace shortcut. Safe activity is metadata, not raw logs: prompts, reasoning, arguments, targets, tool output, raw journals/test logs, environment values and private roots are not transported. Artifact contents are not opened. Partial/unavailable sources remain explicit; previous evidence may be retained stale with timestamps. Missing evidence never establishes idle, successful checks, an empty queue or permission to recover.

New readers use [public documents](ORBI-API.md) only: `orbi status --json [--issue N]`, `orbi explain N --json` and `orbi config --json`. The server coalesces identical calls per authorized deployment and pauses that deployment for 60 seconds on rate limit unless manually refreshed. Readers must check document versions, retain timestamped stale evidence on failure and project only documented fields (no paths or PIDs; path settings show set/unset). Host service inventory stays independent.

Treat plugin access as control of the discovered deployments. [Deployment jobs](docs/operator-guide.md#deployment-jobs) can clone repositories, change scheduling and archive local state. The daemon chooses the executable and paths; clients cannot submit arbitrary shell commands. Reported retry safety is never approval. Release cleanup may remove failed worktrees; retention settings do not guarantee presence or automatic cleanup.

## Qualification status

Offline checks compose real registrations, validation, adapters, QueryClient and the three tabs and issue detail with isolated filesystem fixtures and injected process/network responses. Deployment admission across engine changes and tracked Git production-only preparation are checked. This is installation readiness, not deployment or live-client qualification.

Not run: separately authorized test-daemon installation; consent to enable `pluginsEnabled` if absent/false; running-status confirmation; selected-host live RPC success/failure; wide/compact and light/dark physical clients, including the [phone Services and action review (#91)](https://github.com/TrebuchetDynamics/paseo-orbi/blob/main/docs/testing/qualification.md#phone-services-and-work-review-issue-91); reload cleanup. No installation approval, real-client screenshots, registry listing or npm publication is claimed.
