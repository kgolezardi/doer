import { _electron as electron, expect, test } from '@playwright/test';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import Database from 'better-sqlite3';
import { WorkspaceDatabase, emptyTimer } from '../../src/main/workspace-database';
import { createLegacyDatabase } from '../fixtures/legacy-database';
import { toLocalDate } from '../../src/shared/date';
import { loadDemoFixture } from '../fixtures/demo-data';

async function prepareFixture(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  const today = toLocalDate(new Date());
  const { backup, data } = loadDemoFixture(today);
  const store = await WorkspaceDatabase.open(path.join(directory, 'workspaces', 'local.sqlite3'), null);
  try {
    await store.replaceLocal(data, today);
    await store.setSetting('preferences', backup.preferences);
    await store.setSetting('timer', emptyTimer(today));
    await store.setSetting('legacyMigrated', true);
  } finally { await store.close(); }
}

test('launches Doer and reaches all three modes plus persistent timer controls', async ({ browserName }, testInfo) => {
  void browserName;
  const userData = testInfo.outputPath('user-data');
  await prepareFixture(userData);
  let app = await electron.launch({ args: ['.', `--doer-data-dir=${userData}`], env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' } });
  await expect.poll(() => app.windows().length).toBe(1);
  const page = app.windows()[0];
  await expect(page.getByRole('heading', { name: 'Track' })).toBeVisible();
  await expect(page.getByText('Choose a preset below to begin')).toBeVisible();
  await expect(page.getByText('9h 30m')).toBeVisible();
  await page.getByRole('button', { name: 'Edit timer presets' }).click();
  await expect(page.getByRole('spinbutton', { name: 'Fast Bundle hours' })).toHaveValue('9');
  await expect(page.getByRole('spinbutton', { name: 'Fast Bundle minutes' })).toHaveValue('30');
  await page.screenshot({ path: test.info().outputPath('track-block-editing.png') });
  await page.getByRole('button', { name: 'Finish editing timer presets' }).click();
  await expect(page.getByRole('button', { name: 'What’s now' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'How Doer works' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
  await page.getByRole('button', { name: 'How Doer works' }).click();
  const onboarding = page.getByRole('dialog', { name: 'Notice what actually moves' });
  await expect(onboarding).toBeVisible();
  await expect(onboarding.getByText('1 of 6')).toBeVisible();
  await page.waitForTimeout(350);
  await page.screenshot({ path: test.info().outputPath('onboarding.png') });
  await onboarding.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Pursuit, Play, Move' })).toBeVisible();
  await page.getByRole('button', { name: 'Close onboarding' }).click();
  await page.getByRole('button', { name: 'Account menu' }).click();
  await expect(page.getByRole('menuitem', { name: 'Import backup…' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Export backup…' })).toBeVisible();
  const appearanceSwitch = page.getByRole('switch', { name: 'Light mode' });
  await expect(appearanceSwitch).toHaveAttribute('aria-checked', 'false');
  await appearanceSwitch.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(appearanceSwitch).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('light');
  await expect(page.getByRole('button', { name: 'Ember theme' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Moss theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'moss');
  await expect(page.getByRole('button', { name: 'Moss theme' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('button', { name: 'Plan' }).click();
  await expect(page.getByRole('heading', { name: 'Plan' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('light-mode-plan.png') });
  await page.getByRole('button', { name: 'Track' }).click();
  await expect(page.locator('.date-control > div')).toHaveCSS('color', 'rgb(48, 54, 66)');
  await expect(page.locator('.move-row .editable').first()).toHaveCSS('color', 'rgb(51, 58, 71)');
  await page.getByRole('button', { name: 'Start Fast Bundle' }).click();
  await expect(page.getByLabel('Pause timer')).toBeVisible();
  await expect(page.getByTitle('Pause or resume')).toHaveCSS('background-color', 'rgb(79, 130, 86)');
  await expect(page.getByLabel('Pause timer')).toHaveCSS('background-color', 'rgb(79, 130, 86)');
  await expect(page.getByTitle('Pause or resume')).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(page.getByLabel('Pause timer')).toHaveCSS('color', 'rgb(255, 255, 255)');
  await page.getByRole('button', { name: 'Show plays for Build my professional network' }).click();
  const completion = page.getByRole('checkbox', { name: /Complete Review my connections/ });
  await completion.click();
  await expect(completion).toHaveAttribute('aria-checked', 'true');
  await expect(completion).toHaveCSS('background-color', 'rgb(79, 130, 86)');
  await expect(completion).toHaveCSS('color', 'rgb(255, 255, 255)');
  await page.waitForTimeout(250);
  await page.screenshot({ path: test.info().outputPath('light-mode.png') });
  await page.getByLabel('Stop timer').click();
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByRole('heading', { name: 'Review' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('light-mode-review.png') });
  await expect(page.getByRole('menuitem', { name: /Logout/ })).toBeHidden();
  await page.getByRole('button', { name: 'Track' }).click();
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('switch', { name: 'Light mode' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('button', { name: 'Sign in or create an account' })).toBeVisible();
  await page.getByRole('button', { name: 'Account menu' }).click();
  await expect(page.getByRole('heading', { name: 'Track' })).toBeVisible();
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('button', { name: 'What’s now' }).click();
  await expect(page.getByRole('dialog', { name: 'What’s now' })).toBeVisible();
  await expect(page.locator('.top-navigation')).toHaveCSS('z-index', '60');
  await expect(page.locator('.whats-now-layer')).toHaveCSS('z-index', '40');
  await expect(page.locator('.pursuit-badge').first()).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'What’s now' }).getByLabel('Recurring daily')).toBeVisible();
  await expect(page.getByRole('button', { name: /Completed today/ })).toHaveAttribute('aria-expanded', 'false');
  await page.waitForTimeout(250);
  await page.screenshot({ path: test.info().outputPath('whats-now.png') });
  await page.getByRole('dialog', { name: 'What’s now' }).getByRole('button', { name: 'Build my professional network' }).click();
  await expect(page.getByRole('heading', { name: 'Plan' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Edit Build my professional network' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('plan.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.send('app:event', { type: 'navigate', mode: 'review' }));
  await expect(page.getByRole('heading', { name: 'Review' })).toBeVisible();
  await page.getByRole('button', { name: 'Daily' }).click();
  await expect(page.getByRole('table', { name: 'Daily pursuit review' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('review-daily-matrix.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.send('app:event', { type: 'navigate', mode: 'track' }));
  await expect(page.getByRole('heading', { name: 'Track' })).toBeVisible();
  await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    await window?.webContents.executeJavaScript(`window.doer.dispatch({ type: 'startTimer', blockId: '00000000-0000-4003-8000-000000000004' })`);
  });
  await expect(page.getByText('Interview Prep', { exact: true }).first()).toBeVisible();
  await expect(page.locator('.clock-value')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('track-timer.png') });
  await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    await window?.webContents.executeJavaScript(`window.doer.dispatch({ type: 'setTimerDisplayMode', mode: 'elapsed' }).then(() => window.doer.dispatch({ type: 'pauseTimer' }))`);
  });
  await expect(page.getByLabel('Resume timer')).toBeVisible();
  await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    await window?.webContents.executeJavaScript(`window.doer.dispatch({ type: 'stopTimer' }).then(() => {
      document.querySelector('.pursuit-expand')?.click();
      document.querySelector('.status-control .moved')?.click();
    })`);
  });
  await page.waitForTimeout(350);
  await expect(page.getByText('Plays').first()).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Complete/ }).first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('track.png') });
  await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    await window?.webContents.executeJavaScript(`window.doer.dispatch({ type: 'startTimer', blockId: '00000000-0000-4003-8000-000000000004' })`);
  });
  await app.close();

  app = await electron.launch({ args: ['.', `--doer-data-dir=${userData}`], env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' } });
  await expect.poll(() => app.windows().length).toBe(1);
  const restoredPage = app.windows()[0];
  await expect(restoredPage.getByText('Interview Prep', { exact: true }).first()).toBeVisible();
  await expect(restoredPage.getByLabel('Pause timer')).toBeVisible();
  await expect(restoredPage.locator('html')).toHaveAttribute('data-palette', 'moss');
  await app.close();
});

test('a brand-new database starts empty and persists onboarding completion', async ({ browserName }, testInfo) => {
  void browserName;
  const userData = testInfo.outputPath('empty-user-data');
  await mkdir(userData, { recursive: true });
  let app = await electron.launch({ args: ['.', `--doer-data-dir=${userData}`], env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' } });
  await expect.poll(() => app.windows().length).toBe(1);
  let page = app.windows()[0];
  const onboarding = page.getByRole('dialog', { name: 'Notice what actually moves' });
  await expect(onboarding).toBeVisible();
  await expect(page.getByText('Nothing to track yet')).toBeVisible();
  await expect(page.getByText('No timer presets')).toBeVisible();
  await onboarding.getByRole('button', { name: 'Close onboarding' }).click();
  await expect(onboarding).toBeHidden();
  await app.close();

  app = await electron.launch({ args: ['.', `--doer-data-dir=${userData}`], env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' } });
  await expect.poll(() => app.windows().length).toBe(1);
  page = app.windows()[0];
  const reopenedOnboarding = page.getByRole('dialog', { name: 'Notice what actually moves' });
  await expect(reopenedOnboarding).toBeVisible();
  await reopenedOnboarding.getByRole('button', { name: 'Go to step 6: Find patterns, not a score' }).click();
  await page.getByRole('dialog', { name: 'Find patterns, not a score' }).getByRole('button', { name: 'Start with Plan' }).click();
  await expect(reopenedOnboarding).toBeHidden();
  await app.close();

  app = await electron.launch({ args: ['.', `--doer-data-dir=${userData}`], env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' } });
  await expect.poll(() => app.windows().length).toBe(1);
  page = app.windows()[0];
  await expect(page.getByRole('dialog', { name: 'Notice what actually moves' })).toBeHidden();
  await app.close();
});

test('the packaged app migrates old SQLite data and normalizes timer state', async ({ browserName }, testInfo) => {
  void browserName;
  const userData = testInfo.outputPath('packaged-user-data');
  const executablePath = path.resolve('out/Doer-darwin-arm64/Doer.app/Contents/MacOS/Doer');
  await mkdir(userData, { recursive: true });
  const { data, backup } = loadDemoFixture(toLocalDate(new Date()));
  const databasePath = path.join(userData, 'doer.sqlite3');
  const staleDay = new Date();
  staleDay.setDate(staleDay.getDate() - 1);
  const seededStore = createLegacyDatabase(databasePath, data, backup.preferences, {
    day: toLocalDate(staleDay),
    active: {
      id: '00000000-0000-4003-8000-000000000004', name: 'Interview Prep',
      allocationSeconds: 3600, phase: 'paused', startedAtMs: null,
    },
    accumulatedMsByBlock: { '00000000-0000-4003-8000-000000000004': 1_800_000 },
    displayMode: 'elapsed', revision: 1,
  });
  seededStore.close();

  const child = spawn(executablePath, [`--doer-data-dir=${userData}`], { stdio: 'ignore' });
  await expect.poll(() => {
    try {
      const store = new Database(path.join(userData, 'workspaces', 'local.sqlite3'), { readonly: true, fileMustExist: true });
      try {
        const row = store.prepare("SELECT value FROM local_settings WHERE id = 'timer'").get() as { value: string } | undefined;
        if (!row) return null;
        const timer = JSON.parse(row.value);
        return { day: timer.day, elapsed: timer.accumulatedMsByBlock };
      } finally { store.close(); }
    } catch { return null; }
  }, { timeout: 15_000 }).toEqual({ day: toLocalDate(new Date()), elapsed: {} });
  expect(child.exitCode).toBeNull();
  child.kill('SIGTERM');
  await once(child, 'exit');
});
