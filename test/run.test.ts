import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run } from '../src/run.ts';
import { commit, repository, write } from './helpers.ts';

const env: NodeJS.ProcessEnv = { ...process.env };
for (const name of Object.keys(env)) if (name.startsWith('CI_') || name === 'QUALITY_GITLAB_TOKEN') delete env[name];

mock.method(console, 'log', () => {});
mock.method(console, 'error', () => {});

const GO_COMMAND = 'cp ../amostras/go.out cover.out';
const TS_COMMAND = 'mkdir -p coverage && cp ../amostras/istanbul.json coverage/final.json';

function config(go = GO_COMMAND) {
  return JSON.stringify({
    base: 'main',
    areas: [
      { name: 'api', language: 'go', dir: 'api', include: ['**/*.go'], exclude: ['**/*_test.go'],
        test: { command: go, report: 'cover.out' } },
      { name: 'web', language: 'ts', dir: 'web', include: ['src/**/*.ts'], exclude: ['**/*.test.ts'],
        test: { command: TS_COMMAND, report: 'coverage/final.json' } },
    ],
  });
}

/** Projeto inventado com uma área Go e uma TypeScript e relatórios de cobertura prontos. */
function project(go = GO_COMMAND): string {
  const root = repository({
    '.gitignore': 'reports/\ncover.out\ncoverage/\n',
    'quality/config.json': config(go),
    'api/go.mod': 'module exemplo/api\n\ngo 1.24\n',
    'api/loja/preco.go': 'package loja\n\nfunc Total(itens []int) (soma int) {\n\tfor _, i := range itens {\n\t\tsoma += i\n\t}\n\treturn soma\n}\n',
    'web/src/soma.ts': 'export function soma(a: number, b: number): number {\n  return a + b;\n}\n',
  });
  write(root, {
    'amostras/go.out': 'mode: set\nexemplo/api/loja/preco.go:3.39,7.13 3 1\n',
    'amostras/istanbul.json': JSON.stringify({
      a: { path: join(root, 'web/src/soma.ts'), statementMap: { 0: { start: { line: 2 } } }, s: { 0: 1 } },
    }),
  });
  commit(root);
  return root;
}

const report = (root: string) => JSON.parse(readFileSync(join(root, 'reports/quality.json'), 'utf8'));
const markdown = (root: string) => readFileSync(join(root, 'reports/quality.md'), 'utf8');
const states = (root: string) => report(root).areas.map((a: { state: string }) => a.state);

/** Função com complexidade cognitiva 16. */
const complexa = `export function complexa(a: number): number {
  let n = 0;
${Array.from({ length: 16 }, (_, i) => `  if (a === ${i}) n += ${i};`).join('\n')}
  return n;
}
`;

test('ponto de partida seguido de nenhuma mudança não tem nada novo', async () => {
  const root = project();
  assert.equal(await run('baseline', root, env), 0);
  const baseline = JSON.parse(readFileSync(join(root, 'quality/baseline.json'), 'utf8'));
  assert.deepEqual(baseline.coverage, { api: 100, web: 100 });
  commit(root);

  assert.equal(await run('changed', root, env), 0);
  assert.equal(report(root).errors + report(root).warnings, 0);
  assert.match(markdown(root), /Nada de novo/);
});

test('violação nova sai no relatório e não muda o código de saída', async () => {
  const root = project();
  await run('baseline', root, env);
  commit(root);
  write(root, { 'web/src/complexa.ts': complexa });

  assert.equal(await run('changed', root, env), 0);
  assert.equal(report(root).errors, 1);
  assert.match(markdown(root), /Complexidade cognitiva \| `web\/src\/complexa\.ts:1` \| `complexa` \| 16/);
});

test('all acrescenta a lista completa', async () => {
  const root = project();
  write(root, { 'web/src/complexa.ts': complexa });
  commit(root);
  await run('baseline', root, env);
  commit(root);

  await run('all', root, env);
  assert.match(markdown(root), /Todas as violações do projeto[\s\S]*legado/);
  await run('changed', root, env);
  assert.doesNotMatch(markdown(root), /Todas as violações/);
});

test('teste que falha não usa o relatório antigo', async () => {
  const root = project('exit 1');
  write(root, { 'api/cover.out': 'mode: set\nexemplo/api/loja/preco.go:3.39,7.13 3 1\n' });
  assert.equal(await run('changed', root, env), 0);
  assert.deepEqual(states(root), ['unavailable', 'ok']);
});

test('teste que falha mas gera relatório fica incompleto e não vira ponto de partida', async () => {
  const root = project(`${GO_COMMAND}; exit 1`);
  assert.equal(await run('changed', root, env), 0);
  assert.deepEqual(states(root), ['incomplete', 'ok']);
  assert.equal(await run('baseline', root, env), 2);
  assert.ok(!existsSync(join(root, 'quality/baseline.json')));
});

test('o token não chega aos comandos do projeto', async () => {
  const root = project(`printenv QUALITY_GITLAB_TOKEN > vazou.txt; ${GO_COMMAND}`);
  assert.equal(await run('changed', root, { ...env, QUALITY_GITLAB_TOKEN: 'segredo' }), 0);
  assert.equal(readFileSync(join(root, 'api/vazou.txt'), 'utf8'), '');
});

test('ci sem token grava os relatórios e passa', async () => {
  const root = project();
  assert.equal(await run('ci', root, env), 0);
  assert.ok(existsSync(join(root, 'reports/quality.md')));
  assert.ok(existsSync(join(root, 'reports/quality.json')));
});

test('ci com token publica a nota; erro da API encerra com 2', async (t) => {
  const bodies: string[] = [];
  let status = 200;
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      if (request.method === 'POST') bodies.push(JSON.parse(body).body);
      response.writeHead(status).end(request.method === 'GET' ? '[]' : '{}');
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const root = project();
  const ci = {
    ...env,
    QUALITY_GITLAB_TOKEN: 'segredo',
    CI_API_V4_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v4`,
    CI_PROJECT_ID: '1',
    CI_MERGE_REQUEST_IID: '2',
  };

  assert.equal(await run('ci', root, ci), 0);
  assert.equal(bodies.length, 1);
  assert.match(bodies[0]!, /^<!-- qualidade-codigo -->/);
  status = 403;
  assert.equal(await run('ci', root, ci), 2);
});

test('configuração inválida e base inexistente encerram com 2', async () => {
  const root = project();
  write(root, { 'quality/config.json': '{}' });
  assert.equal(await run('changed', root, env), 2);
  write(root, { 'quality/config.json': config() });
  assert.equal(await run('changed', root, { ...env, CI_MERGE_REQUEST_DIFF_BASE_SHA: 'f'.repeat(40) }), 2);
});

test('a linha de comando roda o projeto de --root e mostra o uso quando o comando não existe', () => {
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const root = project();
  const ok = spawnSync(process.execPath, [cli, 'changed', '--root', root], { env, encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /## Qualidade do código/);
  const bad = spawnSync(process.execPath, [cli, 'tudo'], { env, encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /uso: node src\/cli\.ts/);
});
