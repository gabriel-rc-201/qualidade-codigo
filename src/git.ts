import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ToolError } from './types.ts';

export interface FileChange { added: Set<number>; deletedAfter: Set<number> }
export interface Diff {
  files: Map<string, FileChange>;
  renames: Map<string, string>; // novo → antigo
  deleted: Set<string>;
}

function run(root: string, args: string[]) {
  return spawnSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
}

function git(root: string, args: string[]): string {
  const result = run(root, args);
  if (result.error || result.status !== 0) {
    throw new ToolError(`git ${args[0]} falhou: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return result.stdout;
}

/** Na pipeline usa a base do merge request; na máquina, o ponto em comum com a branch principal. */
export function resolveBase(root: string, ref: string, env: NodeJS.ProcessEnv): string {
  const fromCi = env.CI_MERGE_REQUEST_DIFF_BASE_SHA;
  if (fromCi) {
    if (run(root, ['rev-parse', '--verify', '--quiet', `${fromCi}^{commit}`]).status !== 0) {
      throw new ToolError(`a base do merge request (${fromCi}) não está no clone: use GIT_DEPTH: "0"`);
    }
    return fromCi;
  }
  const result = run(root, ['merge-base', 'HEAD', ref]);
  if (result.status !== 0) {
    throw new ToolError(`não há ponto em comum entre HEAD e ${ref}: rode "git fetch" ou ajuste "base" no config.json`);
  }
  return result.stdout.trim();
}

const names = (output: string): string[] => output.split('\0').filter((name) => name !== '');

// link simbólico, repositório aninhado e afins não são arquivos de código.
const isFile = (root: string, path: string): boolean =>
  lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile() === true;

const untracked = (root: string): string[] =>
  names(git(root, ['ls-files', '-z', '--others', '--exclude-standard'])).filter((path) => isFile(root, path));

export function listFiles(root: string): string[] {
  const deleted = new Set(names(git(root, ['ls-files', '-z', '--deleted'])));
  const tracked = names(git(root, ['ls-files', '-z', '--cached']));
  return [...new Set([...tracked, ...untracked(root)])]
    .filter((name) => !deleted.has(name) && isFile(root, name))
    .sort();
}

/** Compara a base com a árvore de trabalho, para a máquina ver o que ainda não foi commitado. */
export function readDiff(root: string, base: string): Diff {
  const output = git(root, [
    'diff', '--unified=0', '--no-color', '--no-ext-diff', '--no-textconv', '--find-renames', '--relative',
    // fixos para a configuração de quem roda não mudar quais linhas contam como alteradas.
    '--inter-hunk-context=0', '--diff-algorithm=myers', '--indent-heuristic',
    '--src-prefix=a/', '--dst-prefix=b/', base, '--',
  ]);
  const diff = parseDiff(output);
  for (const path of untracked(root)) {
    const count = readFileSync(join(root, path), 'utf8').replace(/\n$/, '').split('\n').length;
    diff.files.set(path, { added: new Set(Array.from({ length: count }, (_, i) => i + 1)), deletedAfter: new Set() });
  }
  return diff;
}

function parseDiff(output: string): Diff {
  const diff: Diff = { files: new Map(), renames: new Map(), deleted: new Set() };
  let change: FileChange | undefined;
  let renamedFrom = '';
  let before = '';
  let inHeader = true; // depois do primeiro "@@", um "+++" é conteúdo, não cabeçalho

  for (const line of output.split('\n')) {
    if (line.startsWith('diff --git ')) {
      change = undefined;
      inHeader = true;
    } else if (inHeader && line.startsWith('rename from ')) {
      renamedFrom = line.slice('rename from '.length);
    } else if (inHeader && line.startsWith('rename to ')) {
      diff.renames.set(line.slice('rename to '.length), renamedFrom);
    } else if (inHeader && line.startsWith('--- a/')) {
      before = line.slice('--- a/'.length).replace(/\t$/, '');
    } else if (inHeader && line === '+++ /dev/null') {
      diff.deleted.add(before);
    } else if (inHeader && line.startsWith('+++ b/')) {
      // com espaço no nome, o git termina o caminho com um tab.
      change = { added: new Set(), deletedAfter: new Set() };
      diff.files.set(line.slice('+++ b/'.length).replace(/\t$/, ''), change);
    } else if (line.startsWith('@@ ')) {
      inHeader = false;
      const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!hunk || !change) continue;
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      if (count === 0) change.deletedAfter.add(start);
      else for (let i = 0; i < count; i++) change.added.add(start + i);
    }
  }
  return diff;
}

/** O trecho foi tocado: tem linha nova ou alterada, ou perdeu linhas no meio. */
export function touches(change: FileChange | undefined, start: number, end: number): boolean {
  if (!change) return false;
  for (const line of change.added) if (line >= start && line <= end) return true;
  for (const after of change.deletedAfter) if (after >= start && after < end) return true;
  return false;
}
