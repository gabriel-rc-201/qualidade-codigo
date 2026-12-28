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
  clones: { fingerprint: string; occurrences: number; windows: string[] }[];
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

/**
 * Um clone é novo quando tem algum trecho que não estava duplicado no ponto de partida. Encolher ou dividir
 * um clone antigo não o torna novo; ganhar mais cópias é piora.
 */
export function classifyClone(clone: Clone, baseline: Baseline | null): Status {
  const copies = new Map<string, number>(); // janela → maior número de cópias registrado
  for (const entry of baseline?.clones ?? []) {
    for (const window of entry.windows) copies.set(window, Math.max(copies.get(window) ?? 0, entry.occurrences));
  }
  const known = clone.windows.reduce((least, window) => Math.min(least, copies.get(window) ?? 0), Infinity);
  if (known === 0) return 'new';
  return clone.occurrences.length > known ? 'worsened' : 'legacy';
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
