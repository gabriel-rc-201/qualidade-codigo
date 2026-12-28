import assert from 'node:assert/strict';
import { test } from 'node:test';
import { upsertNote } from '../src/gitlab.ts';
import { MARKER } from '../src/report.ts';
import { ToolError } from '../src/types.ts';

interface Call { method: string; url: string; body?: string; token: string | null }

function api(pages: unknown[][], status = 200) {
  const calls: Call[] = [];
  const fake = (async (url: string | URL, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    calls.push({ method, url: String(url), body: init.body as string | undefined, token: headers.get('PRIVATE-TOKEN') });
    if (status !== 200) return new Response('{"error":"insufficient_granular_scope"}', { status });
    const page = Number(new URL(String(url)).searchParams.get('page') ?? 1);
    const next = method === 'GET' && page < pages.length ? String(page + 1) : '';
    return new Response(JSON.stringify(method === 'GET' ? (pages[page - 1] ?? []) : {}), { headers: { 'x-next-page': next } });
  }) as typeof fetch;
  return { calls, fake };
}

const options = (fake: typeof fetch) => ({
  apiUrl: 'https://gitlab.example/api/v4', projectId: '7', mrIid: '3', token: 'segredo', body: `${MARKER}\nnovo`, fetch: fake,
});
const notes = 'https://gitlab.example/api/v4/projects/7/merge_requests/3/notes';

test('cria a nota quando não há', async () => {
  const { calls, fake } = api([[{ id: 1, system: false, body: 'oi' }]]);
  assert.equal(await upsertNote(options(fake)), 'created');
  assert.deepEqual(calls.map((c) => [c.method, c.url]), [['GET', `${notes}?per_page=100&page=1`], ['POST', notes]]);
  assert.deepEqual(JSON.parse(calls[1]!.body!), { body: `${MARKER}\nnovo` });
  assert.equal(calls[1]!.token, 'segredo');
});

test('atualiza a nota marcada, mesmo na segunda página', async () => {
  const { calls, fake } = api([[{ id: 1, system: false, body: 'oi' }], [{ id: 42, system: false, body: `${MARKER}\nvelho` }]]);
  assert.equal(await upsertNote(options(fake)), 'updated');
  assert.deepEqual(calls.at(-1) && [calls.at(-1)!.method, calls.at(-1)!.url], ['PUT', `${notes}/42`]);
});

test('ignora nota de sistema e citação do marcador no meio do texto', async () => {
  const { fake } = api([[
    { id: 1, system: true, body: `${MARKER}\nsistema` },
    { id: 2, system: false, body: `veja ${MARKER}` },
  ]]);
  assert.equal(await upsertNote(options(fake)), 'created');
});

test('erro da API mostra status e corpo, sem o token', async () => {
  const { fake } = api([[]], 403);
  await assert.rejects(upsertNote(options(fake)), (e: unknown) => {
    assert.ok(e instanceof ToolError);
    assert.match(e.message, /403.*insufficient_granular_scope/);
    assert.doesNotMatch(e.message, /segredo/);
    return true;
  });
});

test('falha de rede também é erro da ferramenta', async () => {
  const offline = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
  await assert.rejects(upsertNote(options(offline)), (e: unknown) => e instanceof ToolError && /fetch failed/.test(e.message));
});
