// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { WorkspaceDatabase } from '../src/main/workspace-database';
import { WorkspaceService } from '../src/main/workspace-service';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
describe.skipIf(process.env.DOER_RUN_INTEGRATION !== '1')('account signup and workspace lifecycle', () => {
  let config: Record<string, string>, admin: SupabaseClient;
  const identities: string[] = [];
  beforeAll(() => {
    config = JSON.parse(execFileSync('npx', ['supabase', 'status', '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    if (!config.API_URL.includes('127.0.0.1')) throw new Error('Only local integration tests are allowed.');
    admin = createClient(config.API_URL, config.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  });
  afterAll(async () => { for (const id of identities) await admin.auth.admin.deleteUser(id); admin?.auth.stopAutoRefresh(); });
  async function code(email: string): Promise<string> {
    let token = '';
    await expect.poll(async () => {
      const inbox = await fetch(`${config.MAILPIT_URL}/api/v1/messages`).then(r => r.json()) as { messages: Array<{ ID: string; To: Array<{ Address: string }> }> };
      const message = inbox.messages.find(m => m.To.some(t => t.Address === email)); if (!message) return false;
      const full = await fetch(`${config.MAILPIT_URL}/api/v1/message/${message.ID}`).then(r => r.json());
      token = String(full.Text).match(/\b\d{6}\b/)?.[0] ?? ''; return !!token;
    }, { timeout: 15_000 }).toBe(true);
    return token;
  }
  it('signs up two users with email codes, merges local data, and preserves account separation across logout and relaunch', async () => {
    const directory = await mkdtemp('/private/tmp/doer-account-lifecycle-');
    const key = randomBytes(32);
    const encryption = {
      isEncryptionAvailable: () => true,
      encryptString: (value: string) => { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv); const content = Buffer.concat([cipher.update(value), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), content]); },
      decryptString: (value: Buffer) => { const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12)); decipher.setAuthTag(value.subarray(12, 28)); return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString(); },
    };
    const options = { userDataPath: directory, today: '2026-11-21', config: { supabaseUrl: config.API_URL, publishableKey: config.PUBLISHABLE_KEY, powerSyncUrl: 'http://127.0.0.1:8080' }, encryption };
    let service = await WorkspaceService.open(options);
    try {
      await service.dispatch({ type: 'createPursuit', name: 'Created before signup' });
      const first = `doer-first-${crypto.randomUUID()}@integration.test`;
      await service.dispatch({ type: 'requestEmailCode', email: first });
      await service.dispatch({ type: 'verifyEmailCode', email: first, code: await code(first) });
      const firstScope = (await service.bootstrap()).workspace!;
      const firstId = (await service.bootstrap()).account!.userId!; identities.push(firstId);
      await expect.poll(async () => (await service.bootstrap()).domain.pursuits.map(p => p.name), { timeout: 20_000 }).toContain('Created before signup');
      const encrypted = await readFile(path.join(directory, 'session.encrypted')); expect(encrypted.includes(Buffer.from(first))).toBe(false);
      await expect.poll(async () => (await service.bootstrap()).sync!.pendingCount, { timeout: 20_000 }).toBe(0);
      const beforeSignOut = await service.bootstrap();
      const oldStore = Reflect.get(service, 'store') as WorkspaceDatabase;
      let release!: (state: typeof beforeSignOut.domain) => void;
      vi.spyOn(oldStore, 'load').mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
      const lateBootstrap = service.bootstrap();
      await service.dispatch({ type: 'signOut' });
      release(beforeSignOut.domain);
      expect((await lateBootstrap).workspace!.id).toBe('local');
      expect((await lateBootstrap).domain.pursuits).toHaveLength(0);
      expect((await service.bootstrap()).domain.pursuits).toHaveLength(0);
      const second = `doer-second-${crypto.randomUUID()}@integration.test`;
      await service.dispatch({ type: 'requestEmailCode', email: second }); await service.dispatch({ type: 'verifyEmailCode', email: second, code: await code(second) });
      identities.push((await service.bootstrap()).account!.userId!);
      expect((await service.bootstrap()).domain.pursuits).toHaveLength(0);
      await expect(service.dispatch({ type: 'createPursuit', name: 'Late event', workspace: firstScope })).rejects.toThrow('workspace changed');
      await service.dispatch({ type: 'createPursuit', name: 'Second account only' });
      await service.close(); service = await WorkspaceService.open(options);
      expect((await service.bootstrap()).account!.email).toBe(second);
      await expect.poll(async () => (await service.bootstrap()).domain.pursuits.map(p => p.name), { timeout: 20_000 }).toContain('Second account only');
      expect((await service.bootstrap()).domain.pursuits.some(p => p.name === 'Created before signup')).toBe(false);
      await expect.poll(async () => (await service.bootstrap()).sync!.phase, { timeout: 20_000 }).toBe('synced');
      const remoteDirectory = await mkdtemp('/private/tmp/doer-second-client-');
      await copyFile(path.join(directory, 'session.encrypted'), path.join(remoteDirectory, 'session.encrypted'));
      const remote = await WorkspaceService.open({ ...options, userDataPath: remoteDirectory });
      try {
        await expect.poll(async () => (await remote.bootstrap()).domain.pursuits.map(p => p.name), { timeout: 20_000 }).toContain('Second account only');
      const backup = await service.currentBackup();
      const preview = await service.dispatch({ type: 'previewRestore', backup });
        await remote.dispatch({ type: 'createPursuit', name: 'Changed during confirmation' });
        await expect.poll(async () => (await remote.bootstrap()).sync!.pendingCount, { timeout: 20_000 }).toBe(0);
        await expect(service.dispatch({ type: 'confirmRestore', id: preview.id })).rejects.toThrow('changed after the preview');
      const renewed = await service.dispatch({ type: 'previewRestore', backup });
        expect(JSON.parse(await readFile(renewed.cloudBackupPath, 'utf8')).data.pursuits.length).toBe(2);
      await service.dispatch({ type: 'confirmRestore', id: renewed.id });
        await expect.poll(async () => (await remote.bootstrap()).domain.pursuits.map(p => p.name), { timeout: 20_000 }).toEqual(['Second account only']);
        await expect.poll(async () => (await service.bootstrap()).domain.pursuits.map(p => p.name), { timeout: 20_000 }).toEqual(['Second account only']);
      } finally { await remote.close(); }
      await service.close();
      const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Simulated offline network'));
      try {
        service = await WorkspaceService.open(options);
        expect((await service.bootstrap()).account!.email).toBe(second);
        expect((await service.bootstrap()).domain.pursuits[0].name).toBe('Second account only');
        await service.dispatch({ type: 'createPursuit', name: 'Saved while offline' });
        await service.close();
      } finally { network.mockRestore(); }
      service = await WorkspaceService.open(options);
      await expect.poll(async () => (await service.bootstrap()).domain.pursuits.map(p => p.name), { timeout: 20_000 }).toContain('Saved while offline');
      await expect.poll(async () => (await service.bootstrap()).sync!.phase, { timeout: 20_000 }).toBe('synced');

    } finally { await service.close(); }
  }, 90_000);
});
