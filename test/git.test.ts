import assert from 'node:assert/strict';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { listFiles, readDiff, resolveBase, touches } from '../src/git.ts';
import { ToolError } from '../src/types.ts';
import { commit, git, repository, write } from './helpers.ts';

const lines = (...values: string[]) => values.map((v) => `${v}\n`).join('');
const numbered = lines('1', '2', '3', '4', '5', '6', '7', '8', '9', '10');
const sets = (change: { added: Set<number>; deletedAfter: Set<number> } | undefined) =>
  change && { added: [...change.added], deletedAfter: [...change.deletedAfter] };

test('linhas editadas, inseridas e apagadas', () => {
  const root = repository({ 'a.ts': numbered });
  write(root, { 'a.ts': lines('1', 'dois', '3', 'novo', '4', '5', '6', '7', '10') });
  assert.deepEqual(sets(readDiff(root, 'HEAD').files.get('a.ts')), { added: [2, 4], deletedAfter: [8] });
});

test('vê o commit e o que ainda não foi commitado', () => {
  const root = repository({ 'a.ts': numbered });
  const base = git(root, 'rev-parse', 'HEAD');
  write(root, { 'a.ts': `${numbered}11\n` });
  commit(root);
  write(root, { 'a.ts': `zero\n${numbered}11\n`, 'novo.ts': 'a\nb\n' });
  const diff = readDiff(root, base);
  assert.deepEqual(sets(diff.files.get('a.ts')), { added: [1, 12], deletedAfter: [] });
  assert.deepEqual(sets(diff.files.get('novo.ts')), { added: [1, 2], deletedAfter: [] });
});

test('caminho com espaço e acento', () => {
  const root = repository({ 'diretório com espaço/ação.ts': numbered });
  write(root, { 'diretório com espaço/ação.ts': `${numbered}11\n` });
  assert.deepEqual([...readDiff(root, 'HEAD').files.keys()], ['diretório com espaço/ação.ts']);
  assert.deepEqual(listFiles(root), ['diretório com espaço/ação.ts']);
});

test('configuração de prefixo do usuário não muda o resultado', () => {
  for (const option of ['diff.noprefix', 'diff.mnemonicPrefix']) {
    const root = repository({ 'b/a.ts': numbered });
    git(root, 'config', option, 'true');
    write(root, { 'b/a.ts': `${numbered}11\n` });
    assert.deepEqual([...readDiff(root, 'HEAD').files.keys()], ['b/a.ts'], option);
  }
});

test('conteúdo que parece cabeçalho de diff não muda de arquivo', () => {
  const root = repository({ 'a.ts': numbered });
  write(root, { 'a.ts': `++ b/outro.ts\n${numbered}` });
  assert.deepEqual([...readDiff(root, 'HEAD').files.keys()], ['a.ts']);
});

test('rename puro e arquivo apagado', () => {
  const root = repository({ 'velho.ts': numbered, 'fora.ts': numbered.replaceAll('1', 'x') });
  git(root, 'mv', 'velho.ts', 'novo.ts');
  write(root, { 'fora.ts': null });
  const diff = readDiff(root, 'HEAD');
  assert.deepEqual([...diff.renames], [['novo.ts', 'velho.ts']]);
  assert.equal(diff.files.size, 0);
  assert.deepEqual([...diff.deleted], ['fora.ts']);
  assert.deepEqual(listFiles(root), ['novo.ts']);
});

test('respeita o .gitignore', () => {
  const root = repository({ '.gitignore': 'saida/\n' });
  write(root, { 'saida/a.ts': 'a\n', 'b.ts': 'b\n' });
  assert.deepEqual(listFiles(root), ['.gitignore', 'b.ts']);
  assert.ok(!readDiff(root, 'HEAD').files.has('saida/a.ts'));
});

test('base do CI ou ponto em comum com a branch principal', () => {
  const root = repository({ 'a.ts': numbered });
  const start = git(root, 'rev-parse', 'HEAD');
  git(root, 'checkout', '-q', '-b', 'feature');
  write(root, { 'a.ts': `${numbered}11\n` });
  const head = commit(root);
  assert.equal(resolveBase(root, 'main', {}), start);
  assert.equal(resolveBase(root, 'main', { CI_MERGE_REQUEST_DIFF_BASE_SHA: head }), head);
  const missing = { CI_MERGE_REQUEST_DIFF_BASE_SHA: '0123456789012345678901234567890123456789' };
  assert.throws(() => resolveBase(root, 'main', missing), (e: unknown) => e instanceof ToolError && /GIT_DEPTH/.test(e.message));
  assert.throws(() => resolveBase(root, 'não-existe', {}), (e: unknown) => e instanceof ToolError && /não-existe/.test(e.message));
});

test('touches: linha alterada ou remoção dentro do intervalo', () => {
  const change = { added: new Set([5]), deletedAfter: new Set([20]) };
  assert.equal(touches(change, 1, 5), true);
  assert.equal(touches(change, 6, 9), false);
  assert.equal(touches(change, 18, 25), true);
  assert.equal(touches(change, 10, 20), false); // apagou logo depois do fim
  assert.equal(touches(change, 21, 25), false); // apagou logo antes do começo
  assert.equal(touches(undefined, 1, 99), false);
});

test('link simbólico, link quebrado e repositório aninhado não rastreados são pulados', () => {
  const root = repository({ 'a.ts': numbered, 'pasta/x.ts': '1\n' });
  symlinkSync(join(root, 'pasta'), join(root, 'atalho'));
  symlinkSync(join(root, 'nada'), join(root, 'quebrado.ts'));
  write(root, { 'dentro/b.ts': 'b\n' });
  git(join(root, 'dentro'), 'init', '-q');
  assert.deepEqual(listFiles(root), ['a.ts', 'pasta/x.ts']);
  assert.equal(readDiff(root, 'HEAD').files.size, 0);
});

test('opções de diff do usuário não mudam as linhas alteradas', () => {
  const root = repository({ 'a.ts': numbered });
  git(root, 'config', 'diff.interHunkContext', '5');
  git(root, 'config', 'diff.algorithm', 'histogram');
  write(root, { 'a.ts': lines('1', '2', '3', '4', 'cinco', '6', '7', '8', 'nove', '10') });
  assert.deepEqual(sets(readDiff(root, 'HEAD').files.get('a.ts')), { added: [5, 9], deletedAfter: [] });
});
