import { WorkspaceService } from '../../src/main/workspace-service';

/** No network or credentials: every test gets an isolated local workspace. */
export function openLocalService(userDataPath: string, clock = () => new Date(2026, 7, 21, 12).getTime()) {
  return WorkspaceService.open({
    userDataPath, today: '2026-08-21', clock,
    config: { supabaseUrl: '', publishableKey: '', powerSyncUrl: '' },
    encryption: {
      isEncryptionAvailable: () => false,
      encryptString: () => { throw new Error('Local-only tests must not store sessions.'); },
      decryptString: () => { throw new Error('Local-only tests must not read sessions.'); },
    },
  });
}
