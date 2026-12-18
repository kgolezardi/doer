import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Cloud, LogIn, LogOut, RefreshCw, X } from 'lucide-react';
import { appStore } from '../app-store';
import { type SyncConflict } from '../../shared/sync';

const phaseLabels = { local: 'On this Mac', syncing: 'Syncing…', synced: 'Up to date', offline: 'Offline — changes saved on this Mac', needsSignIn: 'Sign in again to sync', conflicts: 'Changes need your attention', error: 'Sync needs attention' };
export function AccountControls({ onOpenConflicts }: { onOpenConflicts: () => void }) {
  const state = useSyncExternalStore(appStore.subscribe, appStore.getState, appStore.getState);
  const account = state.account; const sync = state.sync;
  const [email, setEmail] = useState(''); const [code, setCode] = useState(''); const [codeSent, setCodeSent] = useState(false);
  const [signingIn, setSigningIn] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [timezone, setTimezone] = useState(account.timezone);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(''); try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const submit = (event: FormEvent) => { event.preventDefault(); void run(async () => {
    if (!codeSent) { await appStore.dispatch({ type: 'requestEmailCode', email }); setCodeSent(true); }
    else { await appStore.dispatch({ type: 'verifyEmailCode', email, code }); setSigningIn(false); setCodeSent(false); setCode(''); }
  }); };
  return <section className="account-sync-controls" aria-label="Account and sync">
    <div className="sync-summary"><Cloud size={14} /><span>{phaseLabels[sync.phase]}</span></div>
    {sync.pendingCount > 0 && <small>{sync.pendingCount} pending change{sync.pendingCount === 1 ? '' : 's'}</small>}
    {!!sync.recoveryCount && <><small>{sync.recoveryCount} changes saved for recovery</small><button onClick={() => void run(async () => { const filename = await appStore.dispatch({ type: 'exportSyncRecovery' }); setError(`Recovery copy saved to ${filename}`); })}>Save recovery copy</button></>}
    {sync.lastSyncedAt && <small>Last synced {new Date(sync.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small>}
    {sync.error && <p className="account-error">{sync.error}</p>}
    {account.userId && <>
      <button type="button" disabled={busy} onClick={() => void run(() => appStore.dispatch({ type: 'retrySync' }))}><RefreshCw size={13} />Retry sync</button>
      {sync.conflicts.length > 0 && <button type="button" onClick={onOpenConflicts}>Review changes ({sync.conflicts.length})</button>}
      <details><summary>Account timezone</summary><form onSubmit={event => { event.preventDefault(); void run(() => appStore.dispatch({ type: 'setAccountTimezone', timezone })); }}><label>Timezone<input aria-label="Account timezone" value={timezone} onChange={event => setTimezone(event.target.value)} placeholder="America/Toronto" /></label><button disabled={busy}>Save timezone</button></form></details>
    </>}
    {(!account.userId || account.needsSignIn || signingIn) && <>
      {!signingIn && <button type="button" disabled={!account.configured} onClick={() => { setEmail(account.email ?? ''); setSigningIn(true); }}><LogIn size={13} />{account.userId ? 'Sign in again' : 'Sign in or create an account'}</button>}
      {signingIn && <form className="account-signin" onSubmit={submit}>
        <label>Email<input aria-label="Sign-in email" type="email" autoComplete="email" required value={email} disabled={codeSent || busy} onChange={event => setEmail(event.target.value)} /></label>
        {codeSent && <><p>Enter the code sent to your email.</p><label>Code<input aria-label="Email verification code" inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={event => setCode(event.target.value)} /></label></>}
        <button disabled={busy}>{busy ? 'Please wait…' : codeSent ? 'Verify and sign in' : 'Send email code'}</button>
        <button type="button" onClick={() => { setCodeSent(false); setSigningIn(false); setError(''); }}>Cancel</button>
        {codeSent && <button type="button" disabled={busy} onClick={() => { setCodeSent(false); setCode(''); }}>Use another email or resend</button>}
        <small>Sign-in enables sync. You can keep using Doer locally.</small>
      </form>}
    </>}
    {account.userId && <button type="button" disabled={busy} onClick={() => void run(() => appStore.dispatch({ type: 'signOut' }))}><LogOut size={13} />Sign out</button>}
    {error && <p className="account-error" role="alert">{error}</p>}
  </section>;
}

export function SyncConflicts({ onClose }: { onClose: () => void }) {
  const current = useSyncExternalStore(appStore.subscribe, appStore.getState, appStore.getState);
  const [conflicts, setConflicts] = useState<SyncConflict[]>(current.sync.conflicts); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [savedPath, setSavedPath] = useState('');
  const [merged, setMerged] = useState<Record<string, string>>({});
  const load = async () => { setConflicts(await appStore.dispatch({ type: 'refreshConflicts' })); };
  useEffect(() => { let mounted = true; void appStore.dispatch({ type: 'refreshConflicts' }).then(c => { if (mounted) setConflicts(c); }).catch(e => { if (mounted) setError(e.message); }); return () => { mounted = false; }; }, []);
  const resolve = async (conflict: SyncConflict, choice: 'local' | 'cloud' | 'merged') => {
    setBusy(true); setError('');
    try { await appStore.dispatch({ type: 'resolveConflict', id: conflict.id, revision: conflict.revision, choice, ...(choice === 'merged' ? { text: merged[conflict.id] } : {}) }); await load(); }
    catch (e) { setError((e as Error).message); await load().catch(() => undefined); } finally { setBusy(false); }
  };
  return <div className="sync-dialog-layer" onMouseDown={event => { if (event.currentTarget === event.target) onClose(); }}>
    <section className="sync-dialog scroll-pane" role="dialog" aria-modal="true" aria-labelledby="sync-conflict-title">
      <header><h2 id="sync-conflict-title">Review conflicting changes</h2><button type="button" className="icon-button" aria-label="Close conflicting changes" onClick={onClose}><X size={18} /></button></header>
      <p>Both versions are saved. Choose the version to keep, or combine their text.</p>
      {error && <p className="account-error" role="alert">{error}</p>}
      {savedPath && <p role="status">Recovery copy saved to {savedPath}</p>}
      {!conflicts.length && !error && <p>No changes need your attention.</p>}
      {conflicts.map(conflict => <article className="sync-conflict" key={conflict.id}>
        <h3>{conflict.reason}</h3>
        {conflict.mutation.changes.map(change => {
          const cloud = conflict.cloud.find(c => c.table === change.table && c.id === change.id)?.after;
          const labels: Record<string, string> = { name: 'Name', text: 'Text', bucket: 'Bucket', recurrence: 'Recurrence', completed_on: 'Completed on', status: 'Status', day: 'Date', allocation_seconds: 'Budget in seconds', sort_order: 'Position', now_sort_order: 'Position in Now', archived_at: 'Archived on' };
          const describe = (row: typeof cloud) => row ? row.deleted_at ? 'Deleted' : Object.entries(labels).filter(([key]) => key in row).map(([key, label]) => `${label}: ${row[key] ?? '—'}`).join('\n') : 'Absent';
          return <div className="conflict-versions" key={`${change.table}:${change.id}`}><div><strong>Local</strong><p>{describe(change.after)}</p></div><div><strong>Cloud</strong><p>{describe(cloud)}</p></div></div>;
        })}
        {conflict.mutation.changes.length === 1 && (conflict.mutation.changes[0].after?.text || conflict.mutation.changes[0].after?.name) && <label>Combined text<textarea aria-label={`Combined text for ${conflict.id}`} value={merged[conflict.id] ?? ''} onChange={event => setMerged({ ...merged, [conflict.id]: event.target.value })} /></label>}
        <footer><button disabled={busy} onClick={() => void resolve(conflict, 'local')}>Keep local</button><button disabled={busy} onClick={() => void resolve(conflict, 'cloud')}>Keep cloud</button>{conflict.mutation.changes.length === 1 && <button disabled={busy || !merged[conflict.id]?.trim()} onClick={() => void resolve(conflict, 'merged')}>Use combined text</button>}<button disabled={busy} onClick={() => { void appStore.dispatch({ type: 'saveConflictRecovery', id: conflict.id }).then(setSavedPath).catch(e => setError(e.message)); }}>Save recovery copy</button></footer>
      </article>)}
    </section>
  </div>;
}
