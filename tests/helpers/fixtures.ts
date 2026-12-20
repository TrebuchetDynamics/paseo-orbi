import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const adapters = { release: 'orbi-0.7.41', installed: 'orbi-0.7.41', v0748: 'orbi-0.7.48', v0765: 'orbi-0.7.65' } as const;
export type FixtureProfile = keyof typeof adapters;
export async function fixture(profile: FixtureProfile = 'release', parent = tmpdir()) {
  const root = await mkdtemp(join(parent, 'paseo-orbi-'));
  const source = join(root, 'source'), repoDir = join(root, 'repo'), deployHome = join(root, 'orbi-demo');
  await Promise.all([mkdir(source), mkdir(repoDir), mkdir(deployHome)]);
  const files = JSON.parse(gunzipSync(await readFile(new URL(`./${profile}.json.gz`, import.meta.url))).toString()) as Record<string, string>;
  for (const [path, text] of Object.entries(files)) { await mkdir(dirname(join(source, path)), { recursive: true }); await writeFile(join(source, path), text); }
  const labelsPath = join(root, 'src/orbi/labels.toml');
  await mkdir(dirname(labelsPath), { recursive: true });
  const labels = JSON.parse(gunzipSync(await readFile(new URL('./v0765.json.gz', import.meta.url))).toString())['src/orbi/labels.toml'];
  await writeFile(labelsPath, labels);
  const configPath = join(root, 'orbi.toml');
  const toml = `repo_dir = "${repoDir}"\ndeploy_home = "${deployHome}"\nsource_repos = ["Example/project"]\nunit_name = "demo"\nmax_concurrency = 2\n`;
  await writeFile(configPath, toml);
  const entry = { id: 'demo', repo: 'Example/project', adapter: adapters[profile], configPath, deployHome };
  return { root, source, labelsPath, repoDir, deployHome, configPath, entry, toml, cleanup: () => rm(root, { recursive: true, force: true }) };
}
