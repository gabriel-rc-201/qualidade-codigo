import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, matchesGlob, posix, resolve } from 'node:path';
import { BASELINE_PATH, readBaseline, writeBaseline } from './baseline.ts';
import type { Baseline } from './baseline.ts';
import { loadConfig } from './config.ts';
import { parseGoProfile, parseIstanbul, ratio, restrict } from './coverage.ts';
import type { LineCoverage } from './coverage.ts';
import { duplicatedPercent, findClones } from './duplication.ts';
import type { Clone } from './duplication.ts';
import { listFiles, readDiff, resolveBase } from './git.ts';
import { upsertNote } from './gitlab.ts';
import { measureGo } from './measure/go.ts';
import { measureTs } from './measure/ts.ts';
import { buildReport, renderMarkdown } from './report.ts';
import type { AreaState } from './report.ts';
import { findViolations } from './rules.ts';
import { ToolError } from './types.ts';
import type { AreaConfig, Config, FileMetrics } from './types.ts';

export type Command = 'ci' | 'all' | 'changed' | 'baseline';

const TOKEN = 'QUALITY_GITLAB_TOKEN';
const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

interface AreaResult { name: string; dir: string; state: AreaState; coverage: LineCoverage }

interface Measured { files: FileMetrics[]; clones: Clone[]; areas: AreaResult[] }

/** Código do projeto medido roda sem o token que comenta no merge request. */
function withoutToken(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { [TOKEN]: _, ...rest } = env;
  return rest;
}

/** Roda um comando do config.json; a saída vai direto para o terminal. */
function shell(command: string, cwd: string, env: NodeJS.ProcessEnv): boolean {
  console.log(`$ ${command}`);
  const result = spawnSync(command, { shell: true, cwd, env, stdio: ['ignore', 'inherit', 'inherit'] });
  return result.status === 0;
}

function moduleName(dir: string): string {
  const path = join(dir, 'go.mod');
  const name = existsSync(path) ? /^module\s+(\S+)/m.exec(readFileSync(path, 'utf8'))?.[1] : undefined;
  if (!name) throw new ToolError(`área Go sem "module" em ${path}`);
  return name;
}

function readCoverage(root: string, area: AreaConfig, report: string): LineCoverage {
  const text = readFileSync(report, 'utf8');
  return area.language === 'go'
    ? parseGoProfile(text, moduleName(join(root, area.dir)), area.dir)
    : parseIstanbul(JSON.parse(text), root);
}

/** Apaga o relatório antigo, roda os testes e lê o que saiu. */
function testArea(root: string, area: AreaConfig, command: Command, env: NodeJS.ProcessEnv): AreaResult {
  const dir = join(root, area.dir);
  if (!existsSync(dir)) throw new ToolError(`a pasta da área ${area.name} não existe: ${area.dir}`);
  const report = join(dir, area.test.report);
  rmSync(report, { force: true });

  const ready = command !== 'ci' || !area.test.setup || shell(area.test.setup, dir, env);
  const passed = ready && shell(area.test.command, dir, env);
  const result: AreaResult = { name: area.name, dir: area.dir, state: 'unavailable', coverage: new Map() };
  if (!existsSync(report)) return result;
  try {
    return { ...result, state: passed ? 'ok' : 'incomplete', coverage: readCoverage(root, area, report) };
  } catch (error) {
    // testes interrompidos podem deixar o relatório pela metade.
    if (!passed) return result;
    throw new ToolError(`relatório de cobertura ilegível em ${area.test.report}: ${(error as Error).message}`);
  }
}

function areaFiles(all: string[], area: AreaConfig): string[] {
  return all.filter((path) => {
    const inside = area.dir === '.' ? path : posix.relative(area.dir, path);
    if (inside.startsWith('../')) return false;
    return area.include.some((g) => matchesGlob(inside, g)) && !area.exclude.some((g) => matchesGlob(inside, g));
  });
}

function measure(root: string, config: Config, env: NodeJS.ProcessEnv): FileMetrics[] {
  const all = listFiles(root);
  return config.areas.flatMap((area) => {
    const files = areaFiles(all, area);
    if (area.language === 'go') return measureGo(root, files, env);
    return files.map((path) => measureTs(path, readFileSync(join(root, path), 'utf8')));
  });
}

const round = (value: number): number => Math.round(value * 100) / 100;

function saveBaseline(root: string, config: Config, { files, clones, areas }: Measured): void {
  const failed = areas.filter((area) => area.state !== 'ok').map((area) => area.name);
  if (failed.length > 0) throw new ToolError(`o ponto de partida exige testes passando; falharam: ${failed.join(', ')}`);

  const coverage = areas.flatMap((area) => {
    const { percent } = ratio(restrict(area.coverage, files, config.coverageExclude), area.dir);
    return percent === null ? [] : [[area.name, round(percent)] as const];
  });
  const baseline: Baseline = {
    version: 1,
    violations: findViolations(files, config.rules)
      .violations.filter((v) => v.ignoreReason === undefined)
      .map(({ rule, path, name, value }) => ({ rule, path, name, value })),
    clones: clones.map((c) => ({ fingerprint: c.fingerprint, occurrences: c.occurrences.length })),
    duplication: round(duplicatedPercent(files, clones)),
    coverage: Object.fromEntries(coverage),
  };
  writeBaseline(root, baseline);
  console.log(`${BASELINE_PATH}: ${baseline.violations.length} violações e ${baseline.clones.length} clones registrados`);
}

async function publish(env: NodeJS.ProcessEnv, body: string): Promise<void> {
  const token = env[TOKEN];
  const mrIid = env.CI_MERGE_REQUEST_IID;
  if (!token || !mrIid) {
    const missing = token ? 'não é uma pipeline de merge request' : `${TOKEN} não está definido`;
    console.log(`aviso: ${missing}; o relatório não foi publicado`);
    return;
  }
  const projectId = env.CI_MERGE_REQUEST_PROJECT_ID ?? env.CI_PROJECT_ID ?? '';
  const done = await upsertNote({ apiUrl: env.CI_API_V4_URL ?? '', projectId, mrIid, token, body });
  console.log(done === 'created' ? 'comentário criado no merge request' : 'comentário do merge request atualizado');
}

async function execute(command: Command, root: string, env: NodeJS.ProcessEnv): Promise<void> {
  const config = loadConfig(root);
  const clean = withoutToken(env);
  const areas = config.areas.map((area) => testArea(root, area, command, clean));
  const files = measure(root, config, clean);
  const clones = findClones(files, config.duplication);
  if (command === 'baseline') return saveBaseline(root, config, { files, clones, areas });

  const base = resolveBase(root, config.base, env);
  const report = buildReport({
    version: VERSION, base, full: command === 'all', config, files, clones, areas,
    diff: readDiff(root, base), baseline: readBaseline(root),
  });
  const markdown = renderMarkdown(report);
  mkdirSync(join(root, 'reports'), { recursive: true });
  writeFileSync(join(root, 'reports/quality.md'), markdown);
  writeFileSync(join(root, 'reports/quality.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(markdown);
  if (command === 'ci') await publish(env, markdown);
}

/** 0 = rodou (com ou sem violações); 2 = a própria ferramenta falhou. */
export async function run(command: Command, root: string, env: NodeJS.ProcessEnv): Promise<number> {
  try {
    await execute(command, resolve(root), env);
    return 0;
  } catch (error) {
    console.error(error instanceof ToolError ? `erro: ${error.message}` : error);
    return 2;
  }
}
