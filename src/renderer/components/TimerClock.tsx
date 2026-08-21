import { Pause, Play, Square } from 'lucide-react';
import { appStore } from '../app-store';
import { elapsedFor, useNow } from '../hooks';
import type { TimerState } from '../../shared/types';
import { Segment } from './ui';
import { formatClock } from '../clock';

function formatLargeClock(milliseconds: number): string {
  const totalSeconds = Math.floor(Math.abs(milliseconds) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, '0')).join(':');
}

function AnimatedClock({ value, overtime }: { value: number; overtime: boolean }) {
  const formatted = formatLargeClock(value);
  return (
    <div className={`clock-value ${overtime ? 'overtime' : ''}`} aria-label={`${overtime ? 'Overtime ' : ''}${formatClock(value)}`}>
      {overtime && <span className="clock-sign" aria-hidden>+</span>}
      {formatted.split('').map((character, index) => character === ':'
        ? <span className="clock-separator" aria-hidden key={`separator-${index}`}>:</span>
        : <span className="clock-digit-window" aria-hidden key={`window-${index}`}><span className="clock-digit" key={`${index}-${character}`}>{character}</span></span>)}
    </div>
  );
}

export function TimerClock({ state, compact = false }: { state: TimerState; compact?: boolean }) {
  const active = state.active;
  const now = useNow(active?.phase === 'running');
  const elapsed = active ? elapsedFor(state, active.id, now) : 0;
  const remaining = active ? active.allocationSeconds * 1000 - elapsed : 0;
  const overtime = state.displayMode === 'remaining' && remaining < 0;
  const shown = active && state.displayMode === 'remaining' ? remaining : elapsed;

  return (
    <div className={`timer-clock ${compact ? 'compact' : 'expanded'} ${active?.phase ?? 'idle'}`}>
      <h2>{active?.name ?? 'Choose a preset below to begin'}</h2>
      <AnimatedClock value={shown} overtime={overtime} />
      <Segment
        label="Timer display"
        value={state.displayMode}
        onChange={(mode) => void appStore.dispatch({ type: 'setTimerDisplayMode', mode })}
        options={[{ value: 'remaining', label: 'Remaining' }, { value: 'elapsed', label: 'Elapsed' }]}
      />
      {active && <div className="timer-actions">
        <button className="round-control primary" aria-label={active.phase === 'running' ? 'Pause timer' : 'Resume timer'} onClick={() => void appStore.dispatch({ type: active.phase === 'running' ? 'pauseTimer' : 'resumeTimer' })}>
          {active.phase === 'running' ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
        </button>
        <button className="round-control" aria-label="Stop timer" onClick={() => void appStore.dispatch({ type: 'stopTimer' })}><Square size={15} fill="currentColor" /></button>
      </div>}
    </div>
  );
}
