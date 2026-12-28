import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changedRatio, parseGoProfile, parseIstanbul, ratio, restrict } from '../src/coverage.ts';
import type { LineCoverage } from '../src/coverage.ts';
import type { FileMetrics } from '../src/types.ts';

const entries = (cov: LineCoverage) =>
  Object.fromEntries([...cov].map(([path, lines]) => [path, Object.fromEntries(lines)]));

const file = (path: string, tokens: [number, string][]): FileMetrics => ({
  path,
  codeLines: [...new Set(tokens.map(([line]) => line))],
  functions: [],
  tokens: tokens.map(([line, text]) => ({ line, text })),
});

test('perfil do Go: linha coberta se algum bloco que a toca rodou', () => {
  const profile = [
    'mode: set',
    'exemplo/api/loja/a.go:3.20,4.11 1 1', // corpo até a condição
    'exemplo/api/loja/a.go:4.11,6.3 1 0', // dentro do if, não rodou
    'exemplo/api/loja/a.go:7.2,7.10 1 0',
    'exemplo/api/loja/a.go:9.2,9.10 1 0',
    'exemplo/api/loja/a.go:9.2,9.10 1 3', // o mesmo bloco, rodado por outro pacote de teste
    'exemplo/api/loja/a.go:10.2,10.4 0 0', // bloco sem comando
    'outro/modulo/b.go:1.1,2.2 1 1',
    '',
  ].join('\n');
  assert.deepEqual(entries(parseGoProfile(profile, 'exemplo/api', 'api')), {
    'api/loja/a.go': { 3: true, 4: true, 5: false, 6: false, 7: false, 9: true },
  });
});

test('istanbul: linha inicial de cada comando, com caminho relativo', () => {
  const json = {
    x: {
      path: '/projeto/web/src/a.ts',
      statementMap: { 0: { start: { line: 1 } }, 1: { start: { line: 1 } }, 2: { start: { line: 3 } } },
      s: { 0: 0, 1: 2, 2: 0 },
    },
    y: { path: '/fora/b.ts', statementMap: { 0: { start: { line: 1 } } }, s: { 0: 1 } },
  };
  assert.deepEqual(entries(parseIstanbul(json, '/projeto')), { 'web/src/a.ts': { 1: true, 3: false } });
});

test('restrict tira pontuação, comentário e arquivo excluído ou fora do escopo', () => {
  const lines = () => new Map([[1, true], [2, false], [3, false], [4, false]]);
  const cov: LineCoverage = new Map([['web/a.ts', lines()], ['web/b.tsx', lines()], ['web/fora.ts', lines()]]);
  const files = [
    // linha 2 é comentário (sem token) e a 3 só fecha bloco.
    file('web/a.ts', [[1, 'const'], [3, '}'], [3, ')'], [4, 'return'], [4, '}']]),
    file('web/b.tsx', [[1, 'const']]),
  ];
  assert.deepEqual(entries(restrict(cov, files, ['web/**/*.tsx'])), { 'web/a.ts': { 1: true, 4: false } });
});

test('ratio por pasta e sem linhas', () => {
  const cov: LineCoverage = new Map([
    ['api/a.go', new Map([[1, true], [2, false]])],
    ['web/a.ts', new Map([[1, true]])],
  ]);
  assert.deepEqual(ratio(cov, 'api'), { covered: 1, total: 2, percent: 50 });
  assert.equal(ratio(cov).total, 3);
  assert.deepEqual(ratio(cov, 'ap'), { covered: 0, total: 0, percent: null });
});

test('cobertura das linhas alteradas lista as não cobertas em ordem', () => {
  const cov: LineCoverage = new Map([['a.ts', new Map([[9, false], [1, true], [2, false], [3, false]])]]);
  const change = { added: new Set([9, 1, 2, 7]), deletedAfter: new Set<number>() };
  assert.deepEqual(changedRatio(cov, { files: new Map([['a.ts', change]]), renames: new Map(), deleted: new Set() }), {
    covered: 1,
    total: 3,
    percent: (1 / 3) * 100,
    uncovered: [{ path: 'a.ts', lines: [2, 9] }],
  });
  const docs = { files: new Map([['README.md', change]]), renames: new Map(), deleted: new Set<string>() };
  assert.deepEqual(changedRatio(cov, docs), { covered: 0, total: 0, percent: null, uncovered: [] });
});
