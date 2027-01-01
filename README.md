# Orbi for Paseo

Watch and control Orbi, the self-hosted AI coding agent that turns GitHub issues into tested pull requests, from Paseo on your desktop or phone.

[![CI](https://github.com/TrebuchetDynamics/paseo-orbi/actions/workflows/ci.yml/badge.svg)](https://github.com/TrebuchetDynamics/paseo-orbi/actions/workflows/ci.yml) ![Paseo >0.15.0](https://img.shields.io/badge/Paseo-%3E0.15.0-blue)

## What it does

This Paseo plugin brings your Orbi repositories together on one screen.
**Services** opens first. See each service’s state and model while Orbi reads
current issues and queue counts. Tap a service to inspect its workers, or
open **Needs you** to answer questions or retry a group of failures. Use **Host** to
create a deployment, update all deployments or preview cleanup.

Tap **Session** beside a service or on an issue, then tap a session to resume it.
For a new session, choose **Unblock #N** (on an issue), **Plan new issues** or
**Empty session**. Check the model and host before tapping **Start session**.

### Features

| Capability | What you can do | Status |
| --- | --- | --- |
| Needs you | Answer questions first, then review failures by repository and cause. | Available |
| Current work and recent merges | See which issues occupy worker slots, what's queued and what shipped. | Available |
| Issue detail | Trace an issue through its attempts, progress and pull request. | Available |
| Services | Find failing services and inspect each worker and its timer. | Available |
| Auto-discovery | Find local deployments and link their GitHub repositories automatically. | Available |
| GitHub account and budget | Check the host's GitHub login, API requests remaining and reset times. | Available |
| Command Center | Jump straight to Services, Needs you or Issues. | Available |
| Start, stop, update and resize deployments | Control scheduling, update Orbi or choose 1–5 worker slots. | Available |
| Create a deployment | Pick a repository, reuse a model from this host and start scheduling. | Available |
| Queue, unqueue and retry | Send an issue to Orbi, take it out of the queue or retry blocked work. | Available |
| Answer questions | Choose an option, type a reply or decline with a reason. | Available |
| Create a GitHub issue | Write a new issue and choose whether Orbi should start on it. | Available |
| Suggest issues | Ask Orbi what to tackle next and turn a suggestion into an issue. | Available |
| Manage deliveries | Stop work, hold a merge, approve a checklist, change priority, close or reopen an issue. | Available |
| Amend, split and fix-base | Apply proposed criteria, split work into issues or request a fix for failing base checks. | Available |
| Deployment settings and bulk updates | Change the model or active milestone, or update all deployments. | Available |
| Health and cleanup | Check deployment health, send a test message and preview worktree cleanup. | Available |
| Remove a deployment | Stop a deployment and keep a restorable archive on the host. | Available |

## How it works

```mermaid
flowchart LR
    github["GitHub Issues"] <--> orbi["Orbi on your Linux host<br/>(systemd user units)"]
    orbi --> plugin["Plugin server<br/>(inside the Paseo daemon)"]
    plugin --> app["Paseo app<br/>(desktop or phone)"]
```

The plugin server looks for Orbi services and timers in the daemon user's
systemd units. It uses each runner's configuration to locate `orbi.toml`
and link the deployment to its GitHub repository. It reads Orbi's public
JSON documents: `status` for worker capacity and current work, `explain`
for an issue's history and `config` for effective settings.

## Quick start

On the **Linux host** where Orbi runs, you'll need:

- Paseo with plugins enabled and the `paseo` CLI on your path.
- Node.js **22.19.0**.
- GitHub CLI (`gh`) signed in as the daemon user with access to the repository.
- At least one Orbi deployment with systemd user units and a readable `orbi.toml`.

Plugins are trusted host code, so follow the operator guide's
[Authorized installation](docs/operator-guide.md#authorized-installation-not-performed-here)
steps before installing.

```sh
paseo plugin add git:TrebuchetDynamics/paseo-orbi
paseo plugin ls
paseo plugin logs paseo-orbi
```

Check that `paseo plugin ls` shows `paseo-orbi` as `running`.
Select the same host in Paseo. Check the host and repository before confirming any action.
Open Orbi in the sidebar or press Ctrl+K and search Orbi.

**Try it:** Open the **Needs you** tab or search for **Open Orbi Needs you**.
Choose a question to answer, or select **Retry N** and confirm the listed
issue numbers. Only issues marked safe to retry are included.
If the list is empty, go to **Issues**, pick a repository and open an
issue by number. Check its latest attempt and follow the pull request if
Orbi has opened one.

**No repository?** Open **Services**. If you see **Not set up**,
restore the deployment's `orbi.toml` or correct the service's configuration
path, then choose **Refresh**. See [Failure and repair](docs/operator-guide.md#failure-and-repair).

## Requirements and compatibility

The plugin requires Paseo `>0.15.0` on Linux; this is an installation requirement, not a tested version list.
Orbi engine updates need no plugin release while the [public documents](ORBI-API.md#0-control-reference) stay compatible.

## Security and permissions

Anyone with access to the plugin on a host can act on its deployments using the daemon user's permissions.
The server reads systemd units, journal entries, Orbi configuration and GitHub data.
It can run [documented commands](ORBI-API.md#0-control-reference), including GitHub writes through `gh`, Orbi commands and Kit deployment jobs.
It can start Paseo sessions in a deployment's checkout. A session can use the operator's model account.
It sends no local paths, PIDs, tokens or raw logs to clients.

## FAQ

### What is Orbi?

[Orbi](https://github.com/orbi-build/orbi) is a self-hosted AI coding agent
that takes work from GitHub issues, changes code, runs checks and opens pull
requests. It can stop for a decision rather than guessing what you meant.

### What is Paseo?

[Paseo](https://github.com/getpaseo/paseo) is an app for working with coding
agents on your own machines. Its daemon runs the plugin on the host where
Orbi and your GitHub credentials already live.

### Does it work on my phone?

Yes. Connect the Paseo app to the same host and open **Orbi** to check a run
or answer a question without installing Orbi on your phone.

### Do I need a configuration file?

No separate plugin configuration is needed. The plugin discovers deployments
from systemd and their existing `orbi.toml` files, so you don't have to
maintain a repository list.

### Why does an issue show “Needs you”?

Orbi may need clarification, a review or help with a failure. Open the issue
to read the reason and see the actions available for its current state.
If there's a question, you can answer it there.

### Which Orbi versions work?

Compatibility depends on each command's JSON output, not the engine release
number. The plugin reads `status` v1, `explain` v3 and `config` v1; an
unsupported document affects only the features that depend on it.

### Can it start or stop Orbi?

Yes. Tap a row in **Services** and choose **Start** or **Stop** for the
whole deployment, not just one worker. These controls require
[Kit's Orbi helper](docs/operator-guide.md#manage-an-existing-deployment) on the host.

## Documentation

- [Operator guide](docs/operator-guide.md) — setup, permissions and troubleshooting.
- [Orbi API](ORBI-API.md) — commands, public documents and issue actions.
- [Plugin development reference](docs/paseo-plugins.md) — Paseo integration and local checks.
- [Qualification guide](docs/testing/qualification.md) — how installed versions are tested.
- [Plugin overview](OVERVIEW.md) — the listing shown in Paseo.

## Contributing

Run the local checks with Node.js 22.19.0:

```sh
npm ci
npm run typecheck
npm test
```

For Orbi-delivered changes, open a GitHub issue with acceptance criteria and queue it for Orbi to implement, test and submit as a pull request.

## Project status

Live installed qualification is tracked in [docs/testing/qualification.md](docs/testing/qualification.md).
