import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ToolError } from './types.ts';
import type { AreaConfig, Config, RuleId } from './types.ts';

export const CONFIG_PATH = 'quality/config.json';

type Json = Record<string, unknown>;

function defaults(): Omit<Config, 'areas'> {
  return {
    base: 'origin/main',
    coverageExclude: [],
    rules: {
      cognitive: { max: 15, level: 'error' },
      cyclomatic: { max: 20, warnAbove: 10, level: 'error' },
      'function-lines': { max: 80, level: 'error' },
      nesting: { max: 4, level: 'error' },
      params: { max: 4, level: 'warning' },
      'file-lines': { max: 500, level: 'warning' },
    },
    duplication: { minLines: 10, minTokens: 70, tolerance: 0.1, level: 'error' },
    coverage: { changedMin: 80, tolerance: 0.5, level: 'error' },
  };
}

function fail(field: string, expected: string): never {
  throw new ToolError(`${CONFIG_PATH}: ${field} ${expected}`);
}

function object(value: unknown, field: string): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(field, 'deve ser um objeto');
  return value as Json;
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value === '') fail(field, 'deve ser um texto não vazio');
  return value;
}

function texts(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) fail(field, 'deve ser uma lista de textos');
  return value as string[];
}

function area(value: unknown, index: number): AreaConfig {
  const at = `areas[${index}]`;
  const raw = object(value, at);
  const language = text(raw.language, `${at}.language`);
  if (language !== 'go' && language !== 'ts') fail(`${at}.language`, 'deve ser "go" ou "ts"');
  const run = object(raw.test, `${at}.test`);
  return {
    name: text(raw.name, `${at}.name`),
    language,
    dir: text(raw.dir, `${at}.dir`),
    include: texts(raw.include, `${at}.include`),
    exclude: raw.exclude === undefined ? [] : texts(raw.exclude, `${at}.exclude`),
    test: {
      setup: run.setup === undefined ? undefined : text(run.setup, `${at}.test.setup`),
      command: text(run.command, `${at}.test.command`),
      report: text(run.report, `${at}.test.report`),
    },
  };
}

/** Copia para `target` os campos informados, conferindo que cada um existe e tem o tipo esperado. */
function override(target: object, value: unknown, field: string): void {
  const fields = target as Json;
  for (const [key, given] of Object.entries(object(value, field))) {
    const at = `${field}.${key}`;
    if (!(key in fields)) fail(at, 'não existe');
    if (key === 'level' && given !== 'error' && given !== 'warning') fail(at, 'deve ser "error" ou "warning"');
    if (key !== 'level' && typeof given !== 'number') fail(at, 'deve ser um número');
    fields[key] = given;
  }
}

function parse(root: string): Json {
  try {
    return object(JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf8')), 'o conteúdo');
  } catch (error) {
    if (error instanceof ToolError) throw error;
    throw new ToolError(`não foi possível ler ${CONFIG_PATH}: ${(error as Error).message}`);
  }
}

export function loadConfig(root: string): Config {
  const raw = parse(root);
  const base = defaults();
  if (!Array.isArray(raw.areas) || raw.areas.length === 0) fail('areas', 'deve listar ao menos uma área');

  for (const [rule, value] of Object.entries(raw.rules === undefined ? {} : object(raw.rules, 'rules'))) {
    if (!(rule in base.rules)) fail(`rules.${rule}`, 'não existe');
    override(base.rules[rule as RuleId], value, `rules.${rule}`);
  }
  if (raw.duplication !== undefined) override(base.duplication, raw.duplication, 'duplication');
  if (raw.coverage !== undefined) override(base.coverage, raw.coverage, 'coverage');

  return {
    ...base,
    base: raw.base === undefined ? base.base : text(raw.base, 'base'),
    coverageExclude: raw.coverageExclude === undefined ? [] : texts(raw.coverageExclude, 'coverageExclude'),
    areas: raw.areas.map(area),
  };
}
