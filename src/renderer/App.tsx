import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ChartNoAxesCombined, CircleQuestionMark, Download, Hourglass, ListChecks, ListTodo, Moon, Palette, Sun, Upload } from 'lucide-react';
import type { ColorTheme, Mode } from '../shared/types';
import { appStore } from './app-store';
import { useDomainState, usePreferences, useTimerState } from './hooks';
import { Plan } from './components/Plan';
import { Track } from './components/Track';
import { Review } from './components/Review';
import { WhatsNow } from './components/WhatsNow';
import { Onboarding } from './components/Onboarding';
import { AccountControls, SyncConflicts } from './components/AccountControls';

const nav: Array<{ mode: Mode; label: string; shortcut: string; icon: typeof Hourglass }> = [
  { mode: 'plan', label: 'Plan', shortcut: '⌘1', icon: ListTodo },
  { mode: 'track', label: 'Track', shortcut: '⌘2', icon: Hourglass },
  { mode: 'review', label: 'Review', shortcut: '⌘3', icon: ChartNoAxesCombined },
];

const colorThemes: Array<{ id: ColorTheme; label: string }> = [
  { id: 'ember', label: 'Ember' },
  { id: 'saffron', label: 'Saffron' },
  { id: 'moss', label: 'Moss' },
  { id: 'cornflower', label: 'Cornflower' },
];

export function App() {
  const [mode, setMode] = useState<Mode>('track');
  const [showWhatsNow, setShowWhatsNow] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [showConflicts, setShowConflicts] = useState(false);
  const appState = useSyncExternalStore(appStore.subscribe, appStore.getState, appStore.getState);
  const identity = appState.account.email ?? 'Local workspace';
  const avatar = appState.account.email?.slice(0, 1).toUpperCase() ?? 'D';
  const [preferences, setPreferences] = usePreferences();
  const [onboardingRequested, setOnboardingRequested] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const showOnboarding = onboardingRequested || (!preferences.onboardingCompleted && !onboardingDismissed);
  const { appearance, colorTheme } = preferences;
  const [planTarget, setPlanTarget] = useState<{ id: string; request: number }>();
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const data = useDomainState();
  const timer = useTimerState();
  useEffect(() => appStore.subscribeNavigation(setMode), []);
  useEffect(() => {
    document.documentElement.dataset.theme = appearance;
    document.documentElement.dataset.palette = colorTheme;
    document.documentElement.style.colorScheme = appearance;
  }, [appearance, colorTheme]);
  useEffect(() => {
    if (!accountOpen) return undefined;
    const closeOutside = (event: PointerEvent) => {
      if (!accountMenuRef.current?.contains(event.target as Node)) setAccountOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAccountOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [accountOpen]);
  const dismissOnboarding = () => {
    setOnboardingRequested(false);
    setOnboardingDismissed(true);
  };
  const completeOnboarding = () => {
    dismissOnboarding();
    if (!preferences.onboardingCompleted) setPreferences({ ...preferences, onboardingCompleted: true });
  };
  return (
    <div className="app-shell">
      <header className="top-navigation">
        <div className="window-drag-region" />
        <nav className="mode-tabs" aria-label="Primary navigation" data-mode={mode}>
          <span className="mode-tab-selection" aria-hidden />
          {nav.map((item) => {
            const Icon = item.icon;
            return <button key={item.mode} title={`${item.label} (${item.shortcut})`} className={mode === item.mode ? 'selected' : ''} onClick={() => setMode(item.mode)}><Icon size={16} strokeWidth={1.8} /><span>{item.label}</span></button>;
          })}
        </nav>
        <div className="top-actions">
          <button className={`whats-now-trigger ${showWhatsNow ? 'active' : ''}`} aria-expanded={showWhatsNow} onClick={() => {
            if (showOnboarding) dismissOnboarding();
            setShowWhatsNow((open) => !open);
          }}><ListChecks size={14} />What’s now</button>
          <button
            type="button"
            className={`help-trigger ${showOnboarding ? 'active' : ''}`}
            aria-label="How Doer works"
            aria-expanded={showOnboarding}
            title="How Doer works"
            onClick={() => {
              setShowWhatsNow(false);
              setAccountOpen(false);
              if (showOnboarding) dismissOnboarding();
              else setOnboardingRequested(true);
            }}
          ><CircleQuestionMark size={17} /></button>
          <div className={`account-menu ${accountOpen ? 'open' : ''}`} ref={accountMenuRef}>
            <button type="button" className="avatar-button" aria-label="Account menu" aria-haspopup="menu" aria-expanded={accountOpen} title="Account" onClick={() => setAccountOpen((open) => !open)}><span>{avatar}</span></button>
            {accountOpen && <div className="account-popover" role="menu" aria-label="Account options">
              <div className="account-identity"><span>{avatar}</span><div><strong>{identity}</strong><small>{appState.account.userId ? 'Synced account' : 'Local data'}</small></div></div>
              <AccountControls key={appState.workspace.epoch} onOpenConflicts={() => { setAccountOpen(false); setShowConflicts(true); }} />
              <button type="button" className="appearance-menu-item" role="switch" aria-checked={appearance === 'light'} aria-label="Light mode" onClick={() => setPreferences({ ...preferences, appearance: appearance === 'dark' ? 'light' : 'dark' })}>
                {appearance === 'light' ? <Sun size={14} /> : <Moon size={14} />}
                <span>Light mode</span>
                <span className={`appearance-switch ${appearance === 'light' ? 'on' : ''}`} aria-hidden><i /></span>
              </button>
              <div className="color-theme-picker">
                <div className="color-theme-label"><Palette size={13} /><span>Color theme</span></div>
                <div className="color-theme-options" role="group" aria-label="Color theme">
                  {colorThemes.map((theme) => <button
                    key={theme.id}
                    type="button"
                    className={colorTheme === theme.id ? 'selected' : ''}
                    aria-label={`${theme.label} theme`}
                    aria-pressed={colorTheme === theme.id}
                    data-color-theme={theme.id}
                    onClick={() => setPreferences({ ...preferences, colorTheme: theme.id })}
                  ><i aria-hidden /><span>{theme.label}</span></button>)}
                </div>
              </div>
              <button type="button" role="menuitem" onClick={() => { setAccountOpen(false); void appStore.importBackup(); }}><Upload size={14} />Import backup…</button>
              <button type="button" role="menuitem" onClick={() => { setAccountOpen(false); void appStore.exportBackup(); }}><Download size={14} />Export backup…</button>
            </div>}
          </div>
        </div>
      </header>
      <main className="main-surface" key={appState.workspace.epoch}>
        {mode === 'plan' && <Plan key={planTarget?.request ?? 0} data={data} selectedPursuitId={planTarget?.id} />}
        {mode === 'track' && <Track data={data} timer={timer} />}
        {mode === 'review' && <Review data={data} />}
      </main>
      {showWhatsNow && <WhatsNow
        key={appState.workspace.epoch}
        data={data}
        onClose={() => setShowWhatsNow(false)}
        onOpenPursuit={(pursuitId) => {
          setPlanTarget((current) => ({ id: pursuitId, request: (current?.request ?? 0) + 1 }));
          setMode('plan');
          setShowWhatsNow(false);
        }}
      />}
      {showConflicts && <SyncConflicts key={appState.workspace.epoch} onClose={() => setShowConflicts(false)} />}
      {showOnboarding && <Onboarding
        onClose={dismissOnboarding}
        onOpenPlan={() => {
          setMode('plan');
          completeOnboarding();
        }}
      />}
    </div>
  );
}
