// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createBackup } from '../src/shared/backup';
import { mutationScopes, scopedBaseline } from '../src/domain/sync-scope';
import { emptyTimer, defaultPreferences } from '../src/main/workspace-database';
import { applyDomainCommand } from '../src/domain/commands';
import { dataChanges, entityTables, rowsOf, jsonBytes, type CloudSnapshot, type Mutation } from '../src/shared/sync';
import { createEmptyData } from './fixtures/empty-data';
import type { DomainCommand, DomainState } from '../src/shared/types';
import { uploadQueuedWork } from '../src/main/sync-upload';
import { WorkspaceDatabase } from '../src/main/workspace-database';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';

describe.skipIf(process.env.DOER_RUN_INTEGRATION !== '1')('local Supabase mutation API', () => {
  let config: Record<string, string>; let first: SupabaseClient; let second: SupabaseClient; let admin: SupabaseClient;
  const ids: string[] = [];
  async function call<T>(client: SupabaseClient, body: object): Promise<T> {
    const session = (await client.auth.getSession()).data.session;
    const response = await fetch(`${config.API_URL}/functions/v1/doer-api`, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: config.PUBLISHABLE_KEY, Authorization: `Bearer ${session?.access_token}` }, body: JSON.stringify(body) });
    const result = await response.json(); if (!response.ok) throw new Error(`${response.status}: ${result.error}`); return result;
  }
  async function user() {
    const email = `doer-${crypto.randomUUID()}@integration.test`, password = crypto.randomUUID();
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error) throw created.error; ids.push(created.data.user.id);
    const client = createClient(config.API_URL, config.PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const signedIn = await client.auth.signInWithPassword({ email, password }); if (signedIn.error) throw signedIn.error; return client;
  }
  beforeAll(async () => {
    config = JSON.parse(execFileSync('npx', ['supabase', 'status', '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    if (!config.API_URL.includes('127.0.0.1')) throw new Error('Integration tests must target the local stack.');
    admin = createClient(config.API_URL, config.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    first = await user(); second = await user();
  }, 30_000);
  afterAll(async () => { for (const id of ids) await admin.auth.admin.deleteUser(id); admin?.auth.stopAutoRefresh(); first?.auth.stopAutoRefresh(); second?.auth.stopAutoRefresh(); });
  function change(state: CloudSnapshot, command: DomainCommand, userId: string, version?: 2): Mutation {
    const before: DomainState = { ...createEmptyData('2026-11-21'), ...state.data };
    const after = applyDomainCommand(before, command, { userId, id: crypto.randomUUID(), now: new Date().toISOString() }).data;
    const mutation: Mutation = { ...(version ? { version } : {}), id: crypto.randomUUID(), deviceId: crypto.randomUUID(), generation: state.generation, command, changes: dataChanges(before, after), base: Object.fromEntries(entityTables.map(t => [t, rowsOf(before, t)])) };
    if (version) { mutation.scopes = mutationScopes(before, mutation); mutation.base = scopedBaseline(before, mutation.scopes); }
    return mutation;
  }
  it('rejects unauthenticated requests', async () => {
    const response = await fetch(`${config.API_URL}/functions/v1/doer-api`, { method: 'POST', body: '{}' }); expect(response.status).toBe(401);
  });
  it('accepts transactions exactly once and isolates two accounts', async () => {
    const state = await call<CloudSnapshot>(first, { action: 'snapshot', timezone: 'America/Toronto' });
    const userId = (await first.auth.getUser()).data.user!.id;
    const mutation = change(state, { type: 'createPursuit', name: 'From desktop' }, userId);
    const one = await call<{ status: string; revision: number }>(first, { action: 'mutate', mutation });
    const two = await call<{ status: string; revision: number }>(first, { action: 'mutate', mutation });
    expect(one.status).toBe('applied'); expect(two.revision).toBe(one.revision);
    expect((await call<CloudSnapshot>(second, { action: 'snapshot' })).data.pursuits).toHaveLength(0);
    const rows = await second.from('pursuits').select('*'); expect(rows.data).toEqual([]);
    const token = (await first.auth.getSession()).data.session!.access_token;
    const bypass = await fetch(`${config.API_URL}/rest/v1/pursuits`, { method: 'POST', headers: { apikey: config.PUBLISHABLE_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(mutation.changes[0].after) });
    expect(bypass.ok).toBe(false);
    const rpcBypass = await first.rpc('doer_commit', { p_revision: one.revision, p_generation: state.generation, p_id: crypto.randomUUID(), p_request: {}, p_status: 'applied', p_changes: [] });
    expect(rpcBypass.error).not.toBeNull();
  });
  it('preserves a conflicting edit and resolves it against a fresh revision', async () => {
    const state = await call<CloudSnapshot>(first, { action: 'snapshot' }); const id = state.data.pursuits[0].id;
    const userId = (await first.auth.getUser()).data.user!.id;
    const cloud = change(state, { type: 'renamePursuit', id, name: 'Cloud version' }, userId);
    const local = change(state, { type: 'renamePursuit', id, name: 'Offline version' }, userId);
    await call(first, { action: 'mutate', mutation: cloud });
    expect((await call<{ status: string }>(first, { action: 'mutate', mutation: local })).status).toBe('conflict');
    const conflicts = await call<Array<{ id: string; revision: number }>>(first, { action: 'conflicts' });
    expect(conflicts).toHaveLength(1);
    await call(first, { action: 'resolve', id: conflicts[0].id, revision: conflicts[0].revision, choice: 'local' });
    expect((await call<CloudSnapshot>(first, { action: 'snapshot' })).data.pursuits[0].name).toBe('Offline version');
    expect(await call(second, { action: 'conflicts' })).toEqual([]);
  });
  it('restores an account atomically and quarantines earlier offline edits', async () => {
    const state = await call<CloudSnapshot>(first, { action: 'snapshot' });
    const userId = (await first.auth.getUser()).data.user!.id;
    const old = change(state, { type: 'renamePursuit', id: state.data.pursuits[0].id, name: 'Old queued edit' }, userId);
    const backup = { format: 'doer.backup', version: 1, exportedAt: new Date().toISOString(), data: { pursuits: [], plays: [], moves: [], statuses: [], blocks: [] }, preferences: { appearance: 'dark', colorTheme: 'ember', onboardingCompleted: true }, timer: { day: '2026-11-21', activeBlockId: null, phase: null, elapsedMsByBlock: {}, displayMode: 'remaining' } };
    const request = { action: 'restore', id: crypto.randomUUID(), revision: state.revision, generation: state.generation, backup };
    const restored = await call<{ generation: number }>(first, request); expect(restored.generation).toBe(state.generation + 1);
    expect(await call(first, request)).toEqual(restored);
    expect((await call<{ status: string }>(first, { action: 'mutate', mutation: old })).status).toBe('conflict');
    expect((await call<CloudSnapshot>(first, { action: 'snapshot' })).data.pursuits).toHaveLength(0);
  });
  it('replicates real PowerSync clients, survives an offline restart, and isolates downloads', async () => {
    const client = await user(), other = await user();
    const identity = (await client.auth.getUser()).data.user!.id, otherIdentity = (await other.auth.getUser()).data.user!.id;
    const state = await call<CloudSnapshot>(client, { action: 'snapshot' }); await call(other, { action: 'snapshot' });
    const directory = await mkdtemp('/private/tmp/doer-replication-');
    let a = await WorkspaceDatabase.open(path.join(directory, 'a.sqlite3'), identity);
    const b = await WorkspaceDatabase.open(path.join(directory, 'b.sqlite3'), identity);
    const isolated = await WorkspaceDatabase.open(path.join(directory, 'other.sqlite3'), otherIdentity);
    const attach = async (db: WorkspaceDatabase, sessionClient: SupabaseClient) => {
      await db.setSetting('generation', state.generation);
      await db.db.connect({ fetchCredentials: async () => ({ endpoint: 'http://127.0.0.1:8080', token: (await sessionClient.auth.getSession()).data.session!.access_token }), uploadData: async database => {
        const tx = await database.getNextCrudTransaction(); if (!tx) return;
        const mutation = await db.pendingMutation(tx.crud.find(c => c.metadata)!.metadata!);
        await call(sessionClient, { action: 'mutate', mutation }); await tx.complete();
      } }, { retryDelayMs: 500, crudUploadThrottleMs: 20 });
      await db.db.waitForFirstSync(AbortSignal.timeout(20_000));
    };
    try {
      await Promise.all([attach(a, client), attach(b, client), attach(isolated, other)]);
      await a.execute({ type: 'createPursuit', name: 'Replicated' }, '2026-11-21');
      await expect.poll(async () => (await b.load('2026-11-21')).pursuits.map(p => p.name), { timeout: 20_000 }).toContain('Replicated');
      expect((await isolated.load('2026-11-21')).pursuits).toHaveLength(0);
      await a.db.disconnect();
      const id = (await a.load('2026-11-21')).pursuits[0].id;
      await a.execute({ type: 'renamePursuit', id, name: 'Offline and restarted' }, '2026-11-21');
      await a.close(); a = await WorkspaceDatabase.open(path.join(directory, 'a.sqlite3'), identity);
      expect((await a.db.getUploadQueueStats()).count).toBeGreaterThan(0);
      await attach(a, client);
      await expect.poll(async () => (await b.load('2026-11-21')).pursuits[0]?.name, { timeout: 20_000 }).toBe('Offline and restarted');
      await a.db.disconnect();
      await a.execute({ type: 'renamePursuit', id, name: 'Conflicting offline name' }, '2026-11-21');
      await b.execute({ type: 'renamePursuit', id, name: 'Conflicting online name' }, '2026-11-21');
      await expect.poll(async () => (await b.db.getUploadQueueStats()).count, { timeout: 20_000 }).toBe(0);
      await attach(a, client);
      await expect.poll(async () => (await call<Array<unknown>>(client, { action: 'conflicts' })).length, { timeout: 20_000 }).toBe(1);
      await expect.poll(async () => (await a.db.getUploadQueueStats()).count, { timeout: 20_000 }).toBe(0);
      expect((await call<CloudSnapshot>(client, { action: 'snapshot' })).data.pursuits[0].name).toBe('Conflicting online name');
    } finally { await Promise.all([a.close(), b.close(), isolated.close()]); client.auth.stopAutoRefresh(); other.auth.stopAutoRefresh(); }
  }, 90_000);
  it('keeps scoped edits and compact receipts bounded with 2,000 moves and safe duplicate retries', async () => {
    const client = await user();
    try {
      const userId = (await client.auth.getUser()).data.user!.id;
      const state = await call<CloudSnapshot>(client, { action: 'snapshot' });
      const domain = applyDomainCommand(createEmptyData('2026-11-21'), { type: 'createPursuit', name: 'Scale fixture' }, { userId, id: crypto.randomUUID(), now: '2026-11-21T12:00:00.000Z' }).data;
      const pursuitId = domain.pursuits[0].id;
      const move = applyDomainCommand(domain, { type: 'createMove', pursuitId, day: '2026-11-21', text: 'یادگیری 🌱' }, { userId, id: crypto.randomUUID(), now: '2026-11-21T12:00:00.000Z' }).data.moves[0];
      domain.moves = Array.from({ length: 2000 }, (_, i) => ({ ...move, id: crypto.randomUUID(), sortOrder: i, text: `${i} ${'یادگیری 🌱 '.repeat(i % 20 === 0 ? 200 : 4)}` }));
      const backup = createBackup(domain, defaultPreferences, emptyTimer('2026-11-21'));
      const restored = await call<{ generation: number; revision: number }>(client, { action: 'restore', id: crypto.randomUUID(), revision: state.revision, generation: state.generation, backup });
      let current: CloudSnapshot = { ...state, data: domain, ...restored };
      let maxBytes = 0;
      for (let i = 0; i < 8; i++) {
        const mutation = change(current, { type: 'updateMove', id: domain.moves[i].id, text: `Revised ${i} 🌿` }, userId, 2);
        maxBytes = Math.max(maxBytes, jsonBytes({ action: 'mutate', mutation }));
        const outcome = await call<{ status: string; revision: number }>(client, { action: 'mutate', mutation });
        expect(outcome.status).toBe('applied');
        expect(await call(client, { action: 'mutate', mutation })).toEqual(outcome);
        await expect(call(client, { action: 'mutate', mutation: { ...mutation, deviceId: crypto.randomUUID() } })).rejects.toThrow('reused');
        const next = applyDomainCommand({ ...domain, ...current.data }, mutation.command as DomainCommand, { userId, id: crypto.randomUUID(), now: String(mutation.changes[0].after!.updated_at) }).data;
        current = { ...current, data: next, revision: outcome.revision };
      }
      const sql = `select json_build_object('count',count(*),'hashBytes',max(octet_length(request_hash)),'requestPayloads',count(request),'maxOutcomeBytes',max(pg_column_size(outcome)),'logicalBytes',sum(octet_length(request_hash)+pg_column_size(outcome))) from doer_private.mutation_receipts where user_id='${userId}'`;
      const receipts = JSON.parse(execFileSync('docker', ['exec', 'supabase_db_productivity-app', 'psql', '-U', 'postgres', '-d', 'postgres', '-At', '-c', sql], { encoding: 'utf8' }));
      expect(receipts).toMatchObject({ count: 9, hashBytes: 32, requestPayloads: 0 });
      expect(receipts.maxOutcomeBytes).toBeLessThan(512);
      expect(maxBytes).toBeLessThan(16_000);
      console.info('protocol-v2 cloud scale', JSON.stringify({ moves: 2000, maxRequestBytes: maxBytes, restoreBytes: jsonBytes(backup), ordinaryMutationRequests: 8, duplicateRequests: 8, receipts }));
      const leaked = await second.rpc('doer_read_scope', { p_scopes: [{ table: 'moves', id: domain.moves[0].id }] });
      expect(leaked.error).not.toBeNull();
    } finally { client.auth.stopAutoRefresh(); }
  }, 30_000);

  it('batches a resumable 2,001-record guest transfer and removes successful payload metadata', async () => {
    const client = await user();
    const identity = (await client.auth.getUser()).data.user!.id;
    const state = await call<CloudSnapshot>(client, { action: 'snapshot' });
    const directory = await mkdtemp('/private/tmp/doer-bootstrap-scale-');
    const store = await WorkspaceDatabase.open(path.join(directory, 'account.sqlite3'), identity);
    await store.setSetting('generation', state.generation);
    try {
      const data = applyDomainCommand(createEmptyData('2026-11-21'), { type: 'createPursuit', name: 'Transfer fixture' }, { userId: identity, id: crypto.randomUUID(), now: '2026-11-21T12:00:00.000Z' }).data;
      const move = applyDomainCommand(data, { type: 'createMove', pursuitId: data.pursuits[0].id, day: '2026-11-21', text: 'A recorded move 🌱' }, { userId: identity, id: crypto.randomUUID(), now: '2026-11-21T12:00:00.000Z' }).data.moves[0];
      data.moves = Array.from({ length: 2000 }, (_, i) => ({ ...move, id: crypto.randomUUID(), sortOrder: i, text: `${i} ${'یادگیری 🌱 '.repeat(i % 20 === 0 ? 200 : 4)}` }));
      let committed = 0;
      await expect(store.merge(data, '2026-11-21', 'scale-transfer', async operation => { if (committed++ === 500) throw new Error('Simulated interruption'); await operation(); })).rejects.toThrow('Simulated interruption');
      const idsBefore = (await store.db.getAll<{ id: string }>("SELECT id FROM local_settings WHERE id LIKE 'mutation:%'")).map(r => r.id);
      await store.merge(data, '2026-11-21', 'scale-transfer');
      const queued = await store.db.getUploadQueueStats(); expect(queued.count).toBe(2001);
      const idsAfter = (await store.db.getAll<{ id: string }>("SELECT id FROM local_settings WHERE id LIKE 'mutation:%'")).map(r => r.id);
      expect(idsAfter).toEqual(expect.arrayContaining(idsBefore)); expect(new Set(idsAfter).size).toBe(2001);
      let requests = 0, maxBytes = 0, totalBytes = 0;
      while ((await store.db.getUploadQueueStats()).count) await uploadQueuedWork({ store, isCurrent: () => true, call: async <T>(action: string, body: object) => {
        requests++; const bytes = jsonBytes({ action, ...body }); maxBytes = Math.max(maxBytes, bytes); totalBytes += bytes;
        return call<T>(client, { action, ...body });
      } });
      expect(requests).toBe(64); expect(maxBytes).toBeLessThan(1_048_576);
      const leftovers = await store.db.getAll("SELECT id FROM local_settings WHERE id LIKE 'mutation:%' OR id LIKE 'wire:%' OR id LIKE 'receipt:%'");
      expect(leftovers).toEqual([]);
      const cloud = await call<CloudSnapshot>(client, { action: 'snapshot' }); expect(cloud.data.moves).toHaveLength(2000);
      expect(cloud.data.moves.map(m => m.id).sort()).toEqual(data.moves.map(m => m.id).sort());
      console.info('protocol-v2 bootstrap scale', JSON.stringify({ records: 2001, requests, maxRequestBytes: maxBytes, totalRequestBytes: totalBytes, successfulPayloadRecordsRemaining: leftovers.length }));
    } finally { await store.close(); client.auth.stopAutoRefresh(); }
  }, 60_000);

});
