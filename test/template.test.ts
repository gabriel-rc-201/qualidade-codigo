import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const template = read('templates/quality.yml');
const { version, engines } = JSON.parse(read('package.json'));

test('o template clona a versão principal da ferramenta', () => {
  assert.match(template, new RegExp(`^ {2}QUALITY_VERSION: v${version.split('.')[0]}$`, 'm'));
  assert.match(template, /^ {2}QUALITY_TOOL_SHA: ""$/m);
});

test('roda só em merge request, com o histórico inteiro e guardando os relatórios', () => {
  assert.match(template, /GIT_DEPTH: "0"/);
  assert.match(template, /if: \$CI_PIPELINE_SOURCE == "merge_request_event"/);
  assert.match(template, /when: always\n {4}paths:\n {6}- reports\//);
  assert.match(template, /cli\.ts ci$/m);
});

test('instalar dependências não enxerga o token', () => {
  const installs = template.split('\n').filter((line) => line.includes('npm ci'));
  assert.ok(installs.length > 0);
  for (const line of installs) assert.match(line, /env -u QUALITY_GITLAB_TOKEN npm ci/);
});

test('o Node da pipeline é conferido pelo hash e atende ao package.json', () => {
  assert.match(template, /^ {2}QUALITY_NODE_SHA256: [0-9a-f]{64}$/m);
  assert.match(template, /sha256sum -c -/);
  const node = /^ {2}QUALITY_NODE_VERSION: "(\d+)/m.exec(template)?.[1];
  assert.equal(`>=${node}`, engines.node);
});

test('duas pipelines do mesmo merge request não comentam ao mesmo tempo', () => {
  assert.match(template, /^ {2}resource_group: quality-\$CI_MERGE_REQUEST_IID$/m);
  assert.match(template, /^ {2}interruptible: true$/m);
});
