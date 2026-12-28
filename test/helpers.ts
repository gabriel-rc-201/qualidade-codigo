import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export function git(root: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=teste', '-c', 'user.email=teste@exemplo.invalid'];
  return execFileSync('git', [...identity, ...args], { cwd: root, encoding: 'utf8' }).trim();
}

/** `null` apaga o arquivo. */
export function write(root: string, files: Record<string, string | null>): void {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    if (content === null) rmSync(full);
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
}

export function commit(root: string): string {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'alteração', '--allow-empty');
  return git(root, 'rev-parse', 'HEAD');
}

export function repository(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'qc-repo-'));
  git(root, 'init', '-q', '-b', 'main');
  write(root, files);
  commit(root);
  return root;
}
