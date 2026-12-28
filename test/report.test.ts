import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Baseline } from '../src/baseline.ts';
import { loadConfig } from '../src/config.ts';
import { buildReport, MARKER, renderMarkdown } from '../src/report.ts';
import type { ReportInput } from '../src/report.ts';
import type { FileMetrics, FunctionMetric } from '../src/types.ts';

const root = mkdtempSync(join(tmpdir(), 'qc-report-'));
mkdirSync(join(root, 'quality'));
writeFileSync(join(root, 'quality/config.json'), JSON.stringify({
  areas: [{ name: 'api', language: 'go', dir: 'api', include: ['**'], test: { command: 'true', report: 'r' } }],
  // os arquivos inventados aqui têm 1000 linhas; o limite de tamanho não é o assunto destes testes.
  rules: { 'file-lines': { max: 100_000 } },
}));
const config = loadConfig(root);

const fn = (values: Partial<FunctionMetric> = {}): FunctionMetric => ({
  name: 'f', line: 10, endLine: 20, cyclomatic: 1, cognitive: 16, lines: 5, nesting: 0, params: 0,
  paramsExempt: false, ignores: [], ...values,
});
/** Arquivo com 1000 linhas de código, todas instrumentáveis. */
const file = (path: string, functions: FunctionMetric[] = []): FileMetrics => ({
  path, functions,
  codeLines: Array.from({ length: 1000 }, (_, i) => i + 1),
  tokens: Array.from({ length: 1000 }, (_, i) => ({ line: i + 1, text: 'x' })),
});
const changed = (path: string, ...lines: number[]) => ({
  files: new Map([[path, { added: new Set(lines), deletedAfter: new Set<number>() }]]),
  renames: new Map<string, string>(),
  deleted: new Set<string>(),
});
const coverage = (path: string, covered: number, total: number) =>
  new Map([[path, new Map(Array.from({ length: total }, (_, i) => [i + 1, i < covered]))]]);
const baseline: Baseline = { version: 1, violations: [], clones: [], duplication: 0, coverage: { api: 50 } };

function input(values: Partial<ReportInput> = {}): ReportInput {
  return {
    version: '9.9.9', base: 'abcdef1234567890', full: false, config, baseline,
    diff: changed('api/a.go', 500),
    files: [file('api/a.go')],
    clones: [],
    areas: [{ name: 'api', dir: 'api', state: 'ok', coverage: coverage('api/a.go', 600, 1000) }],
    ...values,
  };
}
const render = (values: Partial<ReportInput> = {}) => renderMarkdown(buildReport(input(values)));

test('só lista o que o MR tocou', () => {
  const files = [file('api/a.go', [fn()]), file('api/b.go', [fn({ name: 'intocada' })])];
  const text = render({ files, diff: changed('api/a.go', 12) });
  assert.match(text, /❌ 1 erro\(s\) e \d aviso\(s\)/);
  assert.match(text, /`api\/a\.go:10` \| `f` \| 16 \(limite 15\)/);
  assert.doesNotMatch(text, /intocada/);
  // a outra continua contada, como legado.
  assert.match(text, /Complexidade cognitiva \| 15 \| 1 \| 1 \| 0 \|/);
});

test('função alterada fora do intervalo não entra', () => {
  assert.equal(buildReport(input({ files: [file('api/a.go', [fn()])], diff: changed('api/a.go', 30) })).items.length, 0);
});

test('piorada mostra antes e agora', () => {
  const known: Baseline = { ...baseline, violations: [{ rule: 'cognitive', path: 'api/a.go', name: 'f', value: 16 }] };
  const files = [file('api/a.go', [fn({ cognitive: 18 })])];
  assert.match(render({ files, diff: changed('api/a.go', 12), baseline: known }), /16 → 18 \(limite 15\)/);
});

test('sem violação diz que não há nada novo e mostra os totais', () => {
  const text = render();
  assert.ok(text.startsWith(MARKER));
  assert.match(text, /✅ Nada de novo/);
  assert.match(text, /Cobertura `api` \| 60,0% \| 50,0% \| \+10,0 p\.p\./);
  assert.match(text, /Duplicação \| 0,00% \| 0,00% \| \+0,00 p\.p\./);
  assert.match(text, /qualidade-codigo v9\.9\.9 · base abcdef12/);
});

test('mudança sem código não vira NaN nem 0%', () => {
  const text = render({ diff: changed('README.md', 1) });
  assert.match(text, /Cobertura das linhas alteradas \| — \|/);
  assert.match(text, /Nada de novo/);
  assert.doesNotMatch(text, /NaN|null|undefined/);
});

test('cobertura das linhas alteradas: 79,9% é erro e 80% não', () => {
  const lines = Array.from({ length: 1000 }, (_, i) => i + 1);
  const at = (covered: number) =>
    buildReport(input({
      diff: changed('api/a.go', ...lines), baseline: null,
      areas: [{ name: 'api', dir: 'api', state: 'ok', coverage: coverage('api/a.go', covered, 1000) }],
    }));
  assert.equal(at(799).errors, 1);
  assert.equal(at(800).errors, 0);
  assert.match(renderMarkdown(at(799)), /`api\/a\.go`: linhas 800–1000/);
});

test('queda da cobertura da área: 0,6 p.p. é erro e 0,5 não', () => {
  const at = (covered: number) =>
    buildReport(input({ areas: [{ name: 'api', dir: 'api', state: 'ok', coverage: coverage('api/a.go', covered, 1000) }] }));
  const counted = (covered: number) => at(covered).checks.filter((c) => c.rule === 'area-coverage').length;
  assert.equal(counted(494), 1);
  assert.equal(counted(495), 0);
});

test('duplicação: +0,11 é erro e +0,1 não', () => {
  const clones = [{
    fingerprint: 'abc', tokens: 80, windows: ['w'],
    occurrences: [{ path: 'api/a.go', startLine: 1, endLine: 10 }, { path: 'api/a.go', startLine: 21, endLine: 30 }],
  }]; // 20 de 1000 linhas = 2%
  const failed = (duplication: number) =>
    buildReport(input({ clones, baseline: { ...baseline, duplication } })).checks.filter((c) => c.rule === 'duplication').length;
  assert.equal(failed(1.89), 1);
  assert.equal(failed(1.9), 0);
});

test('clone novo aparece só se o MR tocou uma das cópias', () => {
  const clones = [{
    fingerprint: 'abc', tokens: 80, windows: ['w'],
    occurrences: [{ path: 'api/a.go', startLine: 1, endLine: 10 }, { path: 'api/b.go', startLine: 1, endLine: 10 }],
  }];
  const files = [file('api/a.go'), file('api/b.go')];
  const touched = render({ clones, files, diff: changed('api/b.go', 5), baseline: null });
  assert.match(touched, /Duplicação \| `api\/a\.go:1-10`, `api\/b\.go:1-10`/);
  assert.equal(buildReport(input({ clones, files, diff: changed('api/b.go', 50) })).clones.length, 0);
});

test('área incompleta avisa e não acusa queda', () => {
  const report = buildReport(input({
    areas: [{ name: 'api', dir: 'api', state: 'incomplete', coverage: coverage('api/a.go', 1, 1000) }],
  }));
  assert.equal(report.errors, 0);
  assert.match(renderMarkdown(report), /cobertura de `api` incompleta/);
});

test('área sem relatório fica indisponível', () => {
  const text = render({ areas: [{ name: 'api', dir: 'api', state: 'unavailable', coverage: new Map() }] });
  assert.match(text, /cobertura de `api` indisponível/);
  assert.match(text, /Cobertura `api` \| — \| 50,0% \| — \|/);
});

test('avisa baseline alterado e falta de ponto de partida', () => {
  assert.match(render({ diff: changed('quality/baseline.json', 1) }), /altera `quality\/baseline\.json`/);
  assert.match(render({ baseline: null }), /sem ponto de partida/);
  assert.doesNotMatch(render(), /baseline/);
});

test('corta a lista em 50', () => {
  const functions = Array.from({ length: 60 }, (_, i) => fn({ name: `f${i}` }));
  const text = render({ files: [file('api/a.go', functions)], diff: changed('api/a.go', 12) });
  assert.equal(text.split('\n').filter((line) => line.startsWith('| ❌ |')).length, 50);
  assert.match(text, /e mais 10/);
});

test('nome com crase, barra vertical e quebra de linha não quebra a tabela', () => {
  const files = [file('api/a.go', [fn({ name: 'a`|b\nc' })])];
  const row = render({ files, diff: changed('api/a.go', 12) }).split('\n').find((line) => line.startsWith('| ❌ |'));
  assert.equal(row?.split('|').length, 7);
  assert.equal(row?.split('`').length, 5);
});

test('completo lista também o legado', () => {
  const files = [file('api/b.go', [fn({ name: 'intocada' })])];
  assert.match(render({ files, full: true }), /Todas as violações do projeto[\s\S]*`intocada`/);
});

test('ponto de partida velho não culpa um MR que não mexeu no código', () => {
  const clones = [{
    fingerprint: 'abc', tokens: 80, windows: ['w'],
    occurrences: [{ path: 'api/a.go', startLine: 1, endLine: 10 }, { path: 'api/a.go', startLine: 21, endLine: 30 }],
  }];
  const stale: Baseline = { ...baseline, coverage: { api: 90 }, duplication: 0 };
  const rules = (diff: ReportInput['diff']) =>
    buildReport(input({ clones, baseline: stale, diff })).checks.map((c) => c.rule).sort();

  assert.deepEqual(rules(changed('docs/LEIAME.md', 1)), []);
  assert.deepEqual(rules(changed('api/a.go', 500)), ['area-coverage', 'duplication']);
  assert.deepEqual(rules({ ...changed('docs/x.md', 1), deleted: new Set(['api/b.go']) }), ['area-coverage', 'duplication']);
});
