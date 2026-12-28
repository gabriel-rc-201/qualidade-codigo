import { MARKER } from './report.ts';
import { ToolError } from './types.ts';

interface Note { id: number; system: boolean; body: string }

export interface NoteOptions {
  apiUrl: string;
  projectId: string;
  mrIid: string;
  token: string;
  body: string;
  fetch?: typeof fetch;
}

async function call(options: NoteOptions, url: string, method = 'GET', body?: string): Promise<Response> {
  const headers = { 'PRIVATE-TOKEN': options.token, ...(body && { 'Content-Type': 'application/json' }) };
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(url, { method, headers, body });
  } catch (error) {
    throw new ToolError(`sem resposta do GitLab (${method}): ${(error as Error).message}`);
  }
  if (!response.ok) {
    // o corpo diz qual permissão falta no token.
    const detail = (await response.text()).slice(0, 500);
    throw new ToolError(`GitLab respondeu ${response.status} a ${method} ${new URL(url).pathname}: ${detail}`);
  }
  return response;
}

async function findNote(options: NoteOptions, notes: string): Promise<Note | undefined> {
  let page = '1';
  while (page !== '') {
    const response = await call(options, `${notes}?per_page=100&page=${page}`);
    const found = ((await response.json()) as Note[]).find((note) => !note.system && note.body.startsWith(MARKER));
    if (found) return found;
    page = response.headers.get('x-next-page') ?? '';
  }
  return undefined;
}

/** Mantém um só comentário no merge request: atualiza o que tem o marcador ou cria. */
export async function upsertNote(options: NoteOptions): Promise<'created' | 'updated'> {
  const notes = `${options.apiUrl}/projects/${options.projectId}/merge_requests/${options.mrIid}/notes`;
  const existing = await findNote(options, notes);
  const body = JSON.stringify({ body: options.body });
  if (existing) {
    await call(options, `${notes}/${existing.id}`, 'PUT', body);
    return 'updated';
  }
  await call(options, notes, 'POST', body);
  return 'created';
}
