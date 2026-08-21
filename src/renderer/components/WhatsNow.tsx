import { type DragEvent, useEffect, useMemo, useState } from 'react';
import { ChevronDown, GripVertical, ListTree, Repeat2, X } from 'lucide-react';
import { appStore } from '../app-store';
import {
  selectCompletedPlaysForDay,
  selectNowPlaysAcrossActivePursuits,
  selectPursuitsById,
} from '../../domain/selectors';
import type { Play, DomainState } from '../../shared/types';
import { EditableText, EmptyNote } from './ui';
import { setRowDragPreview } from '../drag-preview';
import { useDragAutoScroll } from '../drag-auto-scroll';
import { PlayCheck } from './PlayCheck';

type DropEdge = 'before' | 'after';

export function WhatsNow({ data, onClose, onOpenPursuit }: { data: DomainState; onClose: () => void; onOpenPursuit: (pursuitId: string) => void }) {
  const autoScroll = useDragAutoScroll<HTMLDivElement>();
  const [dropTarget, setDropTarget] = useState<{ id: string | null; edge: DropEdge } | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const pursuitsById = useMemo(() => selectPursuitsById(data), [data]);
  const activePursuits = useMemo(() => selectPursuitsById(data, true), [data]);
  const plays = useMemo(() => selectNowPlaysAcrossActivePursuits(data, data.today), [data]);
  const completedPlays = useMemo(() => selectCompletedPlaysForDay(data, data.today), [data]);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);

  const dropAt = (event: DragEvent<HTMLElement>, rawIndex: number) => {
    const id = event.dataTransfer.getData('text/now-play-id');
    setDropTarget(null);
    if (!id) return;
    const sourceIndex = plays.findIndex((play) => play.id === id);
    const targetIndex = sourceIndex >= 0 && sourceIndex < rawIndex ? rawIndex - 1 : rawIndex;
    void appStore.dispatch({ type: 'reorderNowPlay', id, targetIndex });
  };

  return (
    <div className="whats-now-layer" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="whats-now-panel" role="dialog" aria-modal="true" aria-labelledby="whats-now-title">
        <header className="whats-now-header">
          <div><h2 id="whats-now-title">What’s now</h2></div>
          <div className="whats-now-header-actions">
            <span>{plays.length} play{plays.length === 1 ? '' : 's'}</span>
            <button
              className="icon-button"
              aria-label="Sort plays by pursuit"
              title="Sort by pursuit"
              onClick={() => {
                if (window.confirm('Sort What’s now by pursuit? This will replace your current manual order.')) {
                  void appStore.dispatch({ type: 'sortNowPlaysByPursuit' });
                }
              }}
            ><ListTree size={16} /></button>
            <button className="icon-button" aria-label="Close What’s now" onClick={onClose} autoFocus><X size={16} /></button>
          </div>
        </header>
        <div
          className="whats-now-list scroll-pane"
          {...autoScroll}
          onDragOver={(event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            setDropTarget({ id: null, edge: 'after' });
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null);
          }}
          onDrop={(event) => {
            event.preventDefault();
            dropAt(event, plays.length);
          }}
        >
          {plays.map((play, index) => {
            const pursuit = activePursuits.get(play.pursuitId)!;
            return <NowPlayRow
              key={play.id}
              play={play}
              pursuitId={pursuit.id}
              pursuitName={pursuit.name}
              day={data.today}
              dropEdge={dropTarget?.id === play.id ? dropTarget.edge : undefined}
              onDragPosition={(id, edge) => setDropTarget({ id, edge })}
              onDrop={(event, edge) => dropAt(event, index + (edge === 'after' ? 1 : 0))}
              onDragEnd={() => setDropTarget(null)}
              onOpenPursuit={onOpenPursuit}
            />;
          })}
          <div className={`whats-now-drop-end ${dropTarget?.id === null ? 'active' : ''}`} aria-hidden />
          {!plays.length && <EmptyNote>No plays in Now.</EmptyNote>}
          <section className={`completed-today ${showCompleted ? 'open' : ''}`} aria-label="Completed today">
            <button className="completed-today-toggle" aria-expanded={showCompleted} onClick={() => setShowCompleted((open) => !open)}>
              <span><ChevronDown size={15} />Completed today</span><small>{completedPlays.length}</small>
            </button>
            {showCompleted && (
              <div className="completed-today-list">
                {completedPlays.map((play) => (
                  <CompletedPlayRow key={play.id} play={play} pursuitName={pursuitsById.get(play.pursuitId)!.name} onOpenPursuit={onOpenPursuit} />
                ))}
                {!completedPlays.length && <EmptyNote>No plays completed today.</EmptyNote>}
              </div>
            )}
          </section>
        </div>
      </section>
    </div>
  );
}

function CompletedPlayRow({ play, pursuitName, onOpenPursuit }: { play: Play; pursuitName: string; onOpenPursuit: (pursuitId: string) => void }) {
  return (
    <div className="whats-now-row completed-play-row">
      <span aria-hidden />
      <PlayCheck play={play} played onComplete={() => Promise.resolve()} />
      <span className="play-name"><span className="play-text">{play.text}</span>{play.recurrence === 'daily' && <Repeat2 className="recurring-mark" size={13} aria-label="Recurring daily" />}</span>
      <button className="pursuit-badge" title={`Open ${pursuitName} in Plan`} onClick={() => onOpenPursuit(play.pursuitId)}>{pursuitName}</button>
    </div>
  );
}

function NowPlayRow({ play, pursuitId, pursuitName, day, dropEdge, onDragPosition, onDrop, onDragEnd, onOpenPursuit }: {
  play: Play;
  pursuitId: string;
  pursuitName: string;
  day: string;
  dropEdge?: DropEdge;
  onDragPosition: (id: string, edge: DropEdge) => void;
  onDrop: (event: DragEvent<HTMLDivElement>, edge: DropEdge) => void;
  onDragEnd: () => void;
  onOpenPursuit: (pursuitId: string) => void;
}) {
  const edgeFromPointer = (event: DragEvent<HTMLDivElement>): DropEdge => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
  };
  return (
    <div
      className={`whats-now-row play-completion-row ${dropEdge ? `drop-${dropEdge}` : ''}`}
      onDragOver={(event) => {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        onDragPosition(play.id, edgeFromPointer(event));
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onDrop(event, edgeFromPointer(event));
      }}
    >
      <span
        className="whats-now-drag-handle"
        draggable
        title="Drag to prioritize"
        onDragStart={(event) => {
          setRowDragPreview(event, '.whats-now-row', 'text/now-play-id', play.id);
        }}
        onDragEnd={onDragEnd}
      ><GripVertical size={14} aria-hidden /></span>
      <PlayCheck play={play} onComplete={() => appStore.dispatch({ type: 'completePlay', id: play.id, day })} />
      <span className="play-name"><EditableText className="play-text" value={play.text} onCommit={(text) => appStore.dispatch({ type: 'updatePlay', id: play.id, text })} />{play.recurrence === 'daily' && <Repeat2 className="recurring-mark" size={13} aria-label="Recurring daily" />}</span>
      <button className="pursuit-badge" title={`Open ${pursuitName} in Plan`} onClick={() => onOpenPursuit(pursuitId)}>{pursuitName}</button>
    </div>
  );
}
