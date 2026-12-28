export type Language = 'go' | 'ts';

export interface Token { text: string; line: number }

export interface IgnoreMark { rule: string; reason: string; line: number }

export interface FunctionMetric {
  name: string;
  line: number;
  endLine: number;
  cyclomatic: number;
  cognitive: number;
  lines: number;
  nesting: number;
  params: number;
  paramsExempt: boolean;
  ignores: IgnoreMark[];
}

export interface FileMetrics {
  path: string;
  codeLines: number[];
  functions: FunctionMetric[];
  tokens: Token[];
}

export interface AreaConfig {
  name: string;
  language: Language;
  dir: string;
  include: string[];
  exclude: string[];
  test: { setup?: string; command: string; report: string };
}

export type FunctionRuleId = 'cognitive' | 'cyclomatic' | 'function-lines' | 'nesting' | 'params';
export type RuleId = FunctionRuleId | 'file-lines';
export type Level = 'error' | 'warning';

export interface RuleConfig { max: number; level: Level; warnAbove?: number }

export interface Config {
  base: string;
  areas: AreaConfig[];
  coverageExclude: string[];
  rules: Record<RuleId, RuleConfig>;
  duplication: { minLines: number; minTokens: number; tolerance: number; level: Level };
  coverage: { changedMin: number; tolerance: number; level: Level };
}

/** Falha da própria ferramenta (configuração, git, medidor, API): encerra com saída 2. */
export class ToolError extends Error {}
