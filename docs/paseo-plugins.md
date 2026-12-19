# Paseo plugin development reference

This guide gathers the Paseo contracts relevant to `paseo-orbi`. It is a summary, not a copy of the complete API reference.

**Project status:** Fleet telemetry, Issues, Runs, Blockers and the safe deployment catalog are implemented and composed in offline integration checks, plus operator-granted service controls that are off by default. Tracked Git preparation is tested in isolation; live host qualification is not complete. See the [operator guide](operator-guide.md) for setup and [development and diagnostics](#development-and-diagnostics) for repository checks.

## Official sources

Reviewed on **2026-11-14**, starting from the [official documentation index](https://paseo.sh/llms.txt).

| Source | Use |
| --- | --- |
| [Quickstart](https://paseo.sh/docs/plugins.md) | Scaffold, runtime entries, installation, and reload |
| [Plugin reference](https://paseo.sh/docs/plugins/reference.md) | UI contributions, settings, RPCs, subscriptions, hosts, and CLI |
| [Hooks](https://paseo.sh/docs/plugins/hooks.md) | Lifecycle events and request changes |
| [Publishing](https://paseo.sh/docs/plugins/publishing.md) | Packages, Git sources, dependencies, and registry review |
| [Migration](https://paseo.sh/docs/plugins/migration.md) | Migration from the old single-entry format |
| [SDK reference](https://paseo.sh/docs/sdk/reference.md) | Normal Paseo agent, workspace, and host operations |

The deployed docs govern this summary. They can describe newer or unreleased APIs. Check both daemon and app compatibility before implementation. The bootstrap is pinned to SDK 0.15.4, and both daemon and app evaluate the manifest requirement `>0.15.0`. That declared admission is a policy check, not tested interoperability: installed 0.15.1, 0.15.4, 0.16.0-beta.2 and 0.16.0 rows remain NOT_RUN (#23). Newer documented APIs are not implicitly available.

GitHub `main` resolved to [`6e2fee462f148fe1aa158976da4435c753cc814a`](https://github.com/getpaseo/paseo/tree/6e2fee462f148fe1aa158976da4435c753cc814a). The examples below use that revision. This does not prove that the deployed docs came from that commit.

### Source fingerprints

SHA-256 values identify the fetched Markdown content. Full upstream pages are not vendored here.

| Page | SHA-256 |
| --- | --- |
| Quickstart | `1ce239fe67daeb60d491b9b25dab57a4a3140ba0b397d6b2ddf495f547f7783c` |
| Plugin reference | `9e34a76f3d771292a4e364fbfa21a2ac207147cb48c6f8eff83333ad64691dde` |
| Publishing | `4d9d5119618f75079b0e9196051513d9bc126c8c8e03c9b6d9e9fcf1ba71c27b` |
| Hooks | `bd2ca46a7b86c61b6d42c98a18e9aa713a5aa68cffa0b2cc7d1a02dca5daf406` |

## Runtime and file layout

A plugin is a TypeScript project installed into one Paseo daemon. Client contributions run in connected Paseo apps, including mobile apps. Server contributions run in a daemon subprocess.

| Path | Purpose |
| --- | --- |
| `paseo-plugin.json` | Required manifest, default installation ID, and compatibility requirements |
| `index.client.tsx` | Client registration entry |
| `index.server.ts` | Server registration entry |
| `client/` | Components, hooks, styles, and client callbacks |
| `server/` | Node APIs, local resources, credentials, and backend handlers |
| `shared/` | Runtime-neutral contracts, schemas, and values |
| `package.json`, `tsconfig.json` | Dependencies and TypeScript configuration |
| `OVERVIEW.md` | Optional author-maintained listing page |

At least one runtime entry is required. Each entry accepts `.ts` or `.tsx`, default-exports a contribution function, and returns cleanup. Cleanup can be asynchronous. This project registers `deployments.list` at startup, snapshots the operator's `PASEO_ORBI_CONFIG` once, and disposes read ports on teardown. Only `smol-toml` is a runtime dependency; host libraries remain dev dependencies. The manifest's Git build runs `npm ci --omit=dev --ignore-scripts` against the committed lock.

Do not place other code modules in the root. Client code cannot import server code or Node modules. Server code cannot import client code or React. Shared code cannot import either runtime's modules or types. These restrictions include transitive imports.

Import shared helpers from `@getpaseo/plugin`, client APIs from `@getpaseo/plugin/client`, and server APIs from `@getpaseo/plugin/server`. Host UI belongs to `@getpaseo/plugin/client/ui`. Do not import the private `/client/host` module.

Paseo supplies the supported host libraries at runtime. Keep them in development dependencies for local typechecking. The reference lists the allowed modules. An arbitrary client dependency is not automatically available.

Source: [project files and runtime modules](https://paseo.sh/docs/plugins/reference.md#project-files).

## Contribution map

| Need | API | Relevance to this project |
| --- | --- | --- |
| Full-screen dashboard | `addScreen` | Implemented for Fleet, Issues, Runs, and Blockers |
| Sidebar entry | `addSidebarHeaderItem`, `addSidebarFooterItem` | Open the dashboard through `SidebarRow` |
| Workspace tab | `addWorkspacePanel` | Candidate for repository-specific diagnostics |
| Agent tab | `addAgentPanel` | Only when a corresponding Paseo agent exists |
| Command Center action | `addCommandCenterItem` | Open a screen or panel |
| Settings UI | `addSettingsScreen` | Possible deployment configuration surface |
| Typed backend request | `defineRpc`, `server.handle`, `useRpc` | Read Orbi diagnostics and GitHub data |
| Live backend events | `defineSubscription`, `server.handle`, `useSubscription` | Possible log tail or watcher, subject to version support |
| Normal Paseo operations | `usePaseo()`, handler `{ paseo }` | Use the existing SDK rather than duplicate RPCs |
| Lifecycle hooks | `server.addHook` | Available, but not required for the proposed read-only dashboard |

Other surfaces include file panels, slash commands, composer pills, attachment sources, timeline renderers, themes, sidebar views, and provider plugins. Their contracts are in the [full reference](https://paseo.sh/docs/plugins/reference.md). They are not requirements for v0.1.

Paseo owns a screen's route, header, host picker, error boundary, and query client. The plugin owns its body. Workspace panels use `locations` to select workspace tabs, the Explorer, or both.

## Requests, settings, and live data

### RPCs

Define each RPC contract in `shared/` with Zod input and output schemas. Register its handler with `server.handle` in the server entry. Call it with `useRpc` from client code.

The current contract parses input once in the plugin process and output once on the client. Schema transforms run at the receiving side. Do not assume both schemas run on both sides.

Use TanStack Query for request state and caching. Keep vendor credentials, filesystem access, and process execution in server handlers. Use the normal Paseo SDK for Paseo operations.

The bootstrap uses synchronous, JSON-only, transform-free Zod contracts. `deployments.list({})` returns `ConfigRepository.catalog()`'s safe projection, never authorized paths or trusted publisher identities. Missing authorization is unconfigured; malformed/global identity errors reject the whole catalog; path/config/source failures retain a rejected entry alongside usable entries. Only usable IDs resolve server-side. Fleet adds `fleet.read({deploymentId})` with a shared `Observation<FleetSnapshot>` contract; concrete timer/service and health reads remain behind the bounded ports. A deployment entry may add one optional `workspaceShortcut: { directory, name }` descriptor; `workspace.shortcut({deploymentId})` (the pinned SDK admits only lowercase RPC names) returns only `{deploymentId, state, observedAt, problem}` for that configured leaf, with presence/type states and no target field. `server/workspace-shortcut.ts` acquires `/` and each configured component with held Linux directory descriptors through `/proc/self/fd` (`O_RDONLY|O_DIRECTORY|O_NOFOLLOW`), requires genuine procfs and fd-route identity, and observes only the designated leaf with `lstat` relative to the held parent: no `readlink`, leaf open, target read/compare, `realpath`, enumeration or write, one in-flight inspection under a 1000 ms budget with a retained capacity hold after a timeout. A malformed descriptor only disables the shortcut with a `config: shortcut_invalid` diagnostic. `services.inventory({})` is the separate host-scoped read. `services.control({deploymentId, slot, action})` is the only mutation contract: it accepts an approved deployment, a slot inside that deployment's approved bound and an approved `start|stop|restart` action, never a unit, argv, path or free-form text, and it returns a bounded outcome (`pending|succeeded|failed|unknown|denied`) with the re-read slot state. Its authorization is an explicit operator grant in the startup configuration, not a client identity. No editable settings, arbitrary path RPC or subscriptions are implemented.

Source: [backend behavior](https://paseo.sh/docs/plugins/reference.md#add-plugin-specific-backend-behavior).

### Subscriptions

Subscriptions deliver typed events while a client listens. Each subscriber runs its own server handler. They do not replay missed events. Reconnection starts a new subscription.

Release watchers when the handler's abort signal fires. A synchronous handler that returns nothing remains open. A returned promise that resolves closes the subscription. Await `push` in a producer loop to pace delivery.

Older hosts can reject subscriptions. The current reference does not give a numeric introducing release in this section. Verify support before selecting this transport.

Source: [subscriptions](https://paseo.sh/docs/plugins/reference.md#subscriptions).

### Settings and cached records

`defineSettings`, `server.registerSettings`, and `useSettings` provide typed persistence. Host settings are shared by authorized clients. Device settings hold local preferences. Handle loading, invalid data, errors, and revision conflicts explicitly.

Host settings are ordinary JSON, not a credential vault. Do not store GitHub tokens there as though they were protected secrets.

Read existing workspace and agent data with `useWorkspace(id, selector)` and `useAgent(id, selector)`. Select only needed fields. Both hooks return `null` when a record is unavailable. Do not add an RPC merely to discover the current workspace or agent.

Sources: [settings](https://paseo.sh/docs/plugins/reference.md#settings-screens), [panels](https://paseo.sh/docs/plugins/reference.md#workspace-panels).

## Hosts, lifecycle, and mobile UI

An installation belongs to a daemon. When a plugin exists on several hosts, Paseo can show one sidebar item with a host picker. The selected host supplies its bundle, SDK, RPC transport, and query cache. An offline host does not silently fall through to another host.

`usePaseo()` borrows the selected host's existing connection. Do not open a separate connection inside a surface. The current API also supports explicit cross-host access. App-known hosts and daemon-saved host connections are distinct APIs. This is not automatic Orbi fleet discovery.

The Shell gates every deep link on the catalog discriminant, not RPC success. Unconfigured/global-invalid catalogs show the same setup/repair panel and one disabled/busy-aware catalog Refresh, without feature navigation, selectors or feature RPCs. Setup requires an authorized JSON file through startup `PASEO_ORBI_CONFIG` and an explicit operator-authorized plugin reload; Refresh cannot configure or reload. Catalog transport loading/unavailable/stale is distinct from configuration state and never implies healthy telemetry. Configured-empty and rejected-only catalogs remain honest no-deployment/diagnostic states. Feature mounts are keyed by host, deployment and repository to reset local page/detail selection.

Release timers, subscriptions, sockets, and watchers in cleanup. The common observation hook keys by selected host, deployment and selector, polls summary surfaces every 30 seconds only while foreground and connected (Runs detail disables polling and loads on selection/manual Refresh), prevents overlapping refreshes, and marks data stale after 60 seconds without success. Failed refreshes immediately retain old data as stale. Cancelled generations cannot publish into replacement host/deployment selections. All five routes use one Shell and catalog query/outer scroll owner; Fleet is a body retaining per-deployment telemetry queries. The five shell screens receive `client.openScreen` through their entry wrappers: `PluginScreenProps` itself has no `openScreen`. A temporary disconnect can preserve mounted client surfaces and caches. Reload, removal, changed bundles, or connection replacement can dispose them. Show stale or unavailable data instead of presenting it as current.

For UI:

- Use React Native primitives such as `View`, `Text`, `Pressable`, and `ScrollView`.
- Use `onPress`, not DOM event handlers.
- Set text and background colors from `theme.colors`.
- Use `layout.compact` for narrow layouts.
- Keep browser globals out of components. A browser-specific helper belongs in `client/web.ts`, with a platform check and native fallback.
- Check light and dark themes, desktop width, compact layout, loading, empty results, errors, and disconnected hosts.

Sources: [hosts and lifecycle](https://paseo.sh/docs/plugins/reference.md#hosts-and-lifecycle), [cross-platform rules](https://paseo.sh/docs/plugins/reference.md#cross-platform-rules).

## Compatibility cautions

Do not copy an older example without checking the current contract. The table describes the upstream documentation review, not permission to adopt newer APIs in this pinned bootstrap. Existing readers retain the [startup source checks](operator-guide.md#setup) during migration. New integrations use public contracts, not engine fingerprints or private files. Do not import engine source or inspect env/provider/Git/lock files.

Use `ReadPorts.orbi.run` for an authorized deployment only: `orbi status --json [--issue N]`, `orbi explain N --json` or `orbi config --json`. No bare tick, `doctor`, other subcommand or extra flags. The [runner limits](operator-guide.md#read-only-orbi-commands) and [document contracts](../ORBI-API.md) apply. Issues and Blockers use `issues.explain` (v3). Share identical requests; cache status for 30 seconds only polling while visible, request explain on issue selection or Refresh, and cache config for five minutes on detail open or Refresh. A rate limit pauses that deployment for 60 seconds unless manually refreshed.

Declare supported versions per document. On failure keep only timestamped stale evidence for that feature and its named problem; host systemd inventory never depends on Orbi commands. Project only documented fields over RPC, without PIDs or local paths (path settings become set/unset). Monitoring writes no files, Orbi state, GitHub data or labels.

| Area | Current documented behavior |
| --- | --- |
| Manifest requirements | Missing `requirements.paseo` means `<0.8.0`. Set an explicit supported range. Both daemon and app check compatibility, but a declared range only admits a version to load; it does not qualify it. |
| Prereleases | Paseo also compares the stable core version. A prerelease minimum does not necessarily exclude earlier prereleases of that core. |
| Manifest display metadata | `name`, `icon`, and `media` require Paseo 0.11.0 or later. |
| Panel API | Unified panel props, `addAgentPanel`, and `useTabState` require 0.13.0 or later. Agent IDs are in `params.agentId`. Older `context` and flat `agentId` forms are deprecated. |
| Hooks | `server.addHook` is available from 0.14. Hooks use names such as `agent.open.before` and require async handlers. Do not use the older `server.on` / `server.before` examples as the current contract. |
| Background fields | Agent snapshot `background` and `backgroundWork` require 0.16.0 or later. |
| Runtime translations | The reference explicitly marks these APIs unreleased. Do not infer release support from their presence in the docs. |
| Registry overview | `OVERVIEW.md` is optional in the current publishing guide. A reviewer can create the listing from the README and verified behavior. |

Sources: [requirements](https://paseo.sh/docs/plugins/reference.md#requirements), [panels](https://paseo.sh/docs/plugins/reference.md#workspace-panels), [hooks](https://paseo.sh/docs/plugins/hooks.md), [publishing](https://paseo.sh/docs/plugins/publishing.md).

## Development and diagnostics

### Checks in this repository

On Node 22.19.0:

```sh
npm ci --ignore-scripts
npm run typecheck
npm test -- tests/integration.test.tsx
npm test -- tests/foundation.test.ts
npm test -- tests/issues.test.tsx
npm test -- tests/fleet.test.tsx
npm test -- tests/runs.test.tsx
npm test -- tests/blockers.test.tsx
npm run test:boundaries
npm test
npm pack --dry-run --ignore-scripts
```

CI (`.github/workflows/ci.yml`) runs the same checks with bounded command timeouts. Run typecheck **before** the integration/full tests. `artifact_contract` uses `git ls-files` and candidate worktree bytes (stage new files first), creates its own temporary candidate tree, and runs `npm ci --omit=dev --ignore-scripts` there with an isolated npm cache/config. It verifies the installed TOML parser and removes only its temporary tree in `finally`; it never strips dev dependencies from the development checkout. This preparation needs npm registry access; the four-view journey itself uses no live network/process services. CI records preparation output.

`tests/integration.test.tsx::four_views_read_only_journey` composes actual server/client registrations, validation, feature adapters and QueryClient against both pinned source fixtures and two authorized repositories. It covers concurrent attributed runs, closed retained history, partial/stale sources, malformed metadata, deployment/host switching and teardown; compares filesystem content/metadata before/after (excluding atime); and rejects secret canaries on the RPC boundary. Changed fingerprints fail before telemetry. The boundary guard inspects transitive imports, fixed RPC names and bounded process/file capabilities, not just DOM syntax.

Committed UI tests use mocked host/RN primitives, a real isolated QueryClient, and react-test-renderer in Node, not a live daemon. Fleet tests also exercise real ConfigRepository/ReadPorts against inert process and health fixtures, asserting exact argv/filesystem access. A separate Playwright check rendered the real Fleet component with React Native Web and fixture RPC transport, checked navigation, refresh failure, 60-second staleness and browser errors, and captured wide/compact light/dark screenshots. This does not qualify an installed Paseo host or live systemd data. The test host supplies React Native's minimal `window` global so QueryClient polling is not silently disabled as SSR; no DOM library is enabled. Vite is overridden to 7.3.8 because unconstrained newer optional devtools peers caused npm 10's dependency resolver to crash with the requested Vitest version. The requested direct dependency versions remain pinned and the lock is synchronized. The install audit reports four development-tree advisories (one low, two moderate, one high), including explicitly pinned Vitest/Zod; no development server is started by these checks. Do not run `npm audit fix --force` to change those pins implicitly.

The tracked Git artifact must include manifest, both entries, all imported client/server/shared modules, `server/compatibility.ts` fingerprint data, OVERVIEW, package manifest and synchronized lock. `npm pack --dry-run --ignore-scripts` is only a file-list inspection aid. npm intentionally excludes `package-lock.json` from packs; it must instead be committed for Git preparation. This is Git-only delivery: no shrinkwrap, npm publication or registry submission.

### Upstream workflow examples

The following are upstream workflow examples. No installation or daemon changes were performed for this delivery.

Create a separate plugin project on the daemon machine:

```bash
paseo plugin init /absolute/path/to/my-plugin
cd /absolute/path/to/my-plugin
npm install
npm run typecheck
```

Before installation, inspect the target daemon's root `pluginsEnabled` configuration. If it is false or absent, an automated tool must obtain explicit permission before enabling it. Plugins are trusted, unsandboxed code. Server code and preparation commands can access the daemon user's files, processes, credentials, and network. Client code runs inside the app.

Once installation is authorized and plugins are enabled:

```bash
paseo plugin install /absolute/path/to/my-plugin
paseo plugin ls
paseo plugin logs my-plugin
```

For source changes:

```bash
npm run typecheck
paseo plugin reload my-plugin
paseo plugin ls
paseo plugin logs my-plugin
```

Require `running` with no error, then exercise the contribution in the intended client. Typechecking alone does not prove that the plugin runs.

Use `paseo --host <url> plugin ...` for another daemon. Directory paths must exist on that daemon. The CLI does not upload local source files.

A failed reload remains failed. Fix the source and reload again. A failed install/update candidate preserves the previous installed revision. Do not confuse these recovery behaviors. Source changes need plugin reload, not a daemon restart.

`paseo plugin logs` returns a snapshot, not a live tail. The current limit is 500 entries and 256 KiB per plugin, with 16 KiB per line. Reload and crashes retain the tail. Removal or daemon restart clears it. Client output stays in the app. Never log secrets.

Sources: [quickstart](https://paseo.sh/docs/plugins.md), [CLI](https://paseo.sh/docs/plugins/reference.md#cli-reference), [logs](https://paseo.sh/docs/plugins/reference.md#debug-backend-output).

## Install in Paseo

**Prerequisite:** these steps require operator authorization. The plugin implements five telemetry/evidence views, but has not been installed or qualified on a live host. An ordinary Git install selects the repository's current default HEAD (`main`) at install time, not a GitHub Release, and no `main` commit is claimed to have passed live qualification. The [operator guide installation procedure](operator-guide.md#authorized-installation-not-performed-here) owns the ordinary Git install and the historical offline-tested revision, and its [setup section](operator-guide.md#setup) owns the startup JSON example. `PASEO_ORBI_CONFIG` must already be visible to the daemon/plugin at startup; a CLI-shell export cannot change an existing daemon's environment. Authorization/TOML/profile changes require an explicitly authorized plugin reload, not Refresh.

### Install through the app

1. Connect to the daemon that will read the Orbi deployments.
2. Open **Settings → Plugins** on that host.
3. Review the trust warning in the development section. Enable **Enable plugins** only if you accept that access.
4. Enter a source in **Plugin source**:
   - A local development directory: `/absolute/path/to/paseo-orbi`. It must exist on the daemon machine.
   - The direct Git source: `git:TrebuchetDynamics/paseo-orbi`. This installs the current default HEAD at install time, not a GitHub Release.
   - A published registry ID, once approved. Use the exact ID shown on its listing.
5. Select **Install plugin**.
6. Confirm that the installed row reports `running` with no error.
7. Open the contributed screen or workspace panel on the same host. Test its read-only data request and error state.

The installed row provides an enable switch and a menu for settings, logs, reload, and removal. If the app requests a host update, update that host before installation. A compatible daemon does not guarantee a compatible app.

### Install through the CLI

For a local development checkout, run the typecheck and installation commands in [Development and diagnostics](#development-and-diagnostics).

Direct Git installation does not require registry approval. Omit `--ref` to install the repository's current default HEAD (`main`) at install time; this ordinary install does not install a GitHub Release:

```bash
paseo plugin add git:TrebuchetDynamics/paseo-orbi
paseo plugin ls
paseo plugin logs paseo-orbi
```

The manifest ID is `paseo-orbi`; use the actual installation ID if overridden. An existing Git installation stays at its installed revision until the operator reviews and applies `paseo plugin update paseo-orbi`. That update checks the current default HEAD, shows the current and proposed revision and asks for approval; declining or a failed update keeps the installed content.

To reproduce a specific revision deliberately, `--ref` accepts a branch, tag or commit for that installation only:

```bash
paseo plugin add git:TrebuchetDynamics/paseo-orbi --ref <commit-sha>
paseo plugin ls
```

That selector is not needed for a fresh install and is not a permanent update pin: later ordinary updates follow the default HEAD.

For a remote daemon, place the global host option before the command:

```bash
paseo --host <url> plugin add git:TrebuchetDynamics/paseo-orbi
paseo --host <url> plugin ls
```

Installation fetches and prepares the source on that daemon. It does not install a separate copy on each phone or desktop client.

### Enable plugins through configuration

Prefer the app switch for manual setup. For file-based setup, inspect the target daemon's `config.json` and preserve its other fields. After explicit approval, set the root `pluginsEnabled` field to `true` and apply it:

```bash
paseo reload --json
paseo plugin ls
```

For a remote daemon, edit that daemon's file and use `paseo --host <url> reload --json`. Do not change local configuration to enable a remote daemon. This switch affects all configured plugins whose own enabled state permits them to run. No daemon restart is required.

Source: [install and try it](https://paseo.sh/docs/plugins.md#install-and-try-it).

## Register workspace integration

Installation, UI registration, and public registry publication are separate operations.

- **Daemon installation:** makes the plugin available to clients connected to that daemon. There is no separate per-project installation step.
- **UI registration:** the plugin's client entry calls `addScreen`, sidebar registration methods, or `addWorkspacePanel` to expose its interface.
- **Workspace context:** a registered workspace panel receives `workspaceId`. Use `useWorkspace(workspaceId, selector)` to read that workspace's identity and directory.
- **Public registry publication:** makes an approved artifact discoverable and installable by registry ID. It does not install the plugin on your daemon.

For `paseo-orbi`, only the operator-owned startup authorization described in the [operator guide](operator-guide.md#setup) grants deployment access. Installing the plugin does not discover or authorize repositories, or automatically map workspaces. There is no project-registration command or editable deployment settings screen.

Sources: [workspace panels](https://paseo.sh/docs/plugins/reference.md#workspace-panels), [hosts and lifecycle](https://paseo.sh/docs/plugins/reference.md#hosts-and-lifecycle).

## Distribution

- Bare `owner/slug` resolves a registry listing. Use `git:owner/repository` or `github:owner/repository` for direct Git installation.
- Local directories, Git sources, and npm packages are supported. `install` and `add` are aliases.
- Registry installations use reviewed pins. Direct Git/npm installation selectors choose initial content, not future update limits.
- Ordinary direct Git updates follow default HEAD. Ordinary npm updates check `latest`. `--check` previews an update.
- Include the manifest, runtime entries, all imported modules, and declared assets in the distributed artifact.
- Runtime dependency trees need locked inputs for registry review. npm packages with installed runtime dependencies need a published `npm-shrinkwrap.json`.
- Git preparation that installs dependencies should use a synchronized lockfile. Manifest `build` contains argv arrays, not shell strings. This repository is Git-only: tracked `package-lock.json` is consumed by `npm ci --omit=dev --ignore-scripts`; only `smol-toml` is installed, with lifecycle scripts disabled. The tracked candidate check includes manifest, entries, imported modules, fingerprint data, OVERVIEW and synchronized package/lock. npm pack intentionally omits the lock and is only an inspection aid; do not add shrinkwrap for this Git delivery.
- A visual registry listing needs an image of the current interface. Use sample data and remove private details.
- Keep installation commands in the README. An author-supplied `OVERVIEW.md` explains behavior, setup, permissions, data flow, and limitations without plugin installation commands.

Source: [publishing guide](https://paseo.sh/docs/plugins/publishing.md). No package or registry listing was published as part of this work.

### Submit to the public Paseo registry

Use this procedure after the plugin works. A public GitHub repository alone is not a registry listing. The Git route below fits this repository and does not require npm publication.

1. Prepare an implemented revision in `TrebuchetDynamics/paseo-orbi`. Include `paseo-plugin.json`, runtime entries, imported modules, declared assets, and any required dependency locks.
2. Set the manifest's `description` and supported `requirements.paseo` range. Check both the target daemon and app versions.
3. Write installation and development instructions in `README.md`. Optionally add `OVERVIEW.md` beside the manifest to maintain the listing text yourself. Otherwise, the reviewer can create it from the README and verified behavior.
4. Provide at least one image of the working interface. Use sample data without private repository details. An icon alone is not sufficient for a visual plugin. Declare images in manifest `media`, or supply suitable public image URLs in the submission.
5. Run `npm run typecheck`. Push the intended revision through the repository's delivery process. Install that exact Git commit on a test daemon, require `running`, and exercise its contributions. Record the tested revision and limitations.
6. Open the [Paseo plugin submission form](https://github.com/getpaseo/plugins/issues/new?template=submit-plugin.yml). Use the form so the submission label starts intake.
7. Use the plugin name as the title. Enter `https://github.com/TrebuchetDynamics/paseo-orbi` in **Source**, and specify the tested commit in the submission. Select the applicable categories and include interface-image URLs when needed.
8. Follow the review PR opened by the bot. Reply there with corrected revisions or requested image URLs. Do not treat an intake issue or automated validation pass as publication approval.
9. After approval and publication, copy the exact registry ID from the listing and test registry installation:

   ```bash
   paseo plugin add owner/slug
   paseo plugin ls
   ```

   Replace `owner/slug` with the published ID. Do not assume a listing ID exists before approval.

The reviewer inspects the artifact and dependencies without running plugin code, completes the listing, and records the approved commit or version. The [registry review policy](https://github.com/getpaseo/plugins/blob/main/REVIEW.md) applies even when automated checks pass. Author-side runtime tests remain necessary.

For later Git releases, submit the desired revision manually for review. Existing registry installations use approved pins. npm releases receive automatic update PRs, but that does not make direct npm installation equivalent to registry installation.

An npm submission is an alternative, not a prerequisite. Follow the [npm publication steps](https://paseo.sh/docs/plugins/publishing.md#publish-on-npm), inspect `npm pack --dry-run --ignore-scripts`, and test the exact published version before submitting its public package name or page. Registry IDs and local directories are not valid submission sources.

No installation, registry submission, npm publication, or release was performed while writing this guide.

Source: [plugin registry](https://paseo.sh/docs/plugins/publishing.md#plugin-registry).

## Upstream examples

These are reference candidates, not audited dependencies. Names and paths were checked at the pinned revision. Inspect their source before reuse.

| Example | What to inspect |
| --- | --- |
| [local-plugin](https://github.com/getpaseo/paseo/tree/6e2fee462f148fe1aa158976da4435c753cc814a/plugin-examples/local-plugin) | Basic plugin structure |
| [settings](https://github.com/getpaseo/paseo/tree/6e2fee462f148fe1aa158976da4435c753cc814a/plugin-examples/settings) | Typed settings and drafts |
| [hosts](https://github.com/getpaseo/paseo/tree/6e2fee462f148fe1aa158976da4435c753cc814a/plugin-examples/hosts) | Explicit host selection |
| [diff-watch](https://github.com/getpaseo/paseo/tree/6e2fee462f148fe1aa158976da4435c753cc814a/plugin-examples/diff-watch) | Subscription lifetime and watchers |
| [linear](https://github.com/getpaseo/paseo/tree/6e2fee462f148fe1aa158976da4435c753cc814a/plugin-examples/linear) | External issue integration and attachments |
| [lifecycle-logger](https://github.com/getpaseo/paseo/tree/6e2fee462f148fe1aa158976da4435c753cc814a/plugin-examples/lifecycle-logger) | Current hook registration |

## Application to paseo-orbi

The assembled v0.1 implements screen/sidebar registration, safe deployment discovery, bounded ports and the common observation contract. Issues adds the GitHub collector and trusted report reader; Fleet adds read-only deployment telemetry; Runs adds attributed run observation; Blockers explains trusted failures and stat-only evidence. The offline integration journey composes all of them against both source-profile fixtures and two repositories, including complete/partial/stale state, malformed reports, retained history, host/deployment changes, canary suppression, unchanged files and teardown. It does not replace the adapters with canned successful RPCs:

1. Keep screen IDs `fleet`, `issues`, `runs`, `blockers` and their deployment params, add the host-scoped `services` screen, and expose one **Orbi** SidebarRow active on all five routes and opening `fleet`. Compact Pressable navigation labels route **Work · Services · Runs** with selected accessibility state; Issues and Blockers stay reachable from issue rows, run links and deep links. Keep authorized deployment params when switching views. A confirmed unconfigured landing navigates once from `fleet` to `services`; an explicit Work navigation carries `surface=work`. The one shared setup notice names the route's capability ("Link a repository to see its runs." on Runs, the GitHub-issues copy elsewhere), every route drops the redundant selected-host line, and the fallback repository selector renders only where an available entry or a valid `deploymentId` deep link makes a selection possible. Services lists every observed group failures first with no accordion, and the selected group opens a host-scoped diagnostic view that resolves the group again from this host's evidence.
2. Keep Orbi and GitHub reads behind narrow, typed server RPCs. Issues implements transform-free `issues.list({deploymentId,page})` and on-demand `issues.get({deploymentId,issue})`; only validated projections cross the boundary. Do not expose arbitrary command strings, raw bodies/comments or unrestricted file paths. Server consumers reuse `GitHubReader.listIssueScope`, `readIssueReports` and `getPullRequestEvidence` rather than creating another report parser.
3. Use explicitly configured deployments. Issues, Runs and Blockers select only safe `deployments.list` entries and preserve rejected-entry diagnostics. Validate exact repository/PR identity, allowed paths, response size, timeouts, and sensitive output before displaying diagnostics. GitHub credentials stay in the daemon user's existing gh context: no token extraction, plugin auth settings or `.orbi/env` sourcing. Trusted publication requires the operator-configured publisher login, never authorAssociation or marker shape alone.
4. Show source identity, last refresh, partial failures, and stale results. Runs keys by deployment + configured repository + exact issue + eight-hex run ID, uses only last-complete GitHub lifecycle membership and trusted report selection, and separates explicit issue history from active rows. Retained worktrees cannot create active membership; branch/SHA/activity observations do not prove liveness. Summary polling is 30 seconds, event/PR detail is selection/manual-only with observation time. Missing identity, malformed activity, journal gaps and unavailable/pending/stale-head checks never become idle or test success. Issues displays lifecycle label evidence/conflicts, report comment attribution, unknown dependencies and numbered pagination. Complete open-scope/comment reads use 100-record pages, ten-page/60-second limits and retain previous complete evidence stale on failure; partial collections never establish current membership/run. Cache/coalescing and the installation-wide Retry-After/reset/fallback gate also apply to manual refresh. Reading one repository must not hide another repository's failure. Labels/receipts report merges; only exact-repo PR `merged_at` verifies them.
5. Keep monitoring read-only. Do not change execution state, permissions, worktrees or merge state, and never invent a timer/unit command. The only mutation is the operator-granted `services.control` contract: an approved deployment, a slot inside its approved bound and an approved `start|stop|restart` action, executed as the operator's own bound lifecycle argv with no shell, no retry, per-deployment serialization and a re-observed outcome. Blockers has no recovery execution interface: reported action/retry safety never authorizes recovery, which stays Orbi/operator-owned.
6. Do not treat an external Orbi Pi session as a Paseo agent. Log observation does not prove interactive attachment or steering support. Runs projects only session ID, activity time/kind and strict scoped lifecycle events; it exposes no raw prompts, reasoning, arguments, targets, tool output or journal/test logs. No token streaming, terminal embedding or one-second update promise. Runs consumes Issues' trusted PR identity without reparsing receipts/scenes; only explicit observed-head checks can qualify that head. See [Runs and log privacy](operator-guide.md#runs-and-log-privacy) for bounded discovery/header/tail/record/journal limits and failure repair. Blockers reads no artifact contents, offers no artifact download and cannot attach to a session.

Fleet satisfies items 2–5 through a narrow `fleet.read` RPC: server-authorized concrete instance names, an explicit systemd property list, validated pinned health schema, safe projection, per-deployment observations and unit-local problems. Rejected catalog entries render diagnostics without telemetry reads. Capacity is configured, occupancy and active delivery counts are unknown, and active-work navigation opens Issues with the deployment ID. No all-fleet scheduler or service control is introduced. See [Overview (Fleet) behavior and repairs](operator-guide.md#fleet).

Services is host-first (issues #30/#90) and consumes the opt-in, host-scoped `services.inventory({})` snapshot with the host-qualified client key `['paseo-orbi', hostId, 'host', 'services.inventory']`, only while the Services or Work screen is mounted. `client/host-overview.tsx` sorts unit families failed/attention, running, scheduled, then other/not loaded with a stable label tie-break and renders text facts rather than colour alone: only observed service instances with `ActiveState=active`/`SubState=running` count as running; an active/waiting timer with no running service is scheduled; a template or installed name is installed and never a running service; each row shows every supported fact without an expansion control. Selecting **Details** mounts the host-scoped detail view, which resolves the selected label again from this host's current evidence (an unknown label publishes no raw data), then leads with the safe display name, the failed-first per-slot runtime summaries, freshness and one short association note, suppresses the shared repository notice and Setup guide, and reveals the slot explanation, the full association context and raw unit-file state only through its **View diagnostics** disclosure; it also offers, for a uniquely matched available deployment the operator granted controls on, the **Actions** control (Start/Stop/Restart for each observed slot inside the approved bound) whose confirmation names the selected host, repository, exact target and effect; unlinked, ambiguous, incompatible and ungranted rows offer none. **Back to services** restores the list position. Association stays display-only: **View repository** exists only when a family prefix is the unique exact match of an available deployment in the current authorized catalog (it opens Issues with that deployment selected and keeps Runs/Blockers selected), while unsupported-profile, ambiguous and discovery-only families get an explanation and never a disabled action. Missing, invalid or rejected catalogs still block every privileged read and never hide opted-in host inventory. Configured deployments remain listed when unobserved, and `fleet.read` loads only the selected or expanded deployment instead of every repository. Offline/background disables Refresh with zero reads and reports current activity unknown while retaining this host's last successful observation only. The component fixtures cover two hosts sharing a family label and slot, cancelled-generation isolation, diagnostic-view selection/reset, invalid-service resolution and distinct copy for off/complete-empty/partial/unavailable/offline. Actual narrow/wide wrapping, theme contrast and real keyboard focus remain the installed visual inspection owned by #32.

Runs' compact React Native screen uses theme colors, wraps long SHA/URL evidence, retains rejected catalog diagnostics, and discards late detail results after host/issue selection changes or unmount. Fake-time tests assert no remaining owned timers/listeners; real read-port disposal reaps children. A Playwright fixture preview at 1920×1080, 768×1024 and 375×667 covered selected run details, exact issue history, pending checks, auth failure/repair and Refresh with zero browser errors/overflow. Screenshots stay in the excluded run directory. No installed app or native-device qualification is claimed.

Fleet's committed tests cover partial/missing/corrupt sources, successful inactive services, exact bounded reads, stale timestamps, theme colors and compact props; two-slot fixtures reorder worker and timer units to prove each summary pairs only its own worker, timer and reported trigger, with failed/unknown/not-found facts kept apart and no added read on host switches. A separate Playwright flow rendered the real component via React Native Web with fixture RPCs at 1920×1080, 768×1024 and 375×667: cards survived source/refresh failures, active-work navigation selected the deployment in Issues, stale data retained timestamps after 60 seconds, text switched theme and compact content did not overflow horizontally. Browser errors were checked; screenshots remain run artifacts, not evidence of a live Paseo installation or native-device qualification.

Blockers satisfies items 3–6 with `blockers.list({deploymentId,page})` and `blockers.read({deploymentId,issue})`, independently of Runs. It reuses `GitHubReader.listIssueScope`, `readIssueReports` and current issue facts, not Runs internals or another comment parser. Only complete open membership can establish an empty scope. Pages of 20 candidates distinguish manual attention, automatic fix/review pending, maintainer merge wait and GitHub terminal; one labelled count per class above the rows describes only this observed page (never a repository total), and rows render in that priority with the observed page order inside a class. Partial/stale results retain evidence, timestamps and incomplete/retained-membership wording, and cancelled selections cannot publish late responses. Formal schema-1 reason/action/retry metadata is explained with plugin-owned text and report source links, without diagnostic prose fallback. Base-CI waiting/resuming/merged/stale are reported separately, never inferred delivery success.

Only exact attributed scenes permit bounded metadata checks for the derived worktree directory and four fixed `.orbi` artifacts; symlinks, mismatches and missing scenes never permit alternate-root scans. Presence/size/time cross the RPC, never contents or absolute paths. Both profile-supported retention settings are validated as inert startup values: 72-hour default on both, strict boolean `keep_failed_worktrees` default true only on the installed profile. Release cleanup can delete terminally failed scenes; neither configuration nor 72 hours promises retention/reclamation of an open blocked scene. See [Blockers and recovery limits](operator-guide.md#blockers-and-recovery-limits).

Offline Blockers tests cover every closed reason/action, invalid/unknown/missing metadata, wait/base-CI states, both retention profiles, metadata-only reads, escaping/missing/unreadable scenes, rejected entries, partial/stale/empty scopes, a mixed-class attention summary with stable row ordering, incomplete and empty-complete pages, selection cancellation and theme/compact props. A separate Playwright preview exercised the registered screen and typed RPCs with the real shared reader/ports and bounded fake-gh GETs at 1920×1080, 768×1024 and 375×667, checking stat metadata, auth failure/repair/Refresh, complete-empty scope, no executable recovery control, browser errors and horizontal overflow. Screenshots remain excluded run artifacts. No installation, live failed delivery or recovery was required or attempted.

Still to verify through separately authorized live work (not performed here):

- Test-daemon installation of the exact tested commit; inspect `pluginsEnabled` and obtain explicit consent if absent/false; require `running`. No offline result grants installation or enablement approval.
- Selected-host live RPC success/failure for all five views; wide/compact and light/dark physical clients; authorized reload cleanup. No real-client screenshots or approvals are supplied by these offline checks.
- Services' real narrow/wide composition, theme contrast and keyboard focus/return are owned by #32's installed visual inspection; the component fixtures only prove declarative roles, labels and states.
- The three public document commands are the entire Orbi allowlist. Git commands and diagnostic execution remain excluded.
- Real-host setup using the explicit startup authorization; no automatic deployment discovery.
- Live GitHub authentication/rate behavior and installed-app issue/PR mapping. Offline Issues fixtures now exercise typed auth failures, backoff, complete pagination, metadata trust, merge identity conflicts, and UI failure/repair.
- Live Pi log formats, retention, redaction, and session identity. Runs' synthetic header/tail/increment/rotation/privacy tests are offline evidence, not live-format qualification.
- Installed Paseo daemon/app rows for the declared `>0.15.0` admission — 0.15.1, 0.15.4, 0.16.0-beta.2 and 0.16.0 — remain NOT_RUN (#23), and whether polling is sufficient before adding subscriptions.

The feature and assembled integration fixtures validate the two approved source subsets and the read boundary offline. An altered supported source file is rejected before any telemetry port call; unknown source builds remain unsupported. The exact SDK baseline is [1c00b365c9e0b74c1580eba33d905d693125ae21](https://github.com/getpaseo/paseo/tree/1c00b365c9e0b74c1580eba33d905d693125ae21); deployed docs above may describe newer APIs and are not live compatibility evidence. Browser fixture checks do not qualify live Orbi behavior or native mobile use. Future features may share entry registration files; parallel changes must be reconciled rather than claimed conflict-free. This delivery does not install a plugin.

## Reproducible installed qualification

See [qualification](testing/qualification.md) for the pinned 0.15.4 bundled web app/daemon harness and browser-only TypeScript lane. Offline `test:e2e:unit`, `test:e2e:list` and `test:e2e:typecheck` do not install/enable plugins or launch Paseo. The installed journey is reserved for #12 after the execution owner reads and verifies explicit trusted-plugin consent. Screenshot generation/listing is not actual installed or visual-inspection evidence.

Lifecycle qualification must remove/dispose each owned installation, track detached ReadPorts children by PID/PGID/start identity, terminate only proven owned groups and confirm closed ports before deleting temporary trees. Browser contexts, HOME/XDG and caches are isolated; no existing user host is a fallback. Emulated narrow layouts and the browser's 42-case matrix do not prove native mobile behavior. #13 retains separate named desktop/iOS/Android target classes, access/consent and native pixel evidence; missing targets remain partial, not success. #7's unrun-live distinction and the privacy/read-only rules remain unchanged.
