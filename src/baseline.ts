import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Clone } from './duplication.ts';
import type { Violation } from './rules.ts';
import { ToolError } from './types.ts';
import type { RuleId } from './types.ts';

export const BASELINE_PATH = 'quality/baseline.json';

export interface Baseline {
  version: 1;
  violations: { rule: RuleId; path: string; name: string; value: number }[];
  clones: { fingerprint: string; occurrences: number }[];
  duplication: number;
  coverage: Record<string, number>; // nome da área → %
}

export type Status = 'new' | 'worsened' | 'legacy' | 'ignored';

/** A violação é identificada por regra, arquivo e nome: mudar de linha não a torna nova. */
export function classify(
  violation: Violation,
  baseline: Baseline | null,
  renames: Map<string, string>,
): { status: Status; previous?: number } {
  if (violation.ignoreReason !== undefined) return { status: 'ignored' };
  const paths = [violation.path, renames.get(violation.path)];
  const known = baseline?.violations.find(
    (entry) => entry.rule === violation.rule && entry.name === violation.name && paths.includes(entry.path),
  );
  if (!known) return { status: 'new' };
  return { status: violation.value > known.value ? 'worsened' : 'legacy', previous: known.value };
}

export function classifyClone(clone: Clone, baseline: Baseline | null): Status {
  const known = baseline?.clones.find((entry) => entry.fingerprint === clone.fingerprint);
  if (!known) return 'new';
  return clone.occurrences.length > known.occurrences ? 'worsened' : 'legacy';
}

export function readBaseline(root: string): Baseline | null {
  const path = join(root, BASELINE_PATH);
  if (!existsSync(path)) return null;
  try {
    const baseline = JSON.parse(readFileSync(path, 'utf8')) as Baseline;
    if (baseline.version !== 1) throw new Error(`versão ${baseline.version} não é suportada`);
    return baseline;
  } catch (error) {
    throw new ToolError(`não foi possível ler ${BASELINE_PATH}: ${(error as Error).message}`);
  }
}

export function writeBaseline(root: string, baseline: Baseline): void {
  const id = (v: Baseline['violations'][number]) => `${v.path}\0${v.name}\0${v.rule}`;
  const sorted: Baseline = {
    ...baseline,
    violations: [...baseline.violations].sort((a, b) => id(a).localeCompare(id(b))),
    clones: [...baseline.clones].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint)),
    coverage: Object.fromEntries(Object.entries(baseline.coverage).sort(([a], [b]) => a.localeCompare(b))),
  };
  const path = join(root, BASELINE_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(sorted, null, 2)}\n`);
}
