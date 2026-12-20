# paseo-orbi

[Orbi](https://github.com/orbi-build/orbi) turns GitHub issues into tested pull
requests. This [Paseo](https://github.com/getpaseo/paseo) plugin shows that work
in Paseo: which issues are in progress, what happened during a run, and why work
stopped. It discovers local Orbi deployments from systemd user services and
`orbi.toml`. You can manage deployments and act on issues from the selected host. Orbi can stop
deliberately, so not every issue ends in a merge.

**An issue stopped moving?** Open **Orbi** on the intended Paseo host. Check
**Needs you** on Home, or find the issue by number in Issues.

## Views

The three tabs are **Home · Issues · Services**.

- **Home** opens first. See what needs a decision, which issues hold slots in **Running now**, what's waiting, what's next and what recently merged. **Deployment** shows the scheduler, capacity and dispatch label.
- **Issues** lists GitHub issues. Filter by state and label, or enter an issue number and choose **Open**.
- **Services** lists the selected host's observed service groups, failures first. Choose **Details** to inspect slots and diagnostics.

Choose a row on Home or Issues to open the **Issue #N** detail. It shows status,
any decision or failure needing attention, progress, the pull request and attempts.
Use **Show Run activity** for session evidence and **Show Diagnostics** for sources
and dependencies. [What the data means](https://github.com/TrebuchetDynamics/paseo-orbi/blob/main/docs/operator-guide.md#what-the-data-means)
explains the limits of these observations.

**Services** shows the host's GitHub account. Create, start, stop, update or remove deployments, change slots, model or milestone, check health, send a test message or preview cleanup before applying it. **Issues** lets you suggest, create, queue and retry work, stop delivery, hold merges or approve checklists, change priority, close or reopen issues, answer questions and run Amend, Split or Fix base.

Actions use the daemon user's GitHub and host permissions. Check the host and repository before confirming. See the [control reference](https://github.com/TrebuchetDynamics/paseo-orbi/blob/main/ORBI-API.md#0-control-reference) for prerequisites and commands.

Offline checks exercise the registered controls with isolated host binaries and cover
the tabs and issue detail; the Linux Electron qualification lane is implemented but has
not been executed, iOS/Android are deferred, and live installation, installed
qualification and the [phone Services and action review (#91)](https://github.com/TrebuchetDynamics/paseo-orbi/blob/main/docs/testing/qualification.md#phone-services-and-work-review-issue-91) remain unperformed.

## Setup

Baseline: Linux, Node **22.19.0**, Paseo daemon and app **0.15.4**. The manifest
declares admission `>0.15.0`, which only decides whether Paseo installs or
loads the plugin; installed 0.15.1, 0.15.4, 0.16.0-beta.2 and 0.16.0 rows remain
NOT_RUN (#23).

### Orbi engine compatibility

Engine upgrades need no plugin release when public documents stay compatible.
The plugin checks `orbi.toml` and public label definitions,
not Python source or release identifiers. Each feature checks the document
version it reads. See the
[operator guide](https://github.com/TrebuchetDynamics/paseo-orbi/blob/main/docs/operator-guide.md#setup).

**Already installed and configured?** Open the **Orbi** entry on the intended host.
Choose a discovered repository on Home. If none appear, check the selected
host’s Orbi user units and `orbi.toml`, then choose **Refresh services** in
Services. No separate repository list or plugin reload is needed.

### Authorized installation (not performed here)

Plugins are trusted, unsandboxed host code: server code and preparation run with
the daemon user's filesystem, process and network access, and client code runs
in your Paseo apps. Trust the code and its future updates before consenting. Get
explicit operator approval before enabling plugins or installing, then inspect
the target daemon's root `pluginsEnabled` switch. If it is absent or false,
obtain separate explicit consent before enabling it — installing does not grant
that consent. Use the [official direct-Git flow](https://paseo.sh/docs/plugins/publishing.md#share-through-github-or-git):

```sh
paseo plugin add git:TrebuchetDynamics/paseo-orbi
paseo plugin ls
paseo plugin logs paseo-orbi
```

Without `--ref`, Paseo installs the repository's current default HEAD (`main`)
at install time; it does not install a GitHub Release. This is not a promise
that every `main` commit has passed live qualification: the plugin has offline
checks only, and live installation plus installed qualification remain
unperformed. Require `running` in `paseo plugin ls`, open the **Orbi** entry on
Home and select an authorized deployment. These commands are instructions,
not observed results.

An existing Git installation stays at its installed revision until the operator
reviews and applies `paseo plugin update paseo-orbi`. That update checks the
current default HEAD, shows the current and proposed revision and asks for
approval; declining or a failed update keeps the installed content.

**Historical offline evidence (reproducing that revision only).** Commit
`875c69a101a102a8f14b064f0664069b5e603f4f` is the revision of the recorded
offline qualification run. It is not needed for a fresh install and is not a
permanent update pin. Its navigation predates the current **Orbi** entry.
To reproduce that revision deliberately:

```sh
paseo plugin add git:TrebuchetDynamics/paseo-orbi --ref 875c69a101a102a8f14b064f0664069b5e603f4f
paseo plugin ls
paseo plugin logs paseo-orbi
```

An initial `--ref` does not pin later ordinary updates; inspect and authorize
updates separately.

## Documentation

- **Operators:** [operator guide](https://github.com/TrebuchetDynamics/paseo-orbi/blob/main/docs/operator-guide.md) — setup, permissions, repair codes, limits.
- **Contributors:** [plugin development reference](https://github.com/TrebuchetDynamics/paseo-orbi/blob/main/docs/paseo-plugins.md).
- **Verification:** [installed qualification guide](https://github.com/TrebuchetDynamics/paseo-orbi/blob/main/docs/testing/qualification.md).
- [Listing overview](OVERVIEW.md).
- [Service inventory and repairs](https://github.com/TrebuchetDynamics/paseo-orbi/blob/main/docs/operator-guide.md#host-service-inventory).
- [Run activity and log privacy](https://github.com/TrebuchetDynamics/paseo-orbi/blob/main/docs/operator-guide.md#run-activity-and-log-privacy).
- [Development checks](https://github.com/TrebuchetDynamics/paseo-orbi/blob/main/docs/paseo-plugins.md#development-and-diagnostics).
