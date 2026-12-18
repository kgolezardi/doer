// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceDatabase, emptyTimer } from '../src/main/workspace-database';
import { migrateLegacy } from '../src/main/legacy-migration';
import { createLegacyDatabase } from './fixtures/legacy-database';
import { loadDemoFixture } from './fixtures/demo-data';

const today = '2026-08-21';
const directories: string[] = [], databases: WorkspaceDatabase[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function fixture(version: 1 | 2 | 3 = 3) {
  const directory = await mkdtemp(path.join(tmpdir(), 'doer-upgrade-')); directories.push(directory);
  const filename = path.join(directory, 'doer.sqlite3');
  const { data, backup } = loadDemoFixture(today);
  const block = data.blocks[0];
  const timer = { ...emptyTimer(today), active: { id: block.id, name: block.name, allocationSeconds: block.allocationSeconds, phase: 'running' as const, startedAtMs: 1000 }, accumulatedMsByBlock: { [block.id]: 9000 } };
  const source = createLegacyDatabase(filename, data, backup.preferences, timer, version);
  const workspace = await WorkspaceDatabase.open(path.join(directory, 'workspace.sqlite3'), null); databases.push(workspace);
  return { filename, data, backup, timer, source, workspace };
}
describe('one-way legacy migration', () => {
  it.each([1, 2, 3] as const)('preserves entities, dates, ordering, preferences and running timers from schema %i without modifying the original', async version => {
    const { source, filename, workspace, data, backup, timer } = await fixture(version); source.close();
    const original = await readFile(filename);
    await migrateLegacy(filename, workspace, today);
    const migrated = await workspace.load(today);
    for (const key of ['pursuits', 'plays', 'moves', 'statuses', 'blocks'] as const) expect([...migrated[key]].sort((a, b) => a.id.localeCompare(b.id))).toEqual([...data[key]].sort((a, b) => a.id.localeCompare(b.id)));
    expect(migrated.earliestRecordedDay).toBe(data.earliestRecordedDay);
    expect(await workspace.setting('preferences', null)).toEqual({ ...backup.preferences, onboardingCompleted: version === 3 });
    expect(await workspace.setting('timer', null)).toEqual(timer);
    expect(await readFile(filename)).toEqual(original);
    expect((await workspace.db.getUploadQueueStats()).count).toBe(0);
  });

  it('includes committed WAL writes in the recovery snapshot', async () => {
    const { source, filename, workspace, data } = await fixture();
    try {
      source.pragma('journal_mode = WAL'); source.pragma('wal_autocheckpoint = 0');
      source.prepare('UPDATE pursuits SET name = ? WHERE id = ?').run('Committed in WAL', data.pursuits[0].id);
      const before = await readFile(filename);
      await migrateLegacy(filename, workspace, today);
      expect((await workspace.load(today)).pursuits.find(p => p.id === data.pursuits[0].id)?.name).toBe('Committed in WAL');
      expect(await readFile(filename)).toEqual(before);
    } finally { source.close(); }
  });

  it('resumes from the retained snapshot after interruption, even without the original', async () => {
    const { source, filename, workspace, data, timer } = await fixture(); source.close();
    const originalSave = workspace.setSetting.bind(workspace);
    workspace.setSetting = async (key, value, tx) => { if (key === 'timer') throw new Error('Interrupted'); await originalSave(key, value, tx); };
    await expect(migrateLegacy(filename, workspace, today)).rejects.toThrow('Interrupted');
    expect(await workspace.setting('legacyMigrated', false)).toBe(false);
    workspace.setSetting = originalSave;
    await rm(filename);
    await migrateLegacy(filename, workspace, today);
    expect((await workspace.load(today)).plays).toHaveLength(data.plays.length);
    expect(await workspace.setting('timer', null)).toEqual(timer);
    expect(await workspace.setting('legacyMigrated', false)).toBe(true);
    await workspace.execute({ type: 'createPursuit', name: 'After upgrade' }, today);
    await migrateLegacy(filename, workspace, today);
    expect((await workspace.load(today)).pursuits.some(p => p.name === 'After upgrade')).toBe(true);
  });
});
