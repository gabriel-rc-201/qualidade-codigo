import { BASELINE_PATH, classify, classifyClone } from './baseline.ts';
import type { Baseline, Status } from './baseline.ts';
import { measured, related } from './config.ts';
import { changedRatio, ratio, restrict } from './coverage.ts';
import type { LineCoverage, Ratio } from './coverage.ts';
import { duplicatedPercent } from './duplication.ts';
import type { Clone } from './duplication.ts';
import { touches } from './git.ts';
import type { Diff } from './git.ts';
import { findViolations } from './rules.ts';
import type { Violation } from './rules.ts';
import type { Config, FileMetrics, Level, RuleId } from './types.ts';

export const MARKER = '<!-- qualidade-codigo -->';
const LIMIT = 50;

export type AreaState = 'ok' | 'incomplete' | 'unavailable';

export interface ReportInput {
  version: string;
  base: string;
  full: boolean;
  config: Config;
  diff: Diff;
  files: FileMetrics[];
  clones: Clone[];
  baseline: Baseline | null;
  areas: { name: string; dir: string; state: AreaState; coverage: LineCoverage }[];
}

export type Item = Violation & { status: Status; previous?: number };
/** Falha que vale para o projeto ou para o MR inteiro, não para um trecho. */
export interface Check { rule: 'changed-coverage' | 'area-coverage' | 'duplication'; label: string; value: string; level: Level }
export interface Total { current: number | null; baseline: number | null; delta: number | null }

export interface Report {
  version: string;
  base: string;
  errors: number;
  warnings: number;
  notices: string[];
  rules: { label: string; limit: string; fresh: number; legacy: number; ignored: number }[];
  items: Item[]; // novas ou pioradas no que o MR tocou
  clones: (Omit<Clone, 'windows'> & { status: Status })[];
  checks: Check[];
  changed: Ratio & { uncovered: { path: string; lines: number[] }[] };
  areas: ({ name: string; state: AreaState } & Total)[];
  duplication: Total;
  all?: Item[];
}

const LABELS: Record<RuleId, string> = {
  cognitive: 'Complexidade cognitiva',
  cyclomatic: 'Complexidade ciclomática',
  'function-lines': 'Linhas por função',
  nesting: 'Aninhamento',
  params: 'Parâmetros',
  'file-lines': 'Linhas por arquivo',
};

const round = (value: number): number => Math.round(value * 100) / 100;

function total(current: number | null, before: number | undefined): Total {
  const rounded = current === null ? null : round(current);
  const delta = rounded === null || before === undefined ? null : round(rounded - before);
  return { current: rounded, baseline: before ?? null, delta };
}

const decimal = (value: number, places: number): string => value.toFixed(places).replace('.', ',');

/** Situação de cada violação e se o MR mexeu no trecho dela. */
function classifyAll(input: ReportInput): { items: (Item & { touched: boolean })[]; warnings: string[] } {
  const { violations, warnings } = findViolations(input.files, input.config.rules);
  const items = violations.map((violation) => {
    const change = input.diff.files.get(violation.path);
    const touched = violation.rule === 'file-lines' ? change !== undefined : touches(change, violation.line, violation.endLine);
    return { ...violation, ...classify(violation, input.baseline, input.diff.renames), touched };
  });
  return { items, warnings };
}

const isFresh = (status: Status): boolean => status === 'new' || status === 'worsened';

/** Arquivos que o MR mudou ou apagou. Os totais do projeto só são cobrados de quem mexeu neles. */
const changedPaths = (diff: Diff): string[] => [...diff.files.keys(), ...diff.deleted];

function areaReports(input: ReportInput) {
  const checks: Check[] = [];
  const notices: string[] = [];
  const usable: LineCoverage = new Map();
  const areas = input.areas.map((area) => {
    const coverage = restrict(area.coverage, input.files, input.config.coverageExclude);
    const current = area.state === 'unavailable' ? null : ratio(coverage, area.dir).percent;
    const result = { name: area.name, state: area.state, ...total(current, input.baseline?.coverage[area.name]) };
    if (area.state === 'ok') {
      for (const [path, lines] of coverage) usable.set(path, lines);
      const { tolerance, level } = input.config.coverage;
      const config = input.config.areas.find((candidate) => candidate.name === area.name);
      const touched = config !== undefined && changedPaths(input.diff).some((path) => related(config, path));
      if (touched && result.delta !== null && -result.delta > tolerance + 1e-9) {
        const value = `${decimal(result.current!, 1)}% (ponto de partida ${decimal(result.baseline!, 1)}%)`;
        checks.push({ rule: 'area-coverage', label: `Cobertura ${code(area.name)}`, value, level });
      }
    } else {
      const state = area.state === 'incomplete' ? 'incompleta' : 'indisponível';
      notices.push(`cobertura de ${code(area.name)} ${state}: os testes falharam ou não geraram relatório`);
    }
    return result;
  });
  return { areas, checks, notices, usable };
}

function ruleRows(config: Config, items: (Item & { touched: boolean })[], clones: Report['clones'], allClones: number): Report['rules'] {
  const rows = (Object.keys(LABELS) as RuleId[]).map((rule) => {
    const { max, warnAbove } = config.rules[rule];
    const own = items.filter((item) => item.rule === rule);
    const fresh = own.filter((item) => item.touched && isFresh(item.status)).length;
    const ignored = own.filter((item) => item.status === 'ignored').length;
    const limit = warnAbove === undefined ? `${max}` : `${max} (aviso > ${warnAbove})`;
    return { label: LABELS[rule], limit, fresh, ignored, legacy: own.length - fresh - ignored };
  });
  const { minLines, minTokens } = config.duplication;
  rows.push({
    label: 'Duplicação', limit: `≥ ${minLines} linhas e ${minTokens} tokens`,
    fresh: clones.length, ignored: 0, legacy: allClones - clones.length,
  });
  return rows;
}

export function buildReport(input: ReportInput): Report {
  const { config, diff, baseline } = input;
  const { items: everything, warnings } = classifyAll(input);
  const items = everything.filter((item) => item.touched && isFresh(item.status)).map(({ touched, ...item }) => item);
  const clones = input.clones
    .map(({ windows, ...clone }) => ({ ...clone, status: classifyClone({ ...clone, windows }, baseline) }))
    .filter((clone) => isFresh(clone.status))
    .filter((clone) => clone.occurrences.some((o) => touches(diff.files.get(o.path), o.startLine, o.endLine)));

  const { areas, checks, notices, usable } = areaReports(input);
  const changed = changedRatio(usable, diff);
  if (changed.percent !== null && changed.percent < config.coverage.changedMin - 1e-9) {
    const value = `${decimal(changed.percent, 1)}% (mínimo ${config.coverage.changedMin}%)`;
    checks.unshift({ rule: 'changed-coverage', label: 'Cobertura das linhas alteradas', value, level: config.coverage.level });
  }
  const duplication = total(duplicatedPercent(input.files, input.clones), baseline?.duplication);
  const codeChanged = changedPaths(diff).some((path) => config.areas.some((area) => measured(area, path)));
  if (codeChanged && duplication.delta !== null && duplication.delta > config.duplication.tolerance + 1e-9) {
    const value = `${decimal(duplication.current!, 2)}% (ponto de partida ${decimal(duplication.baseline!, 2)}%)`;
    checks.push({ rule: 'duplication', label: 'Duplicação total', value, level: config.duplication.level });
  }

  if (!baseline) notices.push('sem ponto de partida: tudo o que o MR toca conta como novo (rode o comando `baseline`)');
  if (diff.files.has(BASELINE_PATH)) notices.push(`este MR altera ${code(BASELINE_PATH)}: os valores novos já valem aqui`);

  const levels = [...items.map((i) => i.level), ...clones.map(() => config.duplication.level), ...checks.map((c) => c.level)];
  return {
    version: input.version,
    base: input.base,
    errors: levels.filter((level) => level === 'error').length,
    warnings: levels.filter((level) => level === 'warning').length,
    notices: [...notices, ...warnings],
    rules: ruleRows(config, everything, clones, input.clones.length),
    items: items.sort(bySeverity),
    clones,
    checks,
    changed,
    areas,
    duplication,
    ...(input.full ? { all: everything.map(({ touched, ...item }) => item).sort(bySeverity) } : {}),
  };
}

function bySeverity(a: Item, b: Item): number {
  return a.level.localeCompare(b.level) || a.path.localeCompare(b.path) || a.line - b.line;
}

/** Texto vindo do repositório dentro de crases, sem o que quebraria a tabela. */
function code(text: string): string {
  return `\`${text.replaceAll('`', "'").replaceAll('|', '¦').replace(/[\r\n]+/g, ' ')}\``;
}

const icon = (level: Level): string => (level === 'error' ? '❌' : '⚠️');

function capped<T>(values: T[], line: (value: T) => string, more: (rest: number) => string): string[] {
  const shown = values.slice(0, LIMIT).map(line);
  return values.length > LIMIT ? [...shown, more(values.length - LIMIT)] : shown;
}

const table = (header: string[], rows: string[]): string[] => [
  `| ${header.join(' | ')} |`,
  `|${header.map(() => '---').join('|')}|`,
  ...rows,
];
const row = (...cells: (string | number)[]): string => `| ${cells.join(' | ')} |`;

function valueText(item: Item): string {
  const value = item.status === 'worsened' ? `${item.previous} → ${item.value}` : `${item.value}`;
  return `${value} (limite ${item.limit})`;
}

const place = (item: Item): string => code(`${item.path}:${item.line}`);
const functionName = (item: Item): string => (item.name === '' ? '—' : code(item.name));

function freshSection(report: Report, duplicationLevel: Level): string[] {
  const rows = [
    ...report.checks.map((c) => row(icon(c.level), c.label, '—', '—', c.value)),
    ...report.items.map((i) => row(icon(i.level), LABELS[i.rule], place(i), functionName(i), valueText(i))),
    ...report.clones.map((c) => {
      const places = c.occurrences.map((o) => code(`${o.path}:${o.startLine}-${o.endLine}`)).join(', ');
      const what = c.status === 'worsened' ? 'mais cópias' : 'novo';
      return row(icon(duplicationLevel), 'Duplicação', places, '—', `${what} (${c.tokens} tokens)`);
    }),
  ];
  if (rows.length === 0) return [];
  const header = ['', 'Regra', 'Onde', 'Função', 'Valor'];
  return ['', '### Novas ou pioradas', '', ...table(header, capped(rows, (r) => r, (n) => `\ne mais ${n}`))];
}

/** `[2,3,4,9]` → `2–4, 9` */
function ranges(lines: number[]): string {
  const groups: [number, number][] = [];
  for (const line of lines) {
    const last = groups.at(-1);
    if (last && line === last[1] + 1) last[1] = line;
    else groups.push([line, line]);
  }
  return capped(groups, ([a, b]) => (a === b ? `${a}` : `${a}–${b}`), (n) => `e mais ${n}`).join(', ');
}

function uncoveredSection(report: Report): string[] {
  if (report.changed.uncovered.length === 0) return [];
  const files = capped(
    report.changed.uncovered,
    (file) => `- ${code(file.path)}: linhas ${ranges(file.lines)}`,
    (n) => `- e mais ${n} arquivo(s)`,
  );
  return ['', '### Código alterado sem cobertura', '', ...files];
}

function totalsSection(report: Report): string[] {
  const line = (label: string, t: Total, places: number) => {
    const percent = (v: number | null) => (v === null ? '—' : `${decimal(v, places)}%`);
    const delta = t.delta === null ? '—' : `${t.delta < 0 ? '' : '+'}${decimal(t.delta, places)} p.p.`;
    return row(label, percent(t.current), percent(t.baseline), delta);
  };
  const { percent, covered, total: lines } = report.changed;
  const changed = percent === null ? '—' : `${decimal(percent, 1)}% (${covered}/${lines})`;
  return [
    '', '### Totais do projeto', '',
    ...table(['', 'Atual', 'Ponto de partida', 'Diferença'], [
      row('Cobertura das linhas alteradas', changed, '—', '—'),
      ...report.areas.map((area) => line(`Cobertura ${code(area.name)}`, area, 1)),
      line('Duplicação', report.duplication, 2),
    ]),
  ];
}

function allSection(report: Report): string[] {
  if (!report.all) return [];
  const names: Record<Status, string> = { new: 'nova', worsened: 'piorada', legacy: 'legado', ignored: 'ignorada' };
  const rows = report.all.map((item) => {
    const status = item.ignoreReason === undefined ? names[item.status] : `ignorada: ${code(item.ignoreReason)}`;
    return row(icon(item.level), LABELS[item.rule], place(item), functionName(item), valueText(item), status);
  });
  const header = ['', 'Regra', 'Onde', 'Função', 'Valor', 'Situação'];
  return ['', '### Todas as violações do projeto', '', ...table(header, rows)];
}

function verdict(report: Report): string {
  if (report.errors + report.warnings === 0) return '**✅ Nada de novo**';
  const mark = report.errors > 0 ? '❌' : '⚠️';
  return `**${mark} ${report.errors} erro(s) e ${report.warnings} aviso(s) novos ou piorados**`;
}

export function renderMarkdown(report: Report): string {
  const duplicationLevel: Level = report.clones.length > 0 && report.errors === 0 ? 'warning' : 'error';
  return [
    MARKER,
    '## Qualidade do código',
    '',
    verdict(report),
    ...(report.notices.length > 0 ? ['', ...capped(report.notices, (n) => `> ⚠️ ${n}  `, (n) => `> e mais ${n} avisos`)] : []),
    '',
    ...table(
      ['Regra', 'Limite', 'Novas/pioradas', 'Legado', 'Ignoradas'],
      report.rules.map((r) => row(r.label, r.limit, r.fresh, r.legacy, r.ignored)),
    ),
    ...freshSection(report, duplicationLevel),
    ...uncoveredSection(report),
    ...totalsSection(report),
    ...allSection(report),
    '',
    `<sub>qualidade-codigo v${report.version} · base ${report.base.slice(0, 8)}</sub>`,
    '',
  ].join('\n');
}
