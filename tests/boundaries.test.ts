import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { assertPluginCompatibility } from '@getpaseo/protocol/plugin-requirements';

const read = (path: string) => readFileSync(path, 'utf8');
const json = (path: string) => JSON.parse(read(path));
function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(directory, entry.name)) : [join(directory, entry.name)]);
}
const modules = ['index.client.tsx', 'index.server.ts', ...files('client'), ...files('server'), ...files('shared')];
function imports(file: string) {
  const result: string[] = [];
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
  function visit(node: ts.Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) result.push(node.moduleSpecifier.text);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === 'require')) {
      expect(node.arguments.length, `${file}: dynamic module path`).toBe(1);
      expect(ts.isStringLiteral(node.arguments[0]), `${file}: nonliteral module path`).toBe(true);
      if (ts.isStringLiteral(node.arguments[0])) result.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source); return result;
}

// Declared admission only: these rows report what the pinned 0.15.4 evaluator admits for the
// manifest's actual requirements.paseo. They do not guarantee that any installed daemon/app pair,
// or any future Paseo version, interoperates with this plugin.
const HISTORICAL_BOUNDED_RANGE = '>=0.15.4 <0.16.0'; // Pre-#61 shipped requirement, kept only as an independent negative control.
describe('declared_paseo_range_policy_admission', () => {
  const requirements = json('paseo-plugin.json').requirements;
  const rows: Array<[version: string, admitted: boolean]> = [
    ['0.14.9', false], ['0.15.0', false], ['0.15.0-beta.1', false],
    ['0.15.1', true], ['0.15.4', true], ['0.16.0-beta.2', true], ['0.16.0', true], ['0.17.0-beta.1', true], ['1.0.0', true],
  ];
  const evaluate = (version: string, runtime: 'daemon' | 'app') => () => assertPluginCompatibility({ id: 'paseo-orbi', requirements, version, runtime });
  it('declares exactly the accepted >0.15.0 requirement in the shipped manifest', () => {
    expect(requirements).toEqual({ paseo: '>0.15.0' });
  });
  it('admits and rejects the recorded versions for both runtimes through the real evaluator', () => {
    for (const runtime of ['daemon', 'app'] as const) for (const [version, admitted] of rows) {
      if (admitted) expect(evaluate(version, runtime), `${runtime} ${version}: admitted by ${requirements.paseo}`).not.toThrow();
      else expect(evaluate(version, runtime), `${runtime} ${version}: rejected by ${requirements.paseo}`).toThrow(`requires Paseo ${requirements.paseo}`);
    }
  });
  it('keeps the historical bounded range rejecting 0.16.0-beta.2 independently of the shipped manifest', () => {
    const historicalRequirements = { paseo: HISTORICAL_BOUNDED_RANGE };
    expect(historicalRequirements.paseo).not.toBe(requirements.paseo);
    for (const runtime of ['daemon', 'app'] as const) {
      expect(() => assertPluginCompatibility({ id: 'paseo-orbi', requirements: historicalRequirements, version: '0.16.0-beta.2', runtime }), `${runtime}: historical bounded range`).toThrow(`requires Paseo ${HISTORICAL_BOUNDED_RANGE}`);
    }
  });
});

// Row-by-row qualification record: declared admission is a policy check, and a row is only
// qualified by its own installed evidence for one exact committed candidate.
const OWNER_SELECTED_ROWS = ['0.15.1', '0.15.4', '0.16.0-beta.2', '0.16.0'];
const ROW_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;
const UNOBSERVED = 'not observed';
const UNPINNED = 'not pinned before an authorized run';
function documentedRows() {
  const guide = read('docs/testing/qualification.md');
  const start = guide.indexOf('## Paseo version compatibility rows');
  expect(start, 'qualification report records the compatibility rows').toBeGreaterThanOrEqual(0);
  const end = guide.indexOf('\n## ', start + 1);
  const section = guide.slice(start, end === -1 ? undefined : end);
  const rows = section.split('\n').flatMap(line => {
    const cells = line.split('|').map(cell => cell.trim().replaceAll('`', ''));
    return cells.length === 7 && ROW_VERSION.test(cells[1]) ? [{ identity: cells[2], observed: cells[3], sha: cells[4], status: cells[5], version: cells[1] }] : [];
  });
  return { section, rows };
}

describe('documented_paseo_qualification_rows', () => {
  it('records exactly the four owner-selected rows, each NOT_RUN with its locked runtime identity', () => {
    const { rows } = documentedRows();
    expect(rows.map(row => row.version)).toEqual(OWNER_SELECTED_ROWS);
    for (const row of rows) {
      expect(row.status, `${row.version}: installed evidence`).toBe('NOT_RUN');
      expect(row.identity, `${row.version}: required matching runtime identity`).toContain(`@getpaseo/cli ${row.version}`);
      expect(row.observed, `${row.version}: no observed versions without a run`).toBe(UNOBSERVED);
      expect(row.sha, `${row.version}: no source SHA without a run`).toBe(UNPINNED);
    }
  });
  it('refuses to claim a qualified row without recorded versions and a source SHA', () => {
    for (const row of documentedRows().rows) {
      expect(['PASS', 'FAIL', 'NOT_RUN'], `${row.version}: status vocabulary`).toContain(row.status);
      if (row.status === 'NOT_RUN') continue;
      expect(row.observed, `${row.version}: observed versions`).not.toBe(UNOBSERVED);
      expect(row.sha, `${row.version}: source SHA`).not.toBe(UNPINNED);
    }
  });
  it('keeps every shipped compatibility statement equal to the manifest requirement', () => {
    const requirements = json('paseo-plugin.json').requirements;
    for (const doc of ['README.md', 'OVERVIEW.md', 'docs/paseo-plugins.md', 'docs/operator-guide.md', 'docs/testing/qualification.md']) {
      expect(read(doc), `${doc}: states the shipped requirement`).toContain(`\`${requirements.paseo}\``);
      expect(read(doc), `${doc}: no historical bounded range`).not.toContain(HISTORICAL_BOUNDED_RANGE);
    }
  });
});

describe('package_and_registration boundaries', () => {
  it('keeps every transitive runtime and type import in its lane', () => {
    const lanes = (file: string) => file.startsWith('index.client') || file.startsWith('client/') ? 'client' : file.startsWith('index.server') || file.startsWith('server/') ? 'server' : 'shared';
    for (const file of modules) {
      const lane = lanes(file);
      for (const name of imports(file)) {
        expect(name).not.toBe('@getpaseo/plugin/client/host');
        if (name.startsWith('.')) {
          const target = resolve(dirname(file), name);
          const match = modules.find(module => resolve(module).replace(/\.tsx?$/, '') === target);
          expect(match, `${file} -> ${name}: imported module is packaged`).toBeDefined();
          expect(dirname(match!), `${file}: no root-module imports`).not.toBe('.');
          const targetLane = lanes(match!);
          expect(targetLane === 'shared' || targetLane === lane, `${file} -> ${name}: lane`).toBe(true);
        } else if (lane === 'shared') {
          expect(['zod', '@getpaseo/plugin']).toContain(name);
        } else if (lane === 'client') {
          expect(['react', 'react/jsx-runtime', 'react-native', '@getpaseo/plugin/client', '@getpaseo/plugin/client/ui', '@tanstack/react-query']).toContain(name);
        } else expect(name.startsWith('node:') || ['zod', 'smol-toml', '@getpaseo/plugin/server'].includes(name)).toBe(true);
      }
    }
  });
  it('has only runtime entry modules and tool configuration at root; no DOM or browser-only UI', () => {
    expect(readdirSync('.').filter(p => /\.tsx?$/.test(p)).sort()).toEqual(['index.client.tsx', 'index.server.ts', 'vitest.config.ts']);
    for (const file of ['index.client.tsx', ...files('client')]) {
      expect(read(file)).not.toMatch(/document\.|window\.|localStorage|navigator\.|className=|onClick=/);
      const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
      function visit(node: ts.Node) {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) expect(node.tagName.getText(source)).not.toMatch(/^[a-z]/);
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
    expect(json('tsconfig.json').compilerOptions).toMatchObject({ strict: true, noEmit: true, target: 'ES2020', module: 'ESNext', moduleResolution: 'Bundler', jsx: 'react-jsx', lib: ['ES2023'] });
    expect(json('tsconfig.client.json').compilerOptions.types).toEqual(['react']);
    expect(json('tsconfig.server.json').compilerOptions.types).toEqual(['node']);
  });
  it('pins all requested dependencies and synchronized preparation inputs', () => {
    const pkg = json('package.json'), lock = json('package-lock.json');
    expect(pkg.dependencies).toEqual({ 'smol-toml': '1.9.1' });
    expect(pkg.devDependencies).toEqual({
      '@getpaseo/plugin': '0.15.4', '@getpaseo/client': '0.15.4', '@getpaseo/protocol': '0.15.4',
      react: '19.2.3', 'react-test-renderer': '19.2.3', 'react-native': '0.86.3',
      '@tanstack/react-query': '5.90.21', zod: '4.4.3', typescript: '5.9.3', '@types/react': '19.2.14',
      '@types/node': '22.19.21', vitest: '4.1.7', '@types/react-test-renderer': '19.1.0', '@playwright/test': '1.65.1',
    });
    expect(lock.packages[''].dependencies).toEqual(pkg.dependencies);
    expect(lock.packages[''].devDependencies).toEqual(pkg.devDependencies);
    for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) expect(lock.packages[`node_modules/${name}`].version).toBe(version);
    expect(json('paseo-plugin.json')).toEqual({
      id: 'paseo-orbi', name: 'Orbi',
      description: 'Shows what Orbi is doing on this host: issues that need you, running work, issue status and services.',
      requirements: { paseo: '>0.15.0' }, build: [['npm', 'ci', '--omit=dev', '--ignore-scripts']],
    });
    expect(pkg.scripts).toEqual({ typecheck: 'tsc -p tsconfig.client.json && tsc -p tsconfig.server.json', test: 'vitest run', 'test:boundaries': 'vitest run tests/boundaries.test.ts',
      'test:e2e:unit': 'vitest run tests/e2e-harness.test.ts', 'test:e2e:list': 'playwright test --config tests/e2e/playwright.config.ts --list',
      'test:e2e': 'playwright test --config tests/e2e/playwright.config.ts', 'test:e2e:verify': 'node tests/e2e/evidence.mjs', 'test:e2e:typecheck': 'tsc --project tests/e2e/tsconfig.json --noEmit',
    });
    for (const file of modules) expect(pkg.files.some((included: string) => included === file || file.startsWith(included + '/'))).toBe(true);
  });
  it('isolates installed qualification tooling and keeps the default CI offline', () => {
    const server = json('tsconfig.server.json'), browser = json('tests/e2e/tsconfig.json');
    expect(server.exclude).toContain('tests/e2e/**');
    expect(server.include).toContain('tests/**/*.ts');
    expect(browser.extends).toBeUndefined(); expect(browser.compilerOptions.lib).toEqual(['ES2023', 'DOM']);
    expect(read('vitest.config.ts')).toContain("include: ['tests/**/*.test.{ts,tsx}']"); // Rooted selection never scans .orbi/ or nested .worktrees/.
    expect(read('vitest.config.ts')).toContain("exclude: [...configDefaults.exclude, 'tests/e2e/**']");
    const runtime = json('tests/e2e/runtime/package.json'), lock = json('tests/e2e/runtime/package-lock.json');
    expect(runtime.dependencies).toEqual({ '@getpaseo/cli': '0.15.4' }); expect(runtime.engines.node).toBe('22.19.0');
    expect(lock.packages[''].dependencies).toEqual(runtime.dependencies);
    for (const name of ['cli', 'client', 'server']) expect(lock.packages[`node_modules/@getpaseo/${name}`].version).toBe('0.15.4');
    expect(json('package.json').files).not.toContain('tests');
    expect(read('.github/workflows/ci.yml')).not.toContain('npm run test:e2e\n');
    const qualification = read('.github/workflows/paseo-qualification.yml');
    expect(qualification).toContain('workflow_dispatch:');
    expect(qualification).toContain('retention-days: 30');
    expect(qualification).toContain('if: always()');
    // The offline gates stop the run before any runtime/browser acquisition, disposable-daemon install or journey.
    const offlineGates = qualification.slice(qualification.indexOf('- name: Offline gates'), qualification.indexOf('- name: Explicit isolated locked runtime and browser acquisition'));
    expect(offlineGates).toContain('timeout 60 npm run test:boundaries');
    expect(offlineGates).toContain('timeout 180 npm test');
  });
  it('limits transitive runtime capabilities to approved named imports and fixed RPCs', () => {
    const nodeImports: Record<string, string[]> = {
      'node:fs': ['constants'], 'node:fs/promises': ['lstat', 'realpath', 'stat', 'open', 'opendir', 'statfs'],
      'node:path': ['join', 'basename', 'dirname', 'resolve', 'isAbsolute', 'normalize', 'relative', 'sep'],
      'node:os': ['homedir'], 'node:child_process': ['spawn'], 'node:crypto': ['createHash'],
    };
    const rpcNames: string[] = [];
    const contracts = new Map<string, string>();
    const registered: string[] = [];
    for (const file of modules) {
      const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
      function visit(node: ts.Node) {
        if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
          const name = node.moduleSpecifier.text;
          expect(name.startsWith('node:') || name.startsWith('@getpaseo/plugin'), `${file}: no capability re-export from ${name}`).toBe(false);
        }
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && !node.importClause?.isTypeOnly) {
          const name = node.moduleSpecifier.text;
          if (name.startsWith('node:') || ['@getpaseo/plugin/server', '@getpaseo/plugin/client', '@getpaseo/plugin'].includes(name)) {
            expect(node.importClause?.name, `${file}: no default capability import`).toBeUndefined();
            const bindings = node.importClause?.namedBindings;
            expect(bindings && ts.isNamedImports(bindings), `${file}: no namespace capability import`).toBe(true);
            const allowed = file === 'server/remove-deployment.ts' && name === 'node:fs/promises'
              ? ['mkdir', 'readFile', 'readdir', 'realpath', 'rename', 'stat', 'writeFile']
              : name.startsWith('node:') ? nodeImports[name] : name === '@getpaseo/plugin/client' ? ['useRpc', 'useHosts'] : name === '@getpaseo/plugin' ? ['defineRpc'] : [];
            expect(allowed, `${file}: bounded node module`).toBeDefined();
            if (bindings && ts.isNamedImports(bindings)) for (const binding of bindings.elements.filter(b => !b.isTypeOnly)) expect(allowed).toContain((binding.propertyName ?? binding.name).text);
          }
        }
        if (ts.isCallExpression(node)) {
          expect(node.expression.kind, `${file}: no dynamic import`).not.toBe(ts.SyntaxKind.ImportKeyword);
          expect(node.expression.getText(source), `${file}: no dynamic capability loader`).not.toMatch(/^(require|eval|Function)$/);
          if (file === 'index.server.ts' && node.expression.getText(source) === 'server.handle') registered.push(node.arguments[0].getText(source));
          if (node.expression.getText(source) === 'defineRpc') {
            const arg = node.arguments[0]; expect(ts.isObjectLiteralExpression(arg)).toBe(true);
            if (ts.isObjectLiteralExpression(arg)) {
              const name = arg.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(source) === 'name');
              expect(name && ts.isPropertyAssignment(name) && ts.isStringLiteral(name.initializer)).toBe(true);
              if (name && ts.isPropertyAssignment(name) && ts.isStringLiteral(name.initializer)) {
                rpcNames.push(name.initializer.text);
                if (ts.isVariableDeclaration(node.parent)) contracts.set(node.parent.name.getText(source), name.initializer.text);
              }
            }
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
    const reference = read('ORBI-API.md').split('## 0. Control reference')[1]?.split('\n## ')[0] ?? '';
    const documented = [...reference.matchAll(/^\| `([\w.]+)`/gm)].map(m => m[1]);
    expect([...new Set(documented)].sort(), 'Control reference vs server.handle').toEqual(registered.map(id => contracts.get(id)).sort());
    expect(rpcNames.sort()).toEqual(['attention.list', 'blockers.list', 'blockers.read', 'deployments.act', 'deployments.candidates', 'deployments.config', 'deployments.list', 'deployments.milestones', 'fleet.read', 'github.account', 'home.overview', 'issues.answer', 'issues.command', 'issues.create', 'issues.explain', 'issues.get', 'issues.list', 'issues.relabel', 'issues.search', 'issues.suggest', 'issues.suggestions', 'jobs.list', 'runs.list', 'runs.read', 'services.board', 'services.inventory', 'services.work', 'sessions.list', 'sessions.start', 'workspace.shortcut']);
    const port = read('server/read-ports.ts');
    expect([...port.matchAll(/command = '([^']+)'/g)].map(m => m[1]).sort()).toEqual(['gh', 'journalctl', 'systemctl']);
    expect(port.match(/'(?:POST|DELETE|PATCH|PUT)'/g)).toEqual(["'POST'", "'DELETE'", "'PATCH'", "'PATCH'", "'POST'", "'POST'"]);
    expect(port.match(/\['api', '--method', .*?\](?=;|\n)/g)).toEqual([
      "['api', '--method', 'POST', endpoint, '-f', `labels[]=${label}`]",
      "['api', '--method', 'DELETE', `${endpoint}/${encodeURIComponent(label)}`]",
      "['api', '--method', 'PATCH', endpoint, '-f', 'state=open']",
      "['api', '--method', 'PATCH', endpoint, '-f', 'state=closed', '-f', action === 'stop' ? 'state_reason=not_planned' : 'state_reason=completed']",
      "['api', '--method', 'POST', endpoint, '-f', `body=${body}`]",
      "['api', '--method', 'POST', endpoint, '-f', `title=${title}`, '-f', `body=${body}`]",
    ]);
    expect(port).toContain('const endpoint = `repos/${deployment.repo}/issues/${issue}`;');
    expect(port).toContain('const endpoint = `repos/${deployment.repo}/issues`;');
    expect(port).toContain('const endpoint = `repos/${deployment.repo}/issues/${issue}/comments`;');
    expect(port).toContain('const endpoint = `repos/${deployment.repo}/issues/${issue}/labels`;');
    expect(port).toContain("'--method', 'GET'");
    expect(port.replace(/\s+/g, ' ')).toContain("['api', '--hostname', 'github.com', '--method', 'GET', '--include', '-H', 'Accept: application/vnd.github+json', '-H', 'X-GitHub-Api-Version: 2022-11-28', 'search/issues', '-f', `q=${q}`, '-f', `per_page=${perPage}`, '-f', 'sort=updated', '-f', 'order=desc']");
    expect(port).toContain('constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK');
    expect(port).toContain('this.active >= 4');
    expect(port).toContain('length > 1024 * 1024');
    expect(port).toContain('timeoutMs > 10000');
    // Presence/type only: the shortcut adapter has one fd-relative metadata read and
    // no target read, enumeration, pathname fallback or write capability.
    const shortcut = read('server/workspace-shortcut.ts');
    expect(shortcut).toContain('constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW');
    expect(shortcut).toContain('/proc/self/fd/${held.handle.fd}');
    expect(shortcut).toContain('PROC_SUPER_MAGIC = 0x9fa0n');
    // Comments may name the forbidden operations; no call may use them.
    expect(shortcut.match(/\.(readlink|realpath|opendir|readdir|readFile|writeFile|appendFile|mkdir|unlink|rename)\s*\(/g) ?? []).toEqual([]);
    expect(port).toContain('new WorkspaceShortcutInspector()');
    expect(read('shared/workspace-shortcut.ts')).not.toMatch(/directory|target:|readlink/);
  });
  it('keeps the service-control mutation boundary narrow and separate from reads', async () => {
    const adapter = read('server/jobs.ts');
    // One child-execution site, no shell, no inherited stdio, no retained output.
    expect([...adapter.matchAll(/\bspawn\s*\(/g)]).toHaveLength(1);
    expect(adapter).toContain('shell: false');
    expect(adapter).toContain("stdio: ['ignore', 'pipe', 'ignore']");
    expect(adapter).toContain('detached: true');
    expect(adapter).toContain("process.kill(-child.pid, 'SIGKILL')");
    expect(adapter).toContain("spawn(childOptions?.orbiCli ?? (step === 'remove' ? 'systemctl' : step === 'clone' ? 'gh' : 'python3'), args");
    expect(adapter).toContain("['suggest', '--config', configPath, '--repo', repo, '--json', '--count', String(count)]");
    expect(read('server/read-ports.ts')).toContain("envFor && path === resolve(root, '.orbi/env')");
    expect(adapter).toContain("run('ticket', [verb, '--config', configPath, '--repo', repo, '--issue', String(issue)], deployHome, { orbiCli })");
    const { issuesCommand } = await import('../shared/jobs');
    const ticket = { deploymentId: 'demo', issue: 70, command: 'fix_base' };
    expect(issuesCommand.input.safeParse(ticket).success).toBe(true);
    for (const extra of [{ command: 'milestone' }, { issue: 0 }, { orbiCli: '/tmp/other' }]) {
      expect(issuesCommand.input.safeParse({ ...ticket, ...extra }).success).toBe(false);
    }
    expect(adapter).toContain("['repo', 'clone', input.repo, dir]");
    expect(adapter).toContain("['-B', script, 'start', '--repo-dir', dir");
    expect(adapter).toContain("['-B', script, ...args]");
    expect(adapter).toContain("manifest?.plugins?.['kit@kit']?.[0]?.installPath");
    expect(adapter).toContain("resolve(path, 'skills/orbi/scripts/orbi_control.py')");
    expect(adapter).toContain("['set', configPath, 'slots', String(input.slots), '--json']");
    expect(adapter).toContain("[input.action, '--repo-dir', repoDir, '--config', configPath, '--json']");
    expect(adapter).not.toMatch(/'journalctl'|'--user'|shell:\s*true/);
    const { deploymentsAct } = await import('../shared/jobs');
    expect(adapter).toContain("['-B', script, 'update', 'all', '--wait-minutes', '50', '--json']");
    expect(adapter).toContain("['milestone', 'set', '--config', configPath, title]");
    expect(read('server/read-ports.ts')).toContain('`repos/${repo}/milestones?state=open&per_page=100`');
    const model = { deploymentId: 'demo', action: 'model', modelKey: 'a'.repeat(16) };
    const milestone = { deploymentId: 'demo', action: 'milestone', title: 'v1.1' };
    for (const valid of [model, milestone, { action: 'update_all' }]) {
      expect(deploymentsAct.input.safeParse(valid).success).toBe(true);
      expect(deploymentsAct.input.safeParse({ ...valid, config: '/tmp/other' }).success).toBe(false);
    }
    for (const invalid of [{ ...model, thinking: 'high' }, { ...model, modelKey: 'zai/glm-5' },
      { ...milestone, title: '' }, { ...milestone, title: '--help' }, { action: 'update_all', deploymentId: 'demo' }]) {
      expect(deploymentsAct.input.safeParse(invalid).success).toBe(false);
    }
    const create = { action: 'create', repo: 'Acme/newapp', modelKey: 'a'.repeat(16), slots: 1 };
    expect(deploymentsAct.input.safeParse(create).success).toBe(true);
    for (const extra of [{ repo: 'Acme/..' }, { repo: 'Acme/other/app' }, { slots: 6 }, { path: '/x' }, { modelKey: '/x' }]) {
      expect(deploymentsAct.input.safeParse({ ...create, ...extra }).success).toBe(false);
    }
    expect(adapter).toContain("['notify', 'test', '--config', configPath]");
    expect(adapter).toContain("['prune', '--apply', '--json'] : ['prune', '--json']");
    expect(deploymentsAct.input.safeParse({ action: 'prune', previewId: 'job-1' }).success).toBe(true);
    for (const extra of [{ apply: true }, { config: '/x' }, { repoDir: '/x' }])
      expect(deploymentsAct.input.safeParse({ action: 'prune', ...extra }).success).toBe(false);
    for (const action of ['start', 'stop', 'remove', 'update', 'slots', 'health', 'notify', 'restart', 'create', 'prune', 'set']) {
      const input = { deploymentId: 'demo', action, ...(action === 'slots' ? { slots: 3 } : {}) };
      expect(deploymentsAct.input.safeParse(input).success).toBe(['start', 'stop', 'remove', 'update', 'slots', 'health', 'notify'].includes(action));
      expect(deploymentsAct.input.safeParse({ ...input, argv: ['other'] }).success).toBe(false);
    }
    expect(read('index.server.ts')).not.toContain('process.env');
    expect(read('server/config.ts')).not.toContain('process.env');
    expect(read('server/read-ports.ts')).toContain("['--user', 'show', unit, '-p', 'WorkingDirectory', '-p', 'Environment']");
    const removal = 'server/remove-deployment.ts';
    expect(read(removal).match(/ctl\(\['--user'.*?\]\)/g)).toEqual([
      "ctl(['--user', 'list-units', `${prefix}-insights@*.service`, '--state=active,activating', ...flags])",
      "ctl(['--user', 'list-unit-files', `${prefix}*`, ...flags])",
      "ctl(['--user', 'disable', '--now', name])",
      "ctl(['--user', 'daemon-reload'])",
      "ctl(['--user', 'reset-failed', `${prefix}@*`, `${prefix}-insights@*`])",
    ]);
    expect(read(removal)).toContain('if (name.startsWith(`${prefix}-insights@`))');
    for (const file of modules) if (file !== removal) {
      expect(read(file), file).not.toMatch(/run\('remove'|'--user',\s*'(?:start|stop|restart|enable|disable|daemon-reload|reset-failed)'/);
    }
  });

  it('allows only the four read-only Orbi argv forms through the bounded child runner', () => {
    const cli = 'server/orbi-cli.ts', port = 'server/read-ports.ts';
    const source = ts.createSourceFile(cli, read(cli), ts.ScriptTarget.Latest, true);
    const returns: string[] = [];
    function visit(node: ts.Node) {
      if (ts.isReturnStatement(node)) returns.push(node.expression!.getText(source));
      ts.forEachChild(node, visit);
    }
    const builder = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'argv');
    visit(builder!);
    expect(returns.filter(value => value !== 'null')).toEqual([
      "['status', '--json']", "['config', '--json']", "['status', '--json', '--issue', String(issue)]", "['explain', String(issue), '--json']",
    ]);
    expect(read(cli)).toContain('if (!Number.isSafeInteger(issue) || issue < 1) return null;');
    expect(read(cli)).toContain('const args = argv(command);');
    expect(read(cli).match(/this\.execute\(.*\)/g)).toEqual(['this.execute(binary, args, deployment, priority)']);
    expect(read(port)).toContain("const github = operation.kind === 'gh-api-get';");
    expect(read(port).match(/this\.operations\.run\(.*\)/g)).toEqual([
      'this.operations.run(binary, args, 20000, { orbi, priority })',
      "this.operations.run(command, args, timeoutMs, { priority, includeHttpError: github, deadline: github })",
      "this.operations.run('gh', args, 10000, { includeHttpError: true, deadline: true })",
      "this.operations.run('gh', args, 10000, { githubWrite: true })",
      "this.operations.run('gh', args, 10000, { githubWrite: true })",
      "this.operations.run('gh', args, 10000, { githubWrite: true })",
      "this.operations.run('gh', args, 10000, { githubWrite: true })",
      "this.operations.run('gh', ['api', endpoint], 10000, { github: true })",
      "this.operations.run('gh', ['api', endpoint], 10000, { github: true })",
      "this.operations.run('git', ['-C', dir, 'remote', 'get-url', 'origin'], 10000)",
      "this.operations.run('gh', ['api', endpoint], 10000, { priority })",
      "this.operations.run('systemctl', args, 10000, { fixedLocale: true, priority })",
      "this.operations.run(binary, ['--version'], 10000, { orbi: { deployHome }, priority })",
      "this.operations.run('systemctl', args, timeoutMs, { fixedLocale: true, priority, deadline: true })",
    ]);
    expect(read(port).match(/\bspawn\s*\(/g)).toHaveLength(1);
    expect(read(port)).toContain('spawn(command, args, { shell: false');
    for (const file of modules) {
      if (file !== port && file !== 'server/jobs.ts') expect(imports(file), file).not.toContain('node:child_process');
    }
  });

  it('limits filesystem writes to removal and has no unapproved Orbi execution, arbitrary Git, raw path RPC, or unconstrained command capability', () => {
    for (const file of ['index.server.ts', ...files('server')]) {
      const source = read(file);
      expect(source).not.toMatch(/\b(appendFile|unlink|rm|rmdir|exec|execFile|spawnSync|execSync)\s*\(/);
      if (file !== 'server/remove-deployment.ts') expect(source).not.toMatch(/\b(writeFile|mkdir|rename)\s*\(/);
      // Exactly two child-execution sites exist: bounded reads and the separate
      // bounded mutation adapter. No other module can start a process.
      if (!['server/read-ports.ts', 'server/jobs.ts'].includes(file)) expect(source).not.toMatch(/\bspawn\s*\(/);
      expect(source).not.toMatch(/console\.(log|error|warn)|shell:\s*true/);
    }
    expect(read('shared/common.ts')).not.toMatch(/configPath|engineSourcePath|repoDir|deployHome|orbiCli|trustedPublisherLogins/);
    expect(read('.github/workflows/ci.yml')).toMatch(/22\.19\.0/);
    for (const command of ['npm ci --ignore-scripts', 'npm run typecheck', 'npm test -- tests/foundation.test.ts', 'npm run test:boundaries', 'npm test', 'npm pack --dry-run --ignore-scripts']) expect(read('.github/workflows/ci.yml')).toContain(command);
  });
});

// Phone review record (#91): every required case is listed once, and only an
// inspected phone artifact may replace NOT_RUN. A Chromium/desktop viewport is
// supplementary evidence and is never phone proof.
const PHONE_CASES = [
  'unconfigured-first-screen', 'configured-work', 'services-list', 'diagnostic-detail',
  'back-to-services', 'setup-guide', 'stale-read', 'touch-actions',
  'normal-text', 'large-text', 'contrast', 'safe-area',
];
const PHONE_UNRUN_EVIDENCE = 'none';
const PHONE_UNKNOWN_DEFECT = 'unknown until the authorized run';
function documentedPhoneCases() {
  const guide = read('docs/testing/qualification.md');
  const start = guide.indexOf('## Phone Services and Work review (issue #91)');
  expect(start, 'qualification report records the phone Services/Work review').toBeGreaterThanOrEqual(0);
  const end = guide.indexOf('\n## ', start + 1);
  const section = guide.slice(start, end === -1 ? undefined : end);
  const rows = section.split('\n').flatMap(line => {
    const cells = line.split('|').map(cell => cell.trim());
    const id = cells.length === 7 ? /^`([a-z0-9-]+)`$/.exec(cells[1]) : null;
    return id ? [{ id: id[1], result: cells[3], evidence: cells[4], defect: cells[5] }] : [];
  });
  return { section, rows };
}

describe('documented_phone_services_and_work_review', () => {
  it('records every required phone case exactly once, each NOT_RUN with no invented evidence', () => {
    const { rows } = documentedPhoneCases();
    expect(rows.map(row => row.id)).toEqual(PHONE_CASES);
    for (const row of rows) {
      expect(['PASS', 'FAIL', 'NOT_RUN'], `${row.id}: status vocabulary`).toContain(row.result);
      expect(row.result, `${row.id}: no phone run is authorized`).toBe('NOT_RUN');
      expect(row.evidence, `${row.id}: evidence without an inspected phone artifact`).toBe(PHONE_UNRUN_EVIDENCE);
      expect(row.defect, `${row.id}: defect claimed without an inspected phone artifact`).toBe(PHONE_UNKNOWN_DEFECT);
    }
  });
  it('refuses a phone PASS or FAIL without an inspected artifact and a named defect', () => {
    for (const row of documentedPhoneCases().rows) {
      if (row.result === 'NOT_RUN') continue;
      expect(row.evidence, `${row.id}: PASS/FAIL needs an inspected phone artifact`).not.toBe(PHONE_UNRUN_EVIDENCE);
      expect(row.defect, `${row.id}: PASS/FAIL needs a named defect or a cleared one`).not.toBe(PHONE_UNKNOWN_DEFECT);
    }
  });
  it('keeps the consent gate, the exact candidate pre-checks and the supplementary-simulation rule', () => {
    const { section } = documentedPhoneCases();
    for (const required of ['npm run test:e2e:typecheck', 'npm test', 'discovery']) {
      expect(section, `phone review states ${required}`).toContain(required);
    }
    expect(section, 'a desktop viewport is never phone proof').toContain('never phone proof');
    expect(read('OVERVIEW.md'), 'overview keeps the phone review unperformed').toContain('phone Services and action review');
  });
});

it('allows only the enumerated host programs and subcommands, including unexercised branches', async () => {
  // Count sites, not just distinct verbs: an extra call to an existing verb also needs review.
  const allowed = {
    gh: ['api endpoint', 'api endpoint', 'api endpoint', 'api GET', 'api GET', 'api POST', 'api DELETE', 'api PATCH', 'api PATCH', 'api POST', 'api POST', 'repo clone'],
    git: ['-C dir remote get-url origin'],
    journalctl: ['--user -u'],
    systemctl: ['--user show', '--user show', '--user list-units', '--user list-unit-files',
      '--user list-units', '--user list-unit-files', '--user is-enabled', '--user disable --now', '--user daemon-reload', '--user reset-failed'],
    orbi: ['--version', 'status', 'status', 'config', 'explain', 'notify test', 'milestone set', 'suggest', 'amend', 'split', 'fix-base'],
    python3: ['-B script start', '-B script stop', '-B script update all', '-B script set slots', '-B script set model',
      '-B script set slots', '-B script start', '-B script stop', '-B script update', '-B script health', '-B script prune', '-B script prune --apply'],
  };
  const { ticketCommand, deploymentsAct } = await import('../shared/jobs');
  const actual: string[] = [];
  const forwarded: string[] = [];
  // The two spawn sites and their read forwarding calls are pinned above. Count
  // forwarded args as well as both branches of each builder, even on error paths.
  function record(node: ts.Expression, program?: string) {
    if (ts.isConditionalExpression(node)) {
      record(node.whenTrue, program); record(node.whenFalse, program); return;
    }
    // Only these adapters forward previously checked argv without adding a verb.
    if (program === 'systemctl' && ts.isIdentifier(node) && node.text === 'args') { forwarded.push(program); return; }
    if (program === 'python3' && node.getText() === "['-B', script, ...args]") { forwarded.push(program); return; }
    if (!ts.isArrayLiteralExpression(node)) throw new Error(`Unexpected argv: ${node.getText()}`);
    const words = node.elements.map(e => ts.isStringLiteral(e) ? e.text : e.getText());
    const [first, second, third, , fifth] = words;
    if (node.elements[0].getText() === 'verb') {
      for (const verb of ticketCommand.options) actual.push(`${program} ${verb.replace('_', '-')}`);
    } else if (node.elements[0].getText() === 'input.action') {
      // Remove and Notify return before the generic Kit invocation.
      for (const { shape: { action } } of deploymentsAct.input.options) {
        if ('options' in action) for (const verb of action.options) {
          if (verb !== 'remove' && verb !== 'notify') actual.push(`python3 -B script ${verb}`);
        }
      }
    } else if (first === 'api') {
      const method = second === '--hostname' ? fifth : second === '--method' ? third : second;
      actual.push(`${program ?? 'gh'} api ${method}`);
    } else if (first === '--user') {
      const command = program ?? (second === '-u' ? 'journalctl' : 'systemctl');
      actual.push(`${command} ${words.slice(0, second === 'disable' ? 3 : 2).join(' ')}`);
    } else if (first === '-B' || first === 'prune' || first === 'set') {
      const [verb, arg, subcommand] = first === '-B' ? words.slice(2) : words;
      const prefix = first === '-B' ? `${first} ${second}` : '-B script';
      const suffix = verb === 'set' ? ` ${subcommand}` : verb === 'update' || arg === '--apply' ? ` ${arg}` : '';
      actual.push(`${program ?? 'python3'} ${prefix} ${verb}${suffix}`);
    } else {
      const length = first === '-C' ? 5 : ['repo', 'notify', 'milestone'].includes(first) ? 2 : 1;
      actual.push(`${program} ${words.slice(0, length).join(' ')}`);
    }
  }
  for (const file of ['server/jobs.ts', 'server/remove-deployment.ts', 'server/read-ports.ts', 'server/orbi-cli.ts']) {
    const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
    let command: string | undefined;
    function visit(node: ts.Node) {
      if (ts.isIdentifier(node) && node.text === 'spawn') {
        // A second import alias or a saved function reference bypasses call-site counting.
        expect(ts.isImportSpecifier(node.parent) ? !node.parent.propertyName :
          ts.isCallExpression(node.parent) && node.parent.expression === node, file).toBe(true);
      }
      if (ts.isVariableDeclaration(node) && node.name.getText() === 'verb') {
        expect(node.initializer?.getText()).toBe("command === 'fix_base' ? 'fix-base' : command");
      }
      if (ts.isVariableDeclaration(node) && node.name.getText() === 'args' && node.initializer && node.initializer.getText() !== 'argv(command)') record(node.initializer);
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const left = node.left.getText();
        if (left === 'command') {
          if (!ts.isStringLiteral(node.right)) throw new Error(`Unexpected program: ${node.getText()}`);
          command = node.right.text;
        }
        if (left === 'args') {
          expect(command).toBeDefined();
          record(node.right, command);
          command = undefined;
        }
        expect(left).not.toMatch(/^args[.\[]/);
      }
      if (ts.isReturnStatement(node) && node.expression && file === 'server/orbi-cli.ts' && ts.isArrayLiteralExpression(node.expression)) record(node.expression, 'orbi');
      if (ts.isCallExpression(node)) {
        const [step, args] = node.arguments;
        if (/^args[.\[]/.test(node.expression.getText())) {
          expect(["args.join(' ')", "args.push('-f', `labels[]=${dispatch}`)"]).toContain(node.getText());
        }
        switch (node.expression.getText()) {
          case 'ctl': record(step, 'systemctl'); break;
          case 'run': {
            const program = step.getText() === "'clone'" ? 'gh' : step.getText() === "'remove'" ? 'systemctl' : 'python3';
            const options = node.arguments[3];
            if (options) expect(['{ orbiCli }', '{ orbiCli, env }']).toContain(options.getText());
            record(args, options ? 'orbi' : program);
            break;
          }
          case 'this.operations.run':
            if (args.getText() !== 'args') record(args, ts.isStringLiteral(step) ? step.text : 'orbi');
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  expect(forwarded.sort()).toEqual(['python3', 'python3', 'systemctl']);
  expect(actual.sort()).toEqual(Object.entries(allowed).flatMap(([program, verbs]) => verbs.map(verb => `${program} ${verb}`)).sort());
});
