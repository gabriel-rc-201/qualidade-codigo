import assert from 'node:assert/strict';
import { test } from 'node:test';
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
