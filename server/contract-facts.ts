import { resolve } from 'node:path';
import { parse as parseToml, type TomlTable } from 'smol-toml';
import { ReadError, readBytes } from './read-ports';

class Refusal extends Error {}

const refuse = (reason: string): never => { throw new Refusal(reason); };

function labelFacts(text: string) {
  let data: TomlTable;
  try { data = parseToml(text); } catch { return refuse('labels.toml: unparseable TOML'); }
  for (const key of Object.keys(data)) if (key !== 'label' && key !== 'reserved') return refuse(`labels.toml: unexpected table ${key}`);
  const entries = data.label;
  if (!Array.isArray(entries) || entries.length === 0) return refuse('labels.toml: no [[label]] entries');
  const facts: string[] = [];
  const roles = new Map<string, string>();
  for (const entry of entries) {
    const record = entry as TomlTable;
    const role = record.role, name = record.name;
    if (typeof role !== 'string' || !/^[a-z][a-z0-9_]*$/.test(role)) return refuse('labels.toml: invalid label role');
    if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return refuse(`labels.toml: invalid label name for ${role}`);
    if (roles.has(role)) return refuse(`labels.toml: duplicate label role ${role}`);
    roles.set(role, name);
    facts.push(`label ${role}=${name}`);
  }
  const reserved = data.reserved;
  if (reserved !== undefined) {
    if (typeof reserved !== 'object' || reserved === null || Array.isArray(reserved)) return refuse('labels.toml: [reserved] is not a table');
    for (const [key, value] of Object.entries(reserved)) {
      if (typeof value !== 'string' || value === '') return refuse(`labels.toml: invalid reserved ${key}`);
      facts.push(`reserved ${key}=${value}`);
    }
  }
  return { facts: facts.sort(), labels: Object.freeze(Object.fromEntries(roles)) };
}

export async function contractFacts(root: string, signal?: AbortSignal) {
  const path = 'src/orbi/labels.toml';
  try {
    const bytes = await readBytes(root, resolve(root, path), signal);
    return { ok: true, ...labelFacts(bytes.toString('utf8')) } as const;
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.message, code: 'config_mismatch' } as const;
    const code = error instanceof ReadError ? error.code : 'read_failed';
    return { ok: false, reason: `${path}: ${code}`, code } as const;
  }
}
