import ts from 'typescript';
import { ToolError } from '../types.ts';
import type { FileMetrics, FunctionMetric, IgnoreMark, Token } from '../types.ts';

type FunctionNode =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.AccessorDeclaration;

interface Unit { node: FunctionNode; name: string; recursionName?: string }

export function measureTs(path: string, source: string): FileMetrics {
  const kind = path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
  checkSyntax(path, file);
  const { tokens, codeLines } = readTokens(file);
  const functions = findUnits(file).map((unit) => measureUnit(file, unit, codeLines));
  return { path, codeLines, functions, tokens };
}

function checkSyntax(path: string, file: ts.SourceFile): void {
  // parseDiagnostics não está na API pública, mas é o único jeito de saber sem montar um programa.
  const [first] = (file as unknown as { parseDiagnostics: ts.DiagnosticWithLocation[] }).parseDiagnostics;
  if (!first) return;
  const message = ts.flattenDiagnosticMessageText(first.messageText, ' ');
  throw new ToolError(`${path}:${lineOf(file, first.start)}: erro de sintaxe: ${message}`);
}

function lineOf(file: ts.SourceFile, position: number): number {
  return file.getLineAndCharacterOfPosition(position).line + 1;
}

/** Folhas da árvore: cobre JSX, template e regex sem as ambiguidades de um scanner solto. */
function readTokens(file: ts.SourceFile): { tokens: Token[]; codeLines: number[] } {
  const tokens: Token[] = [];
  const lines = new Set<number>();

  const leaf = (node: ts.Node, isImport: boolean): void => {
    let start = node.kind === ts.SyntaxKind.JsxText ? node.pos : node.getStart(file);
    let text = file.text.slice(start, node.end);
    if (node.kind === ts.SyntaxKind.JsxText) {
      start += text.length - text.trimStart().length;
      text = text.trim();
    }
    if (text === '') return;
    const first = lineOf(file, start);
    const last = lineOf(file, start + text.length - 1);
    for (let line = first; line <= last; line++) lines.add(line);
    if (!isImport && node.kind !== ts.SyntaxKind.SemicolonToken) tokens.push({ text, line: first });
  };

  const visit = (node: ts.Node, inImport: boolean): void => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const isImport = inImport || ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node);
    const children = node.getChildren(file);
    if (children.length === 0) leaf(node, isImport);
    else for (const child of children) visit(child, isImport);
  };

  visit(file, false);
  return { tokens, codeLines: [...lines].sort((a, b) => a - b) };
}

function isUnit(node: ts.Node): node is FunctionNode {
  return ts.isFunctionLike(node) && (node as ts.FunctionLikeDeclaration).body !== undefined;
}

function findUnits(file: ts.SourceFile): Unit[] {
  const units: Unit[] = [];
  const seen = new Map<string, number>();
  const next = (key: string): number => {
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count;
  };

  const name = (node: FunctionNode, outer: string | undefined): Unit => {
    const own = ownName(node);
    const full = (label: string) => (outer === undefined ? label : `${outer}>${label}`);
    if (own === undefined) {
      const base = full(anonymousLabel(node));
      return { node, name: `${base}#${next(`${base}#`)}` };
    }
    const count = next(full(own));
    const recursionName = own.slice(own.lastIndexOf('.') + 1);
    return { node, name: count > 1 ? `${full(own)}~${count}` : full(own), recursionName };
  };

  const visit = (node: ts.Node, outer: string | undefined): void => {
    if (!isUnit(node)) {
      ts.forEachChild(node, (child) => visit(child, outer));
      return;
    }
    const unit = name(node, outer);
    units.push(unit);
    ts.forEachChild(node, (child) => visit(child, unit.name));
  };

  visit(file, undefined);
  return units;
}

/** Pai "de verdade": parênteses e conversões de tipo não mudam o nome de uma função. */
function holder(node: ts.Node): ts.Node {
  let parent = node.parent;
  while (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent)) {
    parent = parent.parent;
  }
  return parent;
}

function className(node: ts.Node): string {
  if (!ts.isClassLike(node)) return 'anônima';
  if (node.name) return node.name.text;
  return ts.isVariableDeclaration(node.parent) ? node.parent.name.getText() : 'anônima';
}

function ownName(node: FunctionNode): string | undefined {
  if (ts.isFunctionDeclaration(node)) return node.name?.text ?? 'default';
  if (ts.isConstructorDeclaration(node)) return `${className(node.parent)}.constructor`;
  if (ts.isMethodDeclaration(node) || ts.isAccessor(node)) {
    const method = node.name.getText();
    return ts.isClassLike(node.parent) ? `${className(node.parent)}.${method}` : method;
  }
  const parent = holder(node);
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  if (ts.isPropertyAssignment(parent)) return parent.name.getText();
  if (ts.isPropertyDeclaration(parent)) return `${className(parent.parent)}.${parent.name.getText()}`;
  if (ts.isExportAssignment(parent)) return 'default';
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    return parent.left.getText();
  }
  return ts.isFunctionExpression(node) ? node.name?.text : undefined;
}

function anonymousLabel(node: FunctionNode): string {
  const parent = holder(node);
  if (ts.isCallExpression(parent)) {
    const callee = parent.expression;
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
    if (ts.isIdentifier(callee)) return callee.text;
  }
  if (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent)) return parent.parent.name.getText();
  return 'anônima';
}

/** Nó que carrega o comentário "acima da função": a declaração ou o comando em que ela aparece. */
function anchor(node: FunctionNode): ts.Node {
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent)) {
    const list = parent.parent;
    const alone = ts.isVariableDeclarationList(list) && list.declarations.length === 1;
    return alone && ts.isVariableStatement(list.parent) ? list.parent : parent;
  }
  if (ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent) || ts.isExportAssignment(parent)) {
    return parent;
  }
  if (ts.isCallExpression(parent) && ts.isExpressionStatement(parent.parent)) return parent.parent;
  return node;
}

function ignoreMarks(file: ts.SourceFile, node: ts.Node): IgnoreMark[] {
  const marks: IgnoreMark[] = [];
  for (const range of ts.getLeadingCommentRanges(file.text, node.getFullStart()) ?? []) {
    const start = lineOf(file, range.pos);
    file.text.slice(range.pos, range.end).split('\n').forEach((text, offset) => {
      const match = /quality-ignore\s+([a-z][a-z-]*)\s*(?::(.*))?/.exec(text);
      if (!match) return;
      const reason = (match[2] ?? '').replace(/\*\/\s*$/, '').trim();
      marks.push({ rule: match[1]!, reason, line: start + offset });
    });
  }
  return marks;
}

function measureUnit(file: ts.SourceFile, unit: Unit, codeLines: number[]): FunctionMetric {
  const declaration = anchor(unit.node);
  const line = lineOf(file, declaration.getStart(file));
  const endLine = lineOf(file, unit.node.end - 1);
  const thisFirst = unit.node.parameters[0]?.name.getText() === 'this';
  return {
    name: unit.name,
    line,
    endLine,
    ...complexity(unit),
    lines: codeLines.filter((l) => l >= line && l <= endLine).length,
    params: unit.node.parameters.length - (thisFirst ? 1 : 0),
    paramsExempt: false,
    ignores: ignoreMarks(file, declaration),
  };
}

const isLogical = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) &&
  (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
    node.operatorToken.kind === ts.SyntaxKind.BarBarToken);

/** Operadores de uma expressão lógica, na ordem em que aparecem (parênteses não separam). */
function logicalOperators(node: ts.Expression): ts.SyntaxKind[] {
  let inner = node;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  if (!isLogical(inner)) return [];
  return [...logicalOperators(inner.left), inner.operatorToken.kind, ...logicalOperators(inner.right)];
}

/** Só a raiz de uma cadeia lógica conta, para não somar a mesma sequência duas vezes. */
function isChainRoot(node: ts.BinaryExpression): boolean {
  let parent: ts.Node = node.parent;
  while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
  return !isLogical(parent);
}

function isLoop(node: ts.Node): node is ts.IterationStatement {
  return ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node) ||
    ts.isWhileStatement(node) || ts.isDoStatement(node);
}

function callsItself(node: ts.CallExpression, name: string): boolean {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text === name;
  return ts.isPropertyAccessExpression(callee) && callee.expression.kind === ts.SyntaxKind.ThisKeyword &&
    callee.name.text === name;
}

function complexity(unit: Unit): { cyclomatic: number; cognitive: number; nesting: number } {
  const total = { cyclomatic: 1, cognitive: 0, nesting: 0 };
  let recursive = false;

  /** `level` pesa a cognitiva; `depth` é o aninhamento de blocos. */
  const visit = (node: ts.Node, level: number, depth: number): void => {
    if (isUnit(node)) return;
    const children = (next: (child: ts.Node) => void = (child) => visit(child, level, depth)) =>
      ts.forEachChild(node, next);
    const block = (child: ts.Node) => {
      total.nesting = Math.max(total.nesting, depth + 1);
      visit(child, level + 1, depth + 1);
    };
    const structure = (): void => {
      total.cognitive += 1 + level;
    };

    if (ts.isIfStatement(node)) {
      total.cyclomatic++;
      structure();
      branch(node);
    } else if (isLoop(node)) {
      total.cyclomatic++;
      structure();
      children((child) => (child === node.statement ? block(child) : visit(child, level, depth)));
    } else if (ts.isSwitchStatement(node)) {
      structure();
      visit(node.expression, level, depth);
      block(node.caseBlock);
    } else if (ts.isCatchClause(node)) {
      total.cyclomatic++;
      structure();
      block(node.block);
    } else if (ts.isConditionalExpression(node)) {
      total.cyclomatic++;
      structure();
      visit(node.condition, level, depth);
      visit(node.whenTrue, level + 1, depth);
      visit(node.whenFalse, level + 1, depth);
    } else {
      count(node);
      children();
    }

    // `else if` continua a mesma cadeia: não ganha nível.
    function branch(statement: ts.IfStatement): void {
      visit(statement.expression, level, depth);
      block(statement.thenStatement);
      const other = statement.elseStatement;
      if (!other) return;
      total.cognitive++;
      if (!ts.isIfStatement(other)) return block(other);
      total.cyclomatic++;
      branch(other);
    }
  };

  const count = (node: ts.Node): void => {
    if (ts.isCaseClause(node)) total.cyclomatic++;
    if (ts.isBreakOrContinueStatement(node) && node.label) total.cognitive++;
    if (ts.isCallExpression(node) && unit.recursionName && callsItself(node, unit.recursionName)) recursive = true;
    if (!ts.isBinaryExpression(node)) return;
    if (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) total.cyclomatic++;
    if (!isLogical(node)) return;
    total.cyclomatic++;
    if (!isChainRoot(node)) return;
    const operators = logicalOperators(node);
    total.cognitive += operators.filter((op, i) => op !== operators[i - 1]).length;
  };

  ts.forEachChild(unit.node, (child) => visit(child, 0, 0));
  // a recursão conta uma vez por função, como no gocognit.
  if (recursive) total.cognitive++;
  return total;
}
