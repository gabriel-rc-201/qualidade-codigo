import assert from 'node:assert/strict';
import { test } from 'node:test';
import { measureTs } from '../src/measure/ts.ts';
import { ToolError } from '../src/types.ts';

const src = (...lines: string[]) => lines.join('\n');
const measure = (...lines: string[]) => measureTs('src/a.ts', src(...lines));
const names = (...lines: string[]) => measure(...lines).functions.map((f) => f.name);
const first = (...lines: string[]) => {
  const fn = measure(...lines).functions[0];
  assert.ok(fn, 'nenhuma função medida');
  return fn;
};

test('mede o caso de referência', () => {
  const fn = first(
    'export function classify(values: number[], limit: number): number {',
    '  let total = 0;',
    '  for (const v of values) {',
    '    if (v > limit && v % 2 === 0) {',
    '      total += v;',
    '    } else if (v < 0) {',
    '      total--;',
    '    } else {',
    '      total++;',
    '    }',
    '  }',
    '  return total;',
    '}',
  );
  assert.partialDeepStrictEqual(fn, {
    name: 'classify', line: 1, endLine: 13,
    cyclomatic: 5, cognitive: 6, nesting: 2, params: 2, lines: 13, paramsExempt: false,
  });
});

test('operadores lógicos contam por sequência na cognitiva', () => {
  const cognitive = (expr: string) => first(`function f(a: any, b: any, c: any) { return ${expr}; }`).cognitive;
  assert.equal(cognitive('a && b && c'), 1);
  assert.equal(cognitive('a && b || c'), 2);
  const nullish = first('function f(a: any) { return a ?? 1; }');
  assert.equal(nullish.cognitive, 0);
  assert.equal(nullish.cyclomatic, 2);
});

test('ternário aninhado soma o nível', () => {
  assert.equal(first('function f(a: any, b: any) { return a ? (b ? 1 : 2) : 3; }').cognitive, 3);
});

test('catch soma e try não', () => {
  const fn = first('function f() { try { g(); } catch (e) { h(e); } }');
  assert.equal(fn.cognitive, 1);
  assert.equal(fn.cyclomatic, 2);
  assert.equal(fn.nesting, 1);
});

test('switch conta os casos, sem o default', () => {
  const fn = first('function f(a: number) { switch (a) { case 1: return 1; case 2: return 2; default: return 0; } }');
  assert.equal(fn.cyclomatic, 3);
  assert.equal(fn.cognitive, 1);
  assert.equal(fn.nesting, 1);
});

test('break com rótulo e recursão somam 1', () => {
  assert.equal(first('function f() { fora: for (;;) { break fora; } }').cognitive, 2);
  assert.equal(first('function f(n: number): number { return f(n - 1); }').cognitive, 1);
  // como o gocognit: a recursão conta uma vez por função, não por chamada.
  assert.equal(first('function f(n: number): number { return f(n - 1) + f(n - 2); }').cognitive, 1);
});

test('else if não aumenta o aninhamento', () => {
  assert.equal(first('function f(a: any) { if (a) {} else if (a) {} else if (a) {} }').nesting, 1);
});

test('função interna é outra unidade', () => {
  const { functions } = measure(
    'function A(x: boolean) {',
    '  const f = () => {',
    '    if (x) {}',
    '  };',
    '  return f;',
    '}',
  );
  assert.deepEqual(functions.map((f) => [f.name, f.cognitive, f.cyclomatic, f.nesting]), [
    ['A', 0, 1, 0],
    ['A>f', 1, 2, 1],
  ]);
  assert.equal(functions[0]?.lines, 6);
});

test('nomes de anônimas, métodos e repetidos', () => {
  assert.deepEqual(names('function Form() { useEffect(() => {}, []); useEffect(() => {}, []); }'), [
    'Form', 'Form>useEffect#1', 'Form>useEffect#2',
  ]);
  assert.deepEqual(names('items.map((i) => i);'), ['map#1']);
  assert.deepEqual(names('export default () => {};'), ['default']);
  assert.deepEqual(names('class C { constructor() {} m() {} get v() { return 1; } p = () => {}; }'), [
    'C.constructor', 'C.m', 'C.v', 'C.p',
  ]);
  assert.deepEqual(names('const api = { get: () => 1, post() {} };'), ['get', 'post']);
  assert.deepEqual(names('{ const x = () => 1; }', '{ const x = () => 2; }'), ['x', 'x~2']);
});

test('declaração sem corpo não é unidade', () => {
  assert.deepEqual(names('declare function f(): void;', 'interface I { m(): void }', 'type F = () => void;'), []);
});

test('parâmetros: desestruturado conta 1 e this não conta', () => {
  assert.equal(first('function f(this: Window, { a, b }: any, c: number) {}').params, 2);
});

test('linhas e tokens ignoram comentários, brancos, imports e ponto e vírgula', () => {
  const file = measure(
    "import { a } from './a';",
    '',
    '/** documentação */',
    'export function f() {',
    '  // comentário',
    '',
    '  return a;',
    '}',
  );
  assert.deepEqual(file.codeLines, [1, 4, 7, 8]);
  assert.equal(file.functions[0]?.lines, 3);
  assert.deepEqual(file.tokens.map((t) => t.text), ['export', 'function', 'f', '(', ')', '{', 'return', 'a', '}']);
});

test('mede TSX', () => {
  const file = measureTs('src/a.tsx', src(
    'export function List({ items }: any) {',
    '  return (',
    '    <ul>',
    '      {items.map((i: string) => <li key={i}>texto</li>)}',
    '    </ul>',
    '  );',
    '}',
  ));
  assert.deepEqual(file.functions.map((f) => [f.name, f.lines]), [['List', 7], ['List>map#1', 1]]);
  assert.ok(file.tokens.some((t) => t.text === 'texto' && t.line === 4));
});

test('lê quality-ignore acima da função', () => {
  const { functions } = measure(
    '// quality-ignore cognitive: tabela de decisão',
    'export const f = () => 1;',
    '/* quality-ignore params */',
    'function g(a: number) {}',
    'function h() {}',
  );
  assert.deepEqual(functions.map((f) => f.ignores), [
    [{ rule: 'cognitive', reason: 'tabela de decisão', line: 1 }],
    [{ rule: 'params', reason: '', line: 3 }],
    [],
  ]);
});

test('erro de sintaxe é erro da ferramenta com arquivo e linha', () => {
  assert.throws(() => measure('function ('), (e: unknown) => e instanceof ToolError && /src\/a\.ts:1/.test(e.message));
});
