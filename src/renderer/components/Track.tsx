import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Hourglass, ListTodo, Pause, Pencil, Play as PlayIcon, Plus, Repeat2, TimerReset, Trash2 } from 'lucide-react';
import { doerRepository } from '../../data/repository';
import {
  selectActivePursuits,
  selectBlocks,
  selectMovesForPursuitDay,
  selectPlaysForPursuitBucket,
  selectStatusForPursuitDay,
} from '../../domain/selectors';
import { addDays, compareDays, formatDay } from '../../shared/date';
import type { Block, Play, DoerSnapshot, LocalDate, Pursuit, StatusValue, TimerSnapshot } from '../../shared/types';
import { elapsedFor, useNow } from '../hooks';
import { formatClock } from '../clock';
import { DeleteButton, EditableText, EmptyNote, EmptyState, InlineInput } from './ui';
import { allocationSecondsFromParts, formatAllocation, splitAllocation } from '../duration';
import { PlayCheck } from './PlayCheck';
import { TimerClock } from './TimerClock';

const statuses: Array<{ value: StatusValue; label: string }> = [
  { value: 'nothing', label: 'Nothing' },
  { value: 'thought', label: 'Thought' },
  { value: 'moved', label: 'Moved' },
];

function CelebrationBurst({ className = '' }: { className?: string }) {
  return <span className={`celebration-burst ${className}`} aria-hidden>{Array.from({ length: 14 }, (_, index) => <i key={index} />)}</span>;
}

function PlayPeek({ play, day }: { play: Play; day: LocalDate }) {
  return (
    <div className="peek-play play-completion-row">
      <PlayCheck play={play} onComplete={() => doerRepository.completePlay(play.id, day)} />
      <span className="play-name"><span className="play-text">{play.text}</span>{play.recurrence === 'daily' && <Repeat2 className="recurring-mark" size={13} aria-label="Recurring daily" />}</span>
    </div>
  );
}

function TrackPursuit({ snapshot, pursuit, day }: { snapshot: DoerSnapshot; pursuit: Pursuit; day: LocalDate }) {
  const [expanded, setExpanded] = useState(false);
  const [composingMove, setComposingMove] = useState(false);
  const [celebratingStatus, setCelebratingStatus] = useState(false);
  const [celebratedMoveId, setCelebratedMoveId] = useState<string | null>(null);
  const celebrationTimers = useRef<number[]>([]);
  useEffect(() => () => celebrationTimers.current.forEach((timer) => window.clearTimeout(timer)), []);
  const status = selectStatusForPursuitDay(snapshot, pursuit.id, day);
  const moves = selectMovesForPursuitDay(snapshot, pursuit.id, day);
  const plays = selectPlaysForPursuitBucket(snapshot, pursuit.id, day, 'now');
  return (
    <article className={`track-pursuit ${expanded ? 'expanded' : ''}`}>
      <div className="pursuit-heading">
        <h3>{pursuit.name}</h3>
        <button className={`move-compose-trigger ${composingMove ? 'active' : ''}`} aria-label="Record a move" title={`Record a move for ${pursuit.name}`} onClick={() => setComposingMove(true)}>
          <Plus size={14} /><span>Record a move</span>
        </button>
        <button className="pursuit-expand pursuit-chevron" aria-label={`${expanded ? 'Hide' : 'Show'} plays for ${pursuit.name}`} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <ChevronDown className="expand-chevron" size={15} />
        </button>
      </div>
      <div className="status-control" role="group" data-status={status} aria-label={`Status for ${pursuit.name}`}>
        <span className="status-selection" aria-hidden />
        {statuses.map((item) => <button key={item.value} className={`${item.value} ${status === item.value ? 'selected' : ''}`} onClick={() => {
          const enteringMoved = item.value === 'moved' && status !== 'moved';
          void doerRepository.setStatus(pursuit.id, day, item.value).then(() => {
            if (enteringMoved) {
              setCelebratingStatus(true);
              celebrationTimers.current.push(window.setTimeout(() => setCelebratingStatus(false), 850));
            }
          });
        }}><i />{item.label}</button>)}
        {celebratingStatus && <CelebrationBurst className="status-celebration" />}
      </div>
      {(moves.length > 0 || composingMove) && <div className="moves-list">
        {moves.map((move) => (
          <div className={`move-row ${celebratedMoveId === move.id ? 'just-added' : ''}`} key={move.id}>
            <span>→</span>
            <span className="move-entry-content"><EditableText value={move.text} onCommit={(text) => doerRepository.updateMove(move.id, text)} />{celebratedMoveId === move.id && <CelebrationBurst className="move-celebration" />}</span>
            <DeleteButton label="Delete move" onClick={() => void doerRepository.deleteMove(move.id)} />
          </div>
        ))}
        {composingMove && <InlineInput placeholder="Record a move…" showSubmit={false} autoFocus onCancel={() => setComposingMove(false)} onSubmitted={() => setComposingMove(false)} onSubmit={async (text) => {
          const move = await doerRepository.createMove(pursuit.id, day, text);
          setCelebratedMoveId(move.id);
          celebrationTimers.current.push(window.setTimeout(() => setCelebratedMoveId((current) => current === move.id ? null : current), 1200));
          return move;
        }} />}
      </div>}
      <div className={`play-reveal ${expanded ? 'open' : ''}`} aria-hidden={!expanded}>
        <div className="play-reveal-inner">
          <div className="play-peek">
          <span className="eyebrow">Plays</span>
          {plays.map((play) => <PlayPeek play={play} day={day} key={play.id} />)}
          {!plays.length && <EmptyNote>No plays in Now.</EmptyNote>}
          </div>
        </div>
      </div>
    </article>
  );
}

function TimerBlock({ block, snapshot, enabled }: { block: Block; snapshot: TimerSnapshot; enabled: boolean }) {
  const active = snapshot.active?.id === block.id;
  const now = useNow(active && snapshot.active?.phase === 'running');
  const elapsed = elapsedFor(snapshot, block.id, now);
  const progress = Math.min(1, elapsed / (block.allocationSeconds * 1000));
  const overtime = elapsed > block.allocationSeconds * 1000;
  const remaining = block.allocationSeconds * 1000 - elapsed;
  return (
    <div className={`timer-block ${active ? 'active' : ''} ${overtime ? 'overtime' : ''}`}>
      <div className="timer-block-main"><strong>{block.name}</strong><span>{active ? `${overtime ? '+' : ''}${formatClock(remaining)}` : formatAllocation(block.allocationSeconds)}</span></div>
      <button className={`block-play ${active ? 'active' : ''}`} disabled={!enabled} title={enabled ? (active ? 'Pause or resume' : `Start ${block.name}`) : 'Timers are only available on today'} onClick={() => {
        if (active) void (snapshot.active?.phase === 'running' ? window.doer.timer.pause() : window.doer.timer.resume());
        else void window.doer.timer.start({ id: block.id, name: block.name, allocationSeconds: block.allocationSeconds });
      }}>
        {active && snapshot.active?.phase === 'running' ? <Pause size={14} fill="currentColor" /> : <PlayIcon size={14} fill="currentColor" />}
      </button>
      <div className="progress-line"><i style={{ width: `${progress * 100}%` }} /></div>
    </div>
  );
}

function BlockEditorRow({ block }: { block: Block }) {
  const initialDuration = splitAllocation(block.allocationSeconds);
  const [name, setName] = useState(block.name);
  const [hours, setHours] = useState(String(initialDuration.hours));
  const [minutes, setMinutes] = useState(String(initialDuration.minutes));
  const skipBlurCommit = useRef(false);

  const reset = () => {
    const duration = splitAllocation(block.allocationSeconds);
    setName(block.name);
    setHours(String(duration.hours));
    setMinutes(String(duration.minutes));
  };
  const commit = async () => {
    const nextName = name.trim() || block.name;
    const allocationSeconds = allocationSecondsFromParts(Number(hours) || 0, Number(minutes) || 0);
    const normalized = splitAllocation(allocationSeconds);
    setName(nextName);
    setHours(String(normalized.hours));
    setMinutes(String(normalized.minutes));
    if (nextName !== block.name || allocationSeconds !== block.allocationSeconds) {
      await doerRepository.updateBlock(block.id, { name: nextName, allocationSeconds });
      await window.doer.timer.syncActiveBlock({ id: block.id, name: nextName, allocationSeconds });
    }
  };
  const handleKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') event.currentTarget.blur();
    if (event.key === 'Escape') { skipBlurCommit.current = true; reset(); event.currentTarget.blur(); }
  };
  const commitOnBlur = () => {
    if (skipBlurCommit.current) skipBlurCommit.current = false;
    else void commit();
  };

  return (
    <div className="block-editor-row">
      <div className="block-editor-main">
        <input className="block-name-input" aria-label={`${block.name} name`} value={name} onChange={(event) => setName(event.target.value)} onBlur={commitOnBlur} onKeyDown={handleKey} />
        <div className="duration-editor" aria-label={`${block.name} duration`}>
          <label><input aria-label={`${block.name} hours`} type="number" min="0" value={hours} onChange={(event) => setHours(event.target.value)} onBlur={commitOnBlur} onKeyDown={handleKey} /><span>h</span></label>
          <label><input aria-label={`${block.name} minutes`} type="number" min="0" max="59" value={minutes} onChange={(event) => setMinutes(event.target.value)} onBlur={commitOnBlur} onKeyDown={handleKey} /><span>m</span></label>
        </div>
      </div>
      <button className="block-editor-delete" aria-label={`Delete ${block.name}`} title="Delete block" onClick={() => {
        if (!window.confirm(`Delete “${block.name}”?`)) return;
        void window.doer.timer.getSnapshot().then((timer) => { if (timer.active?.id === block.id) void window.doer.timer.stop(); });
        void doerRepository.deleteBlock(block.id);
      }}><Trash2 size={13} /></button>
    </div>
  );
}

function NewBlockForm() {
  return (
    <form className="track-new-block" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const name = String(form.get('name') ?? '').trim();
      const allocationSeconds = allocationSecondsFromParts(Number(form.get('hours')) || 0, Number(form.get('minutes')) || 0);
      if (!name) return;
      void doerRepository.createBlock(name, allocationSeconds);
      event.currentTarget.reset();
    }}>
      <div className="track-new-block-title"><Plus size={14} /><input name="name" aria-label="New block name" placeholder="New block" /></div>
      <div className="duration-editor">
        <label><input name="hours" aria-label="New block hours" type="number" min="0" placeholder="0" /><span>h</span></label>
        <label><input name="minutes" aria-label="New block minutes" type="number" min="0" max="59" placeholder="30" /><span>m</span></label>
        <button type="submit">Add</button>
      </div>
    </form>
  );
}

export function Track({ snapshot, timer }: { snapshot: DoerSnapshot; timer: TimerSnapshot }) {
  const [day, setDay] = useState(snapshot.demoToday);
  const [editingBlocks, setEditingBlocks] = useState(false);
  const pursuits = useMemo(() => selectActivePursuits(snapshot), [snapshot]);
  const blocks = useMemo(() => selectBlocks(snapshot), [snapshot]);
  const isToday = day === snapshot.demoToday;
  const panelActions = (
    <div className="pane-title-actions">
      <button className={`pane-edit-button ${editingBlocks ? 'active' : ''}`} aria-label={editingBlocks ? 'Finish editing timer presets' : 'Edit timer presets'} title={editingBlocks ? 'Done' : 'Edit timer presets'} onClick={() => setEditingBlocks((editing) => !editing)}>{editingBlocks ? <Check size={14} /> : <Pencil size={13} />}</button>
    </div>
  );
  const blockContent = editingBlocks ? (
    <div className="block-editor-list">
      {blocks.map((block) => <BlockEditorRow key={block.id} block={block} />)}
      <NewBlockForm />
    </div>
  ) : (
    <>
      {!isToday && <div className="timer-disabled-note"><TimerReset size={16} /><span>Timers stay with today. Return to today to start one.</span><button onClick={() => setDay(snapshot.demoToday)}>Return to today</button></div>}
      <div className={`timer-blocks ${blocks.length ? '' : 'empty'}`}>
        {blocks.map((block) => <TimerBlock key={block.id} block={block} snapshot={timer} enabled={isToday} />)}
        {!blocks.length && <EmptyState compact icon={<Hourglass size={20} strokeWidth={1.7} />} title="No timer presets" detail="Use Edit to add your first preset." />}
      </div>
    </>
  );
  const pursuitsPane = (
    <section className="pursuits-pane">
      <div className="pane-title"><span>Pursuits</span></div>
      <div className="pursuits-list scroll-pane">
        {pursuits.map((pursuit) => <TrackPursuit key={pursuit.id} snapshot={snapshot} pursuit={pursuit} day={day} />)}
        {!pursuits.length && <EmptyState icon={<ListTodo size={25} strokeWidth={1.7} />} title="Nothing to track yet" detail="Add a pursuit in Plan to begin tracking progress." />}
      </div>
    </section>
  );
  return (
    <div className="mode-page track-page">
      <header className="page-header track-header">
        <div><h1>Track</h1><span className="eyebrow">It’s not about will power, it’s about being brave enough to face the uncertainty</span></div>
        <div className="date-control">
          <button aria-label="Previous day" disabled={compareDays(day, snapshot.minDay) <= 0} onClick={() => setDay(addDays(day, -1))}><ChevronLeft size={15} /></button>
          <div><CalendarDays size={14} /><span>{isToday ? 'Today · ' : ''}{formatDay(day, { weekday: 'long', month: 'short', day: 'numeric' })}</span></div>
          <button aria-label="Next day" disabled={compareDays(day, snapshot.demoToday) >= 0} onClick={() => setDay(addDays(day, 1))}><ChevronRight size={15} /></button>
        </div>
      </header>
      <div className="track-workspace">
        <div className="track-layout">
          {pursuitsPane}
          <aside className="timer-pane">
            <div className="timer-sticky-head">
              <div className="pane-title"><span>Timer</span>{panelActions}</div>
              <TimerClock snapshot={timer} compact />
            </div>
            <div className="timer-presets-scroll scroll-pane">{blockContent}</div>
          </aside>
        </div>
      </div>
    </div>
  );
}
