import type { Config, FileMetrics, FunctionMetric, FunctionRuleId, Level, RuleId } from './types.ts';

export interface Violation {
  rule: RuleId;
  level: Level;
  path: string;
  name: string; // vazio em regras de arquivo
  line: number;
  endLine: number;
  value: number;
  limit: number;
  ignoreReason?: string;
}

const METRICS: Record<FunctionRuleId, (fn: FunctionMetric) => number> = {
  cognitive: (fn) => fn.cognitive,
  cyclomatic: (fn) => fn.cyclomatic,
  'function-lines': (fn) => fn.lines,
  nesting: (fn) => fn.nesting,
  params: (fn) => fn.params,
};

/** Nível e limite estourados, ou `null` se o valor está dentro do permitido. */
function exceeded(value: number, rule: Config['rules'][RuleId]): { level: Level; limit: number } | null {
  if (value > rule.max) return { level: rule.level, limit: rule.max };
  if (rule.warnAbove !== undefined && value > rule.warnAbove) return { level: 'warning', limit: rule.warnAbove };
  return null;
}

function markWarnings(path: string, fn: FunctionMetric): string[] {
  return fn.ignores.flatMap((mark) => {
    const at = `${path}:${mark.line}`;
    if (!(mark.rule in METRICS)) return [`quality-ignore com regra desconhecida "${mark.rule}" em ${at}`];
    return mark.reason === '' ? [`quality-ignore sem motivo em ${at}`] : [];
  });
}

function functionViolations(path: string, fn: FunctionMetric, rules: Config['rules']): Violation[] {
  return (Object.keys(METRICS) as FunctionRuleId[]).flatMap((rule) => {
    if (rule === 'params' && fn.paramsExempt) return [];
    const value = METRICS[rule](fn);
    const over = exceeded(value, rules[rule]);
    if (!over) return [];
    const reason = fn.ignores.find((mark) => mark.rule === rule && mark.reason !== '')?.reason;
    const violation: Violation = { rule, ...over, path, name: fn.name, line: fn.line, endLine: fn.endLine, value };
    return [reason === undefined ? violation : { ...violation, ignoreReason: reason }];
  });
}

export function findViolations(files: FileMetrics[], rules: Config['rules']): { violations: Violation[]; warnings: string[] } {
  const violations: Violation[] = [];
  const warnings: string[] = [];
  for (const file of files) {
    for (const fn of file.functions) {
      violations.push(...functionViolations(file.path, fn, rules));
      warnings.push(...markWarnings(file.path, fn));
    }
    const size = file.codeLines.length;
    const over = exceeded(size, rules['file-lines']);
    if (over) {
      const endLine = file.codeLines.at(-1)!;
      violations.push({ rule: 'file-lines', ...over, path: file.path, name: '', line: 1, endLine, value: size });
    }
  }
  return { violations, warnings };
}
