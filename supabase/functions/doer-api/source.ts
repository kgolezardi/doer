import { cloudCandidates, mergeMutation, restoreOwnedData, stable } from '../../../src/domain/sync-merge';
import { validateV2 } from '../../../src/domain/sync-scope';
import { CloudError, cloudFailure, readCloudResponse } from '../../../src/shared/cloud-error';
import { isUuid } from '../../../src/domain/commands';
import { parseBackup } from '../../../src/shared/backup';
import { decodeRow, entityTables, jsonBytes, protocolLimits, rowsOf, stateKey, type CloudSnapshot, type EntityRow, type Mutation, type MutationOutcome, type SyncConflict } from '../../../src/shared/sync';
declare const Deno: { env: { get(key: string): string | undefined }; serve(handler: (request: Request) => Promise<Response>): void };
interface RawSnapshot { rows: Record<string, EntityRow[]>; revision: number; generation: number; timezone: string }
const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization,apikey,content-type' };
export function createHandler(config: { url: string; key: string; writerKey: string; fetch?: typeof fetch }) {
  const requestFetch = config.fetch ?? fetch;
  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') return new Response(null, { headers });
    if (request.method !== 'POST') return Response.json({ error: 'Use POST.' }, { status: 405, headers });
    let operationId: string = crypto.randomUUID();
    const authorization = request.headers.get('authorization');
    if (!authorization?.startsWith('Bearer ')) return Response.json({ error: 'Authentication required.' }, { status: 401, headers });
    const authHeaders = { Authorization: authorization, apikey: config.key, 'Content-Type': 'application/json' };
    try {
      const auth = await requestFetch(`${config.url}/auth/v1/user`, { headers: authHeaders });
      if (!auth.ok) {
        const temporary = auth.status === 429 || auth.status >= 500;
        return Response.json({ error: temporary ? 'Authentication service is temporarily unavailable. Your offline changes remain saved.' : 'Sign in again to resume sync.' }, { status: temporary ? auth.status : 401, headers });
      }
      const user = await auth.json() as { id: string };
      const text = await request.text();
      if (new TextEncoder().encode(text).byteLength > 8_000_000) return Response.json({ error: 'Request too large.' }, { status: 413, headers });
      const body = JSON.parse(text) as Record<string, unknown>;
      const suppliedId = (body.mutation as { id?: unknown } | undefined)?.id ?? body.id;
      if (isUuid(suppliedId)) operationId = suppliedId;
      const rpc = async <T>(name: string, payload: object): Promise<T> => {
        const writer = name === 'doer_commit' || name === 'doer_restore' || name === 'doer_receipt' || name === 'doer_read_scope';
        const rpcHeaders = writer ? { ...authHeaders, apikey: config.writerKey, Authorization: `Bearer ${config.writerKey}`, 'x-doer-user': user.id } : authHeaders;
        const response = await requestFetch(`${config.url}/rest/v1/rpc/${name}`, { method: 'POST', headers: rpcHeaders, body: JSON.stringify(payload) });
        try { return await readCloudResponse<T>(response); }
        catch (error) { const failure = cloudFailure(error); if (failure.code === '40001') throw new CloudError(failure.message, 409, failure.code); throw failure; }
      };
      const snapshot = async (mutation?: Mutation): Promise<CloudSnapshot> => {
        const raw = mutation?.version === 2 ? await rpc<RawSnapshot>('doer_read_scope', { p_scopes: mutation.scopes }) : await rpc<RawSnapshot>('doer_snapshot', { p_timezone: typeof body.timezone === 'string' ? body.timezone : 'UTC' });
        const data = Object.fromEntries(entityTables.map(table => [stateKey(table), raw.rows[table].map(decodeRow)])) as unknown as CloudSnapshot['data'];
        return { data, revision: raw.revision, generation: raw.generation, timezone: raw.timezone };
      };
      const conflicts = async (state: CloudSnapshot) => {
        const response = await requestFetch(`${config.url}/rest/v1/sync_conflicts?select=payload&status=eq.open`, { headers: authHeaders });
        if (!response.ok) throw new Error('Could not read conflicts.');
        const rows = await response.json() as Array<{ payload: string }>;
        return rows.map(x => { const conflict = JSON.parse(x.payload) as SyncConflict; return { ...conflict, cloud: cloudCandidates(state, conflict.mutation), revision: state.revision }; });
      };
      if (body.action === 'metadata') return Response.json(await rpc('doer_metadata', { p_timezone: body.timezone ?? 'UTC' }), { headers });
      if (body.action === 'snapshot') return Response.json(await snapshot(), { headers });
      if (body.action === 'timezone') { await rpc('doer_timezone', { p_timezone: body.timezone }); return Response.json({}, { headers }); }
      if (body.action === 'conflicts') { const state = await snapshot(); return Response.json(await conflicts(state), { headers }); }
      if (body.action === 'restore') {
        if (!isUuid(body.id)) throw new Error('Invalid restore identity.');
        const data = restoreOwnedData(parseBackup(body.backup), user.id);
        const result = await rpc<MutationOutcome>('doer_restore', { p_id: body.id, p_revision: body.revision, p_generation: body.generation, p_rows: Object.fromEntries(entityTables.map(table => [table, rowsOf(data, table)])) });
        return Response.json(result, { headers });
      }
      if (!['mutate', 'mutateBatch', 'resolve'].includes(String(body.action))) return Response.json({ error: 'Unsupported action.' }, { status: 400, headers });
      const processMutation = async (input: Mutation): Promise<MutationOutcome> => {
      if (body.action === 'resolve' && isUuid(body.operationId)) {
        const receipt = await rpc<MutationOutcome | null>('doer_receipt', { p_id: body.operationId, p_request: { id: body.id, choice: body.choice, revision: body.revision, text: body.text ?? null } });
        if (receipt) return receipt;
      }
      if (body.action !== 'resolve') {
        const receipt = await rpc<MutationOutcome | null>('doer_receipt', { p_id: input.id, p_request: input });
        if (receipt) return receipt;
        if (input.version === 2) { try { validateV2(input); } catch (error) { throw new CloudError((error as Error).message, 422, 'invalid_mutation'); } }
        else if (input.version !== undefined) throw new CloudError('Unsupported protocol version.', 422, 'unsupported_version');
      }
      for (let attempt = 0; attempt < 4; attempt++) {
        const state = await snapshot(body.action === 'resolve' ? undefined : input);
        let mutation = input;
        let resolving: string | null = null;
        if (body.action === 'resolve') {
          const found = (await conflicts(state)).find(c => c.id === body.id);
          if (!found) throw new Error('Conflict is no longer open.');
          if (body.revision !== state.revision) throw Object.assign(new Error('Cloud data changed. Refresh the conflict before resolving it.'), { code: '40001' });
          if (!['local', 'cloud', 'merged'].includes(String(body.choice))) throw new Error('Invalid conflict choice.');
          if (body.choice === 'merged' && found.mutation.changes.length !== 1) throw new Error('Combine text one record at a time.');
          resolving = found.id;
          mutation = { ...found.mutation, version: undefined, scopes: undefined, id: isUuid(body.operationId) ? body.operationId : crypto.randomUUID(), generation: state.generation, command: { type: 'mergeLocal' }, base: {} };
          mutation.changes = body.choice === 'cloud' ? [] : found.mutation.changes.map(change => {
            const current = cloudCandidates(state, found.mutation).find(r => r.table === change.table && r.id === change.id)?.after ?? null;
            const candidate = { ...change.after! };
            // Rebase only the originally edited fields; preserve independent cloud changes.
            const after = current && change.before ? { ...current, ...Object.fromEntries(Object.entries(candidate).filter(([k, v]) => stable(v) !== stable(change.before![k]))) } : candidate;
            if (body.choice === 'merged') {
              if (typeof body.text !== 'string' || !body.text.trim()) throw new Error('Enter merged text.');
              if ('text' in after) after.text = body.text.trim(); else if ('name' in after) after.name = body.text.trim();
            }
            return { ...change, id: current?.id ?? change.id, before: current, after: { ...after, id: current?.id ?? change.id } };
          });
        }
        const merged = mergeMutation(state, mutation, user.id);
        const conflict: SyncConflict | null = merged.status === 'applied' ? null : { id: crypto.randomUUID(), mutation, reason: merged.reason ?? 'Mutation needs attention.', cloud: cloudCandidates(state, mutation), revision: state.revision + 1, status: 'open' };
        try {
          const result = await rpc<MutationOutcome>('doer_commit', { p_revision: state.revision, p_generation: state.generation, p_id: mutation.id, p_request: body.action === 'resolve' ? { id: body.id, choice: body.choice, revision: body.revision, text: body.text ?? null } : input, p_status: merged.status, p_changes: merged.changes, p_conflict: conflict, p_resolve: resolving });
          console.info('doer-api', { operationId, status: result.status, revision: result.revision });
          return result;
        } catch (error) { if ((error as { code?: string }).code !== '40001' || attempt === 3 || resolving) throw error; }
      }
      throw new CloudError('Cloud data is changing. Retry shortly.', 409, '40001');
      };
      if (body.action === 'mutateBatch') {
        if (!Array.isArray(body.mutations) || body.mutations.length > protocolLimits.batchCount || jsonBytes(body) > protocolLimits.batchBytes) throw new CloudError('Batch exceeds protocol limits.', 413, 'batch_too_large');
        const results = [];
        for (const mutation of body.mutations as Mutation[]) {
          try { results.push({ id: mutation.id, outcome: await processMutation(mutation) }); }
          catch (error) { const failure = error instanceof CloudError || error instanceof TypeError ? cloudFailure(error) : new CloudError((error as Error).message, 422, 'invalid_mutation'); results.push({ id: mutation.id, error: { message: failure.message, status: failure.status, code: failure.code } }); }
        }
        return Response.json(results, { headers });
      }
      return Response.json(await processMutation(body.mutation as Mutation), { headers });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Request failed.';
      const code = (error as { code?: string }).code;
      const status = code === '40001' ? 409 : code === '42501' ? 403 : code === '54000' ? 413 : error instanceof CloudError ? error.status || 503 : error instanceof TypeError ? 503 : 400;
      console.error('doer-api', { operationId, code: code ?? 'invalid_request', status });
      return Response.json({ error: message, code: code ?? (status >= 500 ? 'temporarily_unavailable' : 'invalid_request') }, { status, headers });
    }
  };
}
if (typeof Deno !== 'undefined') Deno.serve(createHandler({ url: Deno.env.get('SUPABASE_URL')!, key: Deno.env.get('SUPABASE_ANON_KEY')!, writerKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')! }));
