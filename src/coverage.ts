import { realpathSync } from 'node:fs';
import { matchesGlob, posix, relative, sep } from 'node:path';
import type { Diff } from './git.ts';
import type { FileMetrics } from './types.ts';

/** caminho relativo à raiz → linha → coberta */
export type LineCoverage = Map<string, Map<number, boolean>>;
export interface Ratio { covered: number; total: number; percent: number | null }

const PUNCTUATION = new Set(['{', '}', '(', ')', '[', ']', ',']);

function mark(cov: LineCoverage, path: string, line: number, covered: boolean): void {
  let lines = cov.get(path);
  if (!lines) cov.set(path, (lines = new Map()));
  lines.set(line, covered || lines.get(line) === true);
}

/** Perfil do `go test -coverprofile`: blocos `modulo/arquivo.go:l.c,l.c comandos contagem`. */
export function parseGoProfile(text: string, moduleName: string, areaDir: string): LineCoverage {
  const cov: LineCoverage = new Map();
  for (const line of text.split('\n')) {
    const block = /^(.+):(\d+)\.\d+,(\d+)\.\d+ (\d+) (\d+)$/.exec(line.trim());
    if (!block || !block[1]!.startsWith(`${moduleName}/`) || block[4] === '0') continue;
    const path = posix.join(areaDir, block[1]!.slice(moduleName.length + 1));
    for (let n = Number(block[2]); n <= Number(block[3]); n++) mark(cov, path, n, block[5] !== '0');
  }
  return cov;
}

interface IstanbulFile {
  path: string;
  statementMap: Record<string, { start: { line: number } }>;
  s: Record<string, number>;
}

/** `coverage-final.json` do Vitest: como no Istanbul, a linha vale pela linha inicial dos comandos. */
export function parseIstanbul(json: unknown, root: string): LineCoverage {
  const cov: LineCoverage = new Map();
  const base = realpath(root);
  for (const file of Object.values(json as Record<string, IstanbulFile>)) {
    const path = relative(base, file.path).split(sep).join('/');
    if (path.startsWith('../')) continue;
    for (const [id, statement] of Object.entries(file.statementMap)) {
      mark(cov, path, statement.start.line, (file.s[id] ?? 0) > 0);
    }
  }
  return cov;
}

function realpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Só arquivos do escopo e não excluídos, e só linhas com algo além de pontuação. */
export function restrict(cov: LineCoverage, files: FileMetrics[], exclude: string[]): LineCoverage {
  const result: LineCoverage = new Map();
  for (const file of files) {
    const lines = cov.get(file.path);
    if (!lines || exclude.some((glob) => matchesGlob(file.path, glob))) continue;
    const countable = new Set(file.tokens.filter((t) => !PUNCTUATION.has(t.text)).map((t) => t.line));
    result.set(file.path, new Map([...lines].filter(([line]) => countable.has(line))));
  }
  return result;
}

function toRatio(covered: number, total: number): Ratio {
  return { covered, total, percent: total === 0 ? null : (covered / total) * 100 };
}

export function ratio(cov: LineCoverage, dir?: string): Ratio {
  const inside = (path: string) => dir === undefined || dir === '.' || path.startsWith(`${dir}/`);
  const lines = [...cov].filter(([path]) => inside(path)).flatMap(([, map]) => [...map.values()]);
  return toRatio(lines.filter(Boolean).length, lines.length);
}

export function changedRatio(cov: LineCoverage, diff: Diff): Ratio & { uncovered: { path: string; lines: number[] }[] } {
  let covered = 0;
  let total = 0;
  const uncovered: { path: string; lines: number[] }[] = [];
  for (const [path, lines] of [...cov].sort(([a], [b]) => a.localeCompare(b))) {
    const changed = [...(diff.files.get(path)?.added ?? [])].filter((line) => lines.has(line)).sort((a, b) => a - b);
    const missed = changed.filter((line) => !lines.get(line));
    total += changed.length;
    covered += changed.length - missed.length;
    if (missed.length > 0) uncovered.push({ path, lines: missed });
  }
  return { ...toRatio(covered, total), uncovered };
}
