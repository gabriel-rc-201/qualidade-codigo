import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyClone } from '../src/baseline.ts';
import { duplicatedPercent, findClones } from '../src/duplication.ts';
import { measureTs } from '../src/measure/ts.ts';

const opts = { minLines: 10, minTokens: 70 };
const measure = (path: string, lines: string[]) => measureTs(path, lines.join('\n'));

/** Bloco com `size` linhas no total, cada uma com tokens distintos. */
function block(name: string, size = 12): string[] {
  const body = Array.from({ length: size - 2 }, (_, i) => `  const v${i} = input.a${i} + input.b${i} * ${i};`);
  return [`export function ${name}(input: any) {`, ...body, '}'];
}
const other = (seed: string, n = 6) => Array.from({ length: n }, (_, i) => `export const ${seed}${i} = '${seed}';`);
const places = (clone: { occurrences: { path: string; startLine: number; endLine: number }[] }) =>
  clone.occurrences.map((o) => `${o.path}:${o.startLine}-${o.endLine}`);

test('mesmo bloco em dois arquivos é um clone', () => {
  const files = [
    measure('a.ts', [...other('a'), ...block('soma')]),
    measure('b.ts', [...block('soma'), ...other('b')]),
  ];
  const clones = findClones(files, opts);
  assert.equal(clones.length, 1);
  assert.deepEqual(places(clones[0]!), ['a.ts:7-18', 'b.ts:1-12']);
  // 24 linhas em clone de 36 linhas de código.
  assert.equal(duplicatedPercent(files, clones).toFixed(2), '66.67');
});

test('bloco menor que o mínimo de linhas não conta', () => {
  const short = block('soma', 9);
  assert.deepEqual(findClones([measure('a.ts', short), measure('b.ts', short)], opts), []);
});

test('um identificador trocado no meio desfaz o clone', () => {
  const changed = block('soma').map((line, i) => (i === 6 ? line.replace('input.a5', 'input.zzz') : line));
  assert.deepEqual(findClones([measure('a.ts', block('soma')), measure('b.ts', changed)], opts), []);
});

test('comentários e linhas em branco não importam', () => {
  const commented = block('soma').flatMap((line) => ['// nota', '', line]);
  assert.equal(findClones([measure('a.ts', block('soma')), measure('b.ts', commented)], opts).length, 1);
});

test('o fingerprint não muda quando o bloco muda de linha', () => {
  const run = (offset: number) =>
    findClones([measure('a.ts', [...other('a', offset), ...block('soma')]), measure('b.ts', block('soma'))], opts);
  assert.equal(run(0)[0]?.fingerprint, run(30)[0]?.fingerprint);
});

test('três cópias são um clone com três ocorrências', () => {
  const files = ['a.ts', 'b.ts', 'c.ts'].map((path) => measure(path, block('soma')));
  const clones = findClones(files, opts);
  assert.equal(clones.length, 1);
  assert.equal(clones[0]?.occurrences.length, 3);
});

test('ocorrências no mesmo arquivo nunca se sobrepõem', () => {
  const literal = ['export const t = [', ...Array.from({ length: 80 }, () => '  [1, 2, 3, 4],'), '];'];
  for (const clone of findClones([measure('a.ts', literal)], opts)) {
    const sorted = [...clone.occurrences].sort((a, b) => a.startLine - b.startLine);
    sorted.slice(1).forEach((o, i) => assert.ok(o.startLine > sorted[i]!.endLine, `sobreposição: ${places(clone)}`));
  }
});

test('sem arquivos o percentual é zero', () => {
  assert.deepEqual(findClones([], opts), []);
  assert.equal(duplicatedPercent([], []), 0);
});

/** Cópia só do começo do bloco: a assinatura e as primeiras `n` linhas do corpo. */
const partial = (n: number) => [...block('soma', 40).slice(0, n + 1), '}'];

test('uma terceira cópia parcial não esconde a duplicação que já havia', () => {
  const pair = [measure('a.ts', block('soma', 40)), measure('b.ts', block('soma', 40))];
  const before = duplicatedPercent(pair, findClones(pair, opts));

  const short = [...pair, measure('c.ts', partial(8))];
  const onlyPair = findClones(short, opts);
  assert.deepEqual(onlyPair.map((c) => places(c)), [['a.ts:1-40', 'b.ts:1-40']]);

  const long = [...pair, measure('c.ts', partial(12))];
  const clones = findClones(long, opts);
  assert.deepEqual(clones.map((c) => c.occurrences.length).sort(), [2, 3]);
  assert.ok(clones.some((c) => c.occurrences.length === 2 && c.occurrences[0]!.endLine === 40));
  assert.equal(before, 100);
  assert.ok(duplicatedPercent(long, clones) > 95);
});

/** Ponto de partida tirado de `before`; devolve a situação de cada clone de `after`. */
function against(before: string[][], after: string[][]) {
  const clonesOf = (sources: string[][]) =>
    findClones(sources.map((source, i) => measure(`${i}.ts`, source)), opts);
  const baseline = {
    version: 1 as const, violations: [], duplication: 0, coverage: {},
    clones: clonesOf(before).map((c) => ({ fingerprint: c.fingerprint, occurrences: c.occurrences.length, windows: c.windows })),
  };
  return clonesOf(after).map((clone) => classifyClone(clone, baseline));
}
const edit = (lines: string[], at: number) => lines.map((line, i) => (i === at ? line.replace('input.a', 'input.zz') : line));

test('mexer numa cópia de um clone antigo não o torna novo', () => {
  const big = block('soma', 18);
  assert.deepEqual(against([big, big], [edit(big, 14), big]), ['legacy']);
  const huge = block('soma', 32);
  assert.deepEqual(against([huge, huge], [edit(huge, 15), huge]), ['legacy', 'legacy']);
});

test('clone que cresce ou que o MR reescreve dos dois lados é novo', () => {
  const small = block('soma', 14);
  const grown = block('soma', 24);
  assert.deepEqual(against([small, small], [grown, grown]), ['new']);
  assert.deepEqual(against([small, small], [edit(small, 6), edit(small, 6)]).includes('new'), true);
});

test('mais uma cópia de um clone antigo é piora', () => {
  const big = block('soma', 18);
  assert.deepEqual(against([big, big], [big, big, big]), ['worsened']);
});
