import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { measureGo } from '../src/measure/go.ts';
import { measureTs } from '../src/measure/ts.ts';
import { ToolError } from '../src/types.ts';

function root(source: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'qc-go-'));
  writeFileSync(join(dir, 'a.go'), source);
  return dir;
}

const goSource = `package a

func Walk(items []int, deep, wide, done bool) int {
	total := 0
	switch {
	case deep:
		for _, a := range items {
			for _, b := range items {
				if a > b && deep || wide && done {
					total++
				} else {
					total--
				}
			}
		}
	case wide:
		total = 1
	default:
		total = 2
	}
	if done {
		return total + Walk(items, deep, wide, false) + Walk(items, wide, deep, false)
	}
	return total
}
`;

const tsSource = `export
function Walk(items: number[], deep: boolean, wide: boolean, done: boolean): number {
  let total = 0;
  switch (true) {
    case deep:
      for (const a of items) {
        for (const b of items) {
          if (a > b && deep || wide && done) {
            total++;
          } else {
            total--;
          }
        }
      }
      break;
    case wide:
      total = 1;
      break;
    default:
      total = 2;
  }
  if (done) {
    return total + Walk(items, deep, wide, false) + Walk(items, wide, deep, false);
  }
  return total;
}
`;

test('os dois medidores dão os mesmos números', () => {
  const go = measureGo(root(goSource), ['a.go'])[0]?.functions[0];
  const ts = measureTs('a.ts', tsSource).functions[0];
  assert.ok(go && ts);
  const numbers = (f: typeof go) => [f.cyclomatic, f.cognitive, f.nesting, f.params];
  assert.deepEqual(numbers(ts), numbers(go));
  assert.deepEqual(numbers(go), [10, 16, 4, 4]);
});

test('devolve os mesmos campos que o medidor de TypeScript', () => {
  const [file] = measureGo(root(goSource), ['a.go']);
  const [other] = [measureTs('a.ts', tsSource)];
  assert.ok(file);
  assert.equal(file.path, 'a.go');
  assert.deepEqual(Object.keys(file).sort(), Object.keys(other!).sort());
  assert.deepEqual(Object.keys(file.functions[0]!).sort(), Object.keys(other!.functions[0]!).sort());
});

test('sem arquivos não chama o Go', () => {
  assert.deepEqual(measureGo('/não/existe', []), []);
});

test('erro de sintaxe vira erro da ferramenta', () => {
  assert.throws(
    () => measureGo(root('package a\nfunc {'), ['a.go']),
    (e: unknown) => e instanceof ToolError && /a\.go:2/.test(e.message),
  );
});
