import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ToolError } from '../types.ts';
import type { FileMetrics } from '../types.ts';

const GOMETER = fileURLToPath(new URL('../../gometer', import.meta.url));

export function measureGo(root: string, files: string[], env: NodeJS.ProcessEnv = process.env): FileMetrics[] {
  if (files.length === 0) return [];
  const run = spawnSync('go', ['run', '.'], {
    cwd: GOMETER,
    input: JSON.stringify({ root: resolve(root), files }),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    // um go.work do projeto medido não pode mudar como o medidor compila.
    env: { ...env, GOWORK: 'off' },
  });
  if (run.error || run.status !== 0) {
    throw new ToolError(`medidor de Go falhou: ${run.error?.message ?? run.stderr.trim()}`);
  }
  return (JSON.parse(run.stdout) as { files: FileMetrics[] }).files;
}
