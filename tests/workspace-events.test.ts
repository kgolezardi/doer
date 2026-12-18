import { localAccount, localSync } from '../src/shared/sync';
import { describe, expect, it } from 'vitest';
import { RendererAppStore } from '../src/renderer/app-store';
import type { AppEvent, AppState, DoerBridge } from '../src/shared/api';
import { createEmptyData } from './fixtures/empty-data';
describe('workspace event isolation', () => {
  it('resets revisions on switching account and rejects events from the previous workspace', async () => {
    let receive: (event: AppEvent) => void = () => undefined;
    const initial: AppState = { account: localAccount(), sync: localSync(), domain: { ...createEmptyData('2026-11-21'), revision: 100 }, preferences: { appearance: 'dark', colorTheme: 'ember', onboardingCompleted: true }, timer: { day: '2026-11-21', active: null, accumulatedMsByBlock: {}, displayMode: 'remaining', revision: 10 }, workspace: { id: 'first', epoch: 1 } };
    const bridge: DoerBridge = { bootstrap: async () => initial, subscribe: callback => { receive = callback; return () => undefined; }, dispatch: window.doer.dispatch, importBackup: async () => ({ status: 'cancelled' }), exportBackup: async () => ({ status: 'cancelled' }) };
    const store = new RendererAppStore(bridge); await store.initialize();
    const switched = { ...initial, domain: { ...initial.domain, revision: 1 }, workspace: { id: 'second', epoch: 2 } };
    receive({ type: 'workspaceChanged', state: switched, workspace: switched.workspace });
    receive({ type: 'domainChanged', domain: { ...initial.domain, today: '2025-01-01', revision: 200 }, workspace: initial.workspace });
    receive({ type: 'timerChanged', timer: { ...initial.timer, revision: 200 }, workspace: initial.workspace });
    expect(store.getState()).toEqual(switched);
    receive({ type: 'domainChanged', domain: { ...switched.domain, revision: 2 }, workspace: switched.workspace });
    expect(store.getDomain().revision).toBe(2);
  });
});
