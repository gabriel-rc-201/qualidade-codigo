import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { classify, classifyClone, readBaseline, writeBaseline } from '../src/baseline.ts';
import type { Baseline } from '../src/baseline.ts';
import type { Violation } from '../src/rules.ts';
import { ToolError } from '../src/types.ts';

const violation: Violation = {
  rule: 'cognitive', level: 'error', path: 'a.ts', name: 'f', line: 40, endLine: 60, value: 20, limit: 15,
};
const baseline: Baseline = {
  version: 1,
  violations: [{ rule: 'cognitive', path: 'a.ts', name: 'f', value: 20 }],
  clones: [{ fingerprint: 'abc', occurrences: 2, windows: ['w1', 'w2'] }],
  duplication: 1.5,
  coverage: { web: 40, api: 60 },
};
const status = (v: Partial<Violation>, renames = new Map<string, string>()) =>
  classify({ ...violation, ...v }, baseline, renames).status;

test('situação contra o ponto de partida', () => {
  assert.equal(status({}), 'legacy');
  assert.equal(status({ line: 90 }), 'legacy');
  assert.equal(status({ value: 19 }), 'legacy');
  assert.deepEqual(classify({ ...violation, value: 21 }, baseline, new Map()), { status: 'worsened', previous: 20 });
  assert.equal(status({ name: 'g' }), 'new');
  assert.equal(status({ rule: 'nesting' }), 'new');
  assert.equal(status({ path: 'b.ts' }), 'new');
  assert.equal(status({ path: 'b.ts' }, new Map([['b.ts', 'a.ts']])), 'legacy');
  assert.equal(status({ name: 'g', ignoreReason: 'motivo' }), 'ignored');
  assert.equal(classify(violation, null, new Map()).status, 'new');
});

test('situação de um clone', () => {
  const clone = (windows: string[], count: number) => ({
    fingerprint: windows.join(), tokens: 80, windows,
    occurrences: Array.from({ length: count }, (_, i) => ({ path: `${i}.ts`, startLine: 1, endLine: 12 })),
  });
  assert.equal(classifyClone(clone(['w1', 'w2'], 2), baseline), 'legacy');
  assert.equal(classifyClone(clone(['w2'], 2), baseline), 'legacy');
  assert.equal(classifyClone(clone(['w1'], 3), baseline), 'worsened');
  assert.equal(classifyClone(clone(['w1', 'w9'], 2), baseline), 'new');
  assert.equal(classifyClone(clone(['w1'], 2), null), 'new');
});

test('grava em ordem estável e lê de volta', () => {
  const root = mkdtempSync(join(tmpdir(), 'qc-base-'));
  assert.equal(readBaseline(root), null);
  const shuffled: Baseline = {
    ...baseline,
    violations: [{ rule: 'nesting', path: 'z.ts', name: 'f', value: 5 }, ...baseline.violations],
  };
  writeBaseline(root, shuffled);
  const text = readFileSync(join(root, 'quality/baseline.json'), 'utf8');
  assert.ok(text.endsWith('}\n'));
  assert.ok(text.indexOf('"a.ts"') < text.indexOf('"z.ts"'));
  assert.ok(text.indexOf('"api"') < text.indexOf('"web"'));
  writeBaseline(root, readBaseline(root)!);
  assert.equal(readFileSync(join(root, 'quality/baseline.json'), 'utf8'), text);
});

test('baseline ilegível é erro da ferramenta', () => {
  const root = mkdtempSync(join(tmpdir(), 'qc-base-'));
  mkdirSync(join(root, 'quality'));
  for (const content of ['{', '{"version": 2}']) {
    writeFileSync(join(root, 'quality/baseline.json'), content);
    assert.throws(() => readBaseline(root), (e: unknown) => e instanceof ToolError && /baseline\.json/.test(e.message));
  }
});
