import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { findViolations } from '../src/rules.ts';
import type { FileMetrics, FunctionMetric } from '../src/types.ts';

const root = mkdtempSync(join(tmpdir(), 'qc-rules-'));
mkdirSync(join(root, 'quality'));
writeFileSync(join(root, 'quality/config.json'), JSON.stringify({
  areas: [{ name: 'a', language: 'ts', dir: '.', include: ['**'], test: { command: 'true', report: 'r' } }],
}));
const { rules } = loadConfig(root);

const fn = (values: Partial<FunctionMetric>): FunctionMetric => ({
  name: 'f', line: 3, endLine: 9, cyclomatic: 1, cognitive: 0, lines: 5, nesting: 0, params: 0,
  paramsExempt: false, ignores: [], ...values,
});
const file = (functions: FunctionMetric[], codeLines = 1): FileMetrics => ({
  path: 'a.ts', functions, tokens: [], codeLines: Array.from({ length: codeLines }, (_, i) => i + 1),
});
const find = (values: Partial<FunctionMetric>) => findViolations([file([fn(values)])], rules);
const summary = (values: Partial<FunctionMetric>) =>
  find(values).violations.map((v) => [v.rule, v.level, v.value, v.limit]);

test('limites por regra', () => {
  assert.deepEqual(summary({ cognitive: 15, lines: 80, nesting: 4, params: 4, cyclomatic: 10 }), []);
  assert.deepEqual(summary({ cognitive: 16, lines: 81, nesting: 5, params: 5 }), [
    ['cognitive', 'error', 16, 15],
    ['function-lines', 'error', 81, 80],
    ['nesting', 'error', 5, 4],
    ['params', 'warning', 5, 4],
  ]);
});

test('ciclomática avisa acima de 10 e erra acima de 20', () => {
  assert.deepEqual(summary({ cyclomatic: 11 }), [['cyclomatic', 'warning', 11, 10]]);
  assert.deepEqual(summary({ cyclomatic: 21 }), [['cyclomatic', 'error', 21, 20]]);
});

test('construtor não tem limite de parâmetros', () => {
  assert.deepEqual(summary({ params: 9, paramsExempt: true }), []);
});

test('arquivo grande é aviso com nome vazio', () => {
  const [violation] = findViolations([file([], 501)], rules).violations;
  assert.partialDeepStrictEqual(violation, { rule: 'file-lines', level: 'warning', name: '', value: 501, line: 1 });
  assert.deepEqual(findViolations([file([], 500)], rules).violations, []);
});

test('quality-ignore com motivo marca só a regra citada', () => {
  const ignores = [{ rule: 'cognitive', reason: 'tabela', line: 2 }];
  const { violations, warnings } = find({ cognitive: 20, nesting: 6, ignores });
  assert.deepEqual(violations.map((v) => [v.rule, v.ignoreReason]), [['cognitive', 'tabela'], ['nesting', undefined]]);
  assert.deepEqual(warnings, []);
});

test('quality-ignore sem motivo ou com regra desconhecida avisa e não ignora', () => {
  const ignores = [{ rule: 'cognitive', reason: '', line: 3 }, { rule: 'beleza', reason: 'x', line: 4 }];
  const { violations, warnings } = find({ cognitive: 20, ignores });
  assert.equal(violations[0]?.ignoreReason, undefined);
  assert.deepEqual(warnings, [
    'quality-ignore sem motivo em a.ts:3',
    'quality-ignore com regra desconhecida "beleza" em a.ts:4',
  ]);
});
