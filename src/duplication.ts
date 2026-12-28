import { createHash } from 'node:crypto';
import type { FileMetrics } from './types.ts';

export interface Occurrence { path: string; startLine: number; endLine: number }
export interface Clone {
  fingerprint: string;
  tokens: number;
  /** hash de cada janela de `minTokens` do trecho: reconhece um clone antigo que encolheu ou se dividiu */
  windows: string[];
  occurrences: Occurrence[];
}

interface Position { file: number; index: number }

const hash = (texts: string[], algorithm: string): string =>
  createHash(algorithm).update(texts.join('\0')).digest('hex');

/** Cópias exatas de tokens (ignorando comentários e formatação), sem ocorrências sobrepostas. */
export function findClones(files: FileMetrics[], opts: { minLines: number; minTokens: number }): Clone[] {
  const texts = files.map((file) => file.tokens.map((token) => token.text));
  const at = (p: Position, offset: number) => texts[p.file]![p.index + offset];
  const sameAt = (positions: Position[], offset: number) => {
    const token = at(positions[0]!, offset);
    return token !== undefined && positions.every((p) => at(p, offset) === token);
  };

  const windows = new Map<string, Position[]>();
  const keys = texts.map((tokens, file) => {
    const own: string[] = [];
    for (let index = 0; index + opts.minTokens <= tokens.length; index++) {
      const key = hash(tokens.slice(index, index + opts.minTokens), 'sha1').slice(0, 16);
      own.push(key);
      const group = windows.get(key);
      if (group) group.push({ file, index });
      else windows.set(key, [{ file, index }]);
    }
    return own;
  });

  const clones: Clone[] = [];
  for (const group of windows.values()) {
    if (group.length < 2) continue;
    // a janela anterior já cobre esta quando vale para exatamente as mesmas posições. Se ela tem mais
    // posições (uma cópia parcial, que diverge aqui), este grupo ainda precisa do próprio clone.
    const [head] = group;
    if (sameAt(group, -1) && windows.get(keys[head!.file]![head!.index - 1]!)!.length === group.length) continue;

    let back = 0;
    while (sameAt(group, -back - 1)) back++;
    const starts = group.map((p) => ({ file: p.file, index: p.index - back }));
    let length = opts.minTokens + back;
    while (sameAt(starts, length)) length++;

    const occurrences = separate(starts, length)
      .map((p) => {
        const tokens = files[p.file]!.tokens;
        return { path: files[p.file]!.path, startLine: tokens[p.index]!.line, endLine: tokens[p.index + length - 1]!.line };
      })
      .filter((o) => o.endLine - o.startLine + 1 >= opts.minLines);
    if (occurrences.length < 2 || clones.some((clone) => contains(clone, occurrences))) continue;

    const first = starts[0]!;
    const tokens = texts[first.file]!.slice(first.index, first.index + length);
    const inside = keys[first.file]!.slice(first.index, first.index + length - opts.minTokens + 1);
    clones.push({ fingerprint: hash(tokens, 'sha256'), tokens: length, windows: [...new Set(inside)], occurrences });
  }
  return clones;
}

/** As posições chegam em ordem de arquivo e índice; fica a primeira de cada trecho sobreposto. */
function separate(positions: Position[], length: number): Position[] {
  const kept: Position[] = [];
  for (const p of positions) {
    const last = kept.at(-1);
    if (!last || last.file !== p.file || p.index >= last.index + length) kept.push(p);
  }
  return kept;
}

function contains(clone: Clone, occurrences: Occurrence[]): boolean {
  return occurrences.every((inner) =>
    clone.occurrences.some(
      (outer) => outer.path === inner.path && outer.startLine <= inner.startLine && outer.endLine >= inner.endLine,
    ),
  );
}

/** Linhas de código que pertencem a algum clone, sobre o total. */
export function duplicatedPercent(files: FileMetrics[], clones: Clone[]): number {
  let total = 0;
  let duplicated = 0;
  for (const file of files) {
    const ranges = clones.flatMap((c) => c.occurrences).filter((o) => o.path === file.path);
    total += file.codeLines.length;
    duplicated += file.codeLines.filter((line) => ranges.some((r) => line >= r.startLine && line <= r.endLine)).length;
  }
  return total === 0 ? 0 : (duplicated / total) * 100;
}
