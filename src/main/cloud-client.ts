import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { readFile, writeFile, mkdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { AccountState } from '../shared/sync';
import { CloudError, readCloudResponse } from '../shared/cloud-error';
import publicConfig from './cloud.public.json';

export interface CloudConfig { supabaseUrl: string; publishableKey: string; powerSyncUrl: string }
export interface SessionEncryption { encryptString(value: string): Buffer; decryptString(value: Buffer): string; isEncryptionAvailable(): boolean }
export const cloudConfig = (): CloudConfig => ({
  supabaseUrl: process.env.DOER_SUPABASE_URL ?? publicConfig.supabaseUrl,
  publishableKey: process.env.DOER_SUPABASE_KEY ?? publicConfig.publishableKey,
  powerSyncUrl: process.env.DOER_POWERSYNC_URL ?? publicConfig.powerSyncUrl,
});
export class CloudClient {
  readonly client: SupabaseClient | null;
  private readonly sessionPath: string;
  constructor(readonly config: CloudConfig, directory: string, private readonly encryption: SessionEncryption) {
    this.sessionPath = path.join(directory, 'session.encrypted');
    const sessionPath = this.sessionPath;
    this.client = config.supabaseUrl && config.publishableKey ? createClient(config.supabaseUrl, config.publishableKey, {
      auth: { detectSessionInUrl: false, persistSession: true, autoRefreshToken: true,
        storage: {
          getItem: async () => {
            try { return encryption.decryptString(await readFile(sessionPath)); }
            catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw new Error('Saved sign-in could not be decrypted. Sign in again.', { cause: error }); }
          },
          setItem: async (_key, value) => {
            if (!encryption.isEncryptionAvailable()) throw new Error('Secure session storage is unavailable.');
            await mkdir(directory, { recursive: true });
            const temporary = `${sessionPath}.tmp`;
            await writeFile(temporary, encryption.encryptString(value), { mode: 0o600 });
            await rename(temporary, sessionPath);
          },
          removeItem: async () => { await unlink(sessionPath).catch(error => { if (error.code !== 'ENOENT') throw error; }); },
        },
      },
    }) : null;
  }
  /** Read the encrypted local identity without waiting for an online token refresh. */
  async cachedAccount(): Promise<AccountState | null> {
    try {
      const cached = JSON.parse(this.encryption.decryptString(await readFile(this.sessionPath))) as { user?: { id?: string; email?: string } };
      if (!cached.user?.id) return null;
      return { configured: !!this.client, userId: cached.user.id, email: cached.user.email ?? null, needsSignIn: false, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Error('Saved sign-in could not be decrypted. Sign in again.', { cause: error });
    }
  }
  async requestCode(email: unknown): Promise<void> {
    if (!this.client) throw new Error('Cloud sign-in has not been configured.');
    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
    const { error } = await this.client.auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: true } });
    if (error) throw new CloudError(error.message, error.status ?? 400, error.code ?? error.name);
  }
  async verifyCode(email: string, token: string): Promise<AccountState> {
    if (!this.client) throw new Error('Cloud sign-in has not been configured.');
    if (!/^\d{6,10}$/.test(token)) throw new Error('Enter the code from your email.');
    const { error } = await this.client.auth.verifyOtp({ email, token, type: 'email' });
    if (error) throw new CloudError(error.message, error.status ?? 400, error.code ?? error.name);
    this.client.auth.startAutoRefresh();
    return this.account();
  }
  async account(): Promise<AccountState> {
    const session = (await this.client?.auth.getSession())?.data.session;
    return { configured: !!this.client, userId: session?.user.id ?? null, email: session?.user.email ?? null, needsSignIn: !!session && (session.expires_at ?? 0) * 1000 < Date.now(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }
  async token(expectedUserId?: string): Promise<string> {
    if (!this.client) throw new Error('Sign in to sync your account.');
    let { data: { session }, error } = await this.client.auth.getSession();
    if (session && (session.expires_at ?? 0) * 1000 < Date.now() + 60_000) {
      const refreshed = await this.client.auth.refreshSession(); session = refreshed.data.session; error = refreshed.error;
    }
    if (error) {
      if (error.name === 'AuthRetryableFetchError' || (error.status ?? 0) >= 500) throw new CloudError('Cloud is unreachable. Your changes remain saved on this Mac.', error.status ?? 0, error.name);
      throw new CloudError('Sign in again to resume sync.', 401, error.name);
    }
    if (!session) throw new CloudError('Sign in again to resume sync.', 401, 'session_required');
    if (expectedUserId && session.user.id !== expectedUserId) throw new CloudError('The account changed while syncing.', 409, 'workspace_changed');
    return session.access_token;
  }
  async call<T>(action: string, input: object = {}, expectedUserId?: string, signal?: AbortSignal): Promise<T> {
    const response = await fetch(`${this.config.supabaseUrl}/functions/v1/doer-api`, {
      method: 'POST', headers: { apikey: this.config.publishableKey, Authorization: `Bearer ${await this.token(expectedUserId)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, action }), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000),
    });
    return readCloudResponse<T>(response);
  }
  async signOut(): Promise<void> {
    try { await this.client?.auth.signOut({ scope: 'local' }); }
    finally { this.client?.auth.stopAutoRefresh(); await unlink(this.sessionPath).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  }
  close(): void { this.client?.auth.stopAutoRefresh(); }
}
