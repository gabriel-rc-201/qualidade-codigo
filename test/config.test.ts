import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { ToolError } from '../src/types.ts';

const area = {
  name: 'api',
  language: 'go',
  dir: 'api',
  include: ['**/*.go'],
  test: { command: 'go test ./...', report: 'cover.out' },
};

function project(config?: unknown): string {
  const root = mkdtempSync(join(tmpdir(), 'qc-config-'));
  if (config !== undefined) {
    mkdirSync(join(root, 'quality'));
    writeFileSync(join(root, 'quality/config.json'), typeof config === 'string' ? config : JSON.stringify(config));
  }
  return root;
}

const failsWith = (root: string, text: RegExp) =>
  assert.throws(() => loadConfig(root), (e: unknown) => e instanceof ToolError && text.test(e.message));

test('sem quality/config.json cita o caminho', () => {
  failsWith(project(), /quality\/config\.json/);
});

test('JSON inválido é erro da ferramenta', () => {
  failsWith(project('{'), /quality\/config\.json/);
});

test('só com areas recebe os limites padrão', () => {
  const config = loadConfig(project({ areas: [area] }));
  assert.equal(config.base, 'origin/main');
  assert.deepEqual(config.coverageExclude, []);
  assert.deepEqual(config.areas[0]?.exclude, []);
  assert.deepEqual(config.rules, {
    cognitive: { max: 15, level: 'error' },
    cyclomatic: { max: 20, warnAbove: 10, level: 'error' },
    'function-lines': { max: 80, level: 'error' },
    nesting: { max: 4, level: 'error' },
    params: { max: 4, level: 'warning' },
    'file-lines': { max: 500, level: 'warning' },
  });
  assert.deepEqual(config.duplication, { minLines: 10, minTokens: 70, tolerance: 0.1, level: 'error' });
  assert.deepEqual(config.coverage, { changedMin: 80, tolerance: 0.5, level: 'error' });
});

test('sobrepõe só o campo informado', () => {
  const config = loadConfig(project({ areas: [area], rules: { params: { max: 6 } }, coverage: { changedMin: 60 } }));
  assert.deepEqual(config.rules.params, { max: 6, level: 'warning' });
  assert.deepEqual(config.coverage, { changedMin: 60, tolerance: 0.5, level: 'error' });
});

test('campo inválido é citado na mensagem', () => {
  failsWith(project({ areas: [] }), /areas/);
  failsWith(project({ areas: [{ ...area, test: { report: 'cover.out' } }] }), /areas\[0\]\.test\.command/);
  failsWith(project({ areas: [{ ...area, language: 'php' }] }), /areas\[0\]\.language/);
  failsWith(project({ areas: [{ ...area, include: 'src' }] }), /areas\[0\]\.include/);
  failsWith(project({ areas: [area], rules: { beleza: { max: 1 } } }), /rules\.beleza/);
  failsWith(project({ areas: [area], rules: { params: { max: 'muitos' } } }), /rules\.params\.max/);
  failsWith(project({ areas: [area], rules: { params: { level: 'grave' } } }), /rules\.params\.level/);
});

test('a pasta da área é normalizada', () => {
  const dirs = ['api/', './api', './', '.'].map((dir) => loadConfig(project({ areas: [{ ...area, dir }] })).areas[0]?.dir);
  assert.deepEqual(dirs, ['api', 'api', '.', '.']);
});
