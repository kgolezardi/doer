import { type DragEvent, type KeyboardEvent, type PointerEvent, useMemo, useRef, useState } from 'react';
import { Archive, ArchiveRestore, ChevronRight, GripVertical, ListTodo, Repeat2, Trash2 } from 'lucide-react';
import { appStore } from '../app-store';
import {
  selectOpenPlayCountForPursuit,
  selectPlaysForPursuitBucket,
  selectPursuits,
  selectPursuitsByArchiveState,
} from '../../domain/selectors';
import type { Play, PlayBucket, DomainState, Pursuit } from '../../shared/types';
import { EditableText, EmptyState, InlineInput, Segment } from './ui';
import { setRowDragPreview } from '../drag-preview';
import { useDragAutoScroll } from '../drag-auto-scroll';
import { PlayCheck } from './PlayCheck';

const pursuitPaneMin = 240;
const pursuitPaneMax = 520;
const pursuitPaneDefault = 310;

type PlayDropEdge = 'before' | 'after';

function PlayCard({ play, day, played, dropEdge, onDragPosition, onDropPlay, onDragEnd }: {
  play: Play;
  day: string;
  played: boolean;
  dropEdge?: PlayDropEdge;
  onDragPosition: (playId: string, edge: PlayDropEdge) => void;
  onDropPlay: (event: DragEvent<HTMLDivElement>, playId: string, edge: PlayDropEdge) => void;
  onDragEnd: () => void;
}) {
  const edgeFromPointer = (event: DragEvent<HTMLDivElement>): PlayDropEdge => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
  };
  return (
    <div
      className={`play-card play-completion-row ${dropEdge ? `drop-${dropEdge}` : ''}`}
      onDragOver={(event) => {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        onDragPosition(play.id, edgeFromPointer(event));
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onDropPlay(event, play.id, edgeFromPointer(event));
      }}
    >
      <span
        className="play-drag-handle"
        draggable
        title="Drag to move"
        onDragStart={(event) => {
          setRowDragPreview(event, '.play-card', 'text/play-id', play.id);
        }}
        onDragEnd={onDragEnd}
      ><GripVertical size={14} aria-hidden /></span>
      <PlayCheck play={play} played={played} onComplete={() => appStore.dispatch({ type: 'completePlay', id: play.id, day })} />
      <span className="play-name"><EditableText className="play-text" value={play.text} onCommit={(text) => appStore.dispatch({ type: 'updatePlay', id: play.id, text })} />{play.recurrence === 'daily' && <Repeat2 className="recurring-mark" size={13} aria-label="Recurring daily" />}</span>
      <button
        className={`play-recurrence ${play.recurrence === 'daily' ? 'active' : ''}`}
        aria-label={`${play.recurrence === 'daily' ? 'Turn off' : 'Turn on'} recurring for ${play.text}`}
        aria-pressed={play.recurrence === 'daily'}
        title={play.recurrence === 'daily' ? 'Stop recurring daily' : 'Repeat daily'}
        onClick={() => void appStore.dispatch({ type: 'setPlayRecurrence', id: play.id, recurrence: play.recurrence === 'daily' ? null : 'daily' })}
      ><Repeat2 size={13} /></button>
      <button
        className="play-delete"
        aria-label={`Delete ${play.text}`}
        title="Delete play"
        onClick={() => void appStore.dispatch({ type: 'deletePlay', id: play.id })}
      ><Trash2 size={13} /></button>
    </div>
  );
}

function BucketSection({ data, pursuitId, bucket, title }: { data: DomainState; pursuitId: string; bucket: PlayBucket; title: string }) {
  const day = data.today;
  const plays = selectPlaysForPursuitBucket(data, pursuitId, day, bucket);
  const [dropTarget, setDropTarget] = useState<{ playId: string | null; edge: PlayDropEdge } | null>(null);
  const dropAt = (event: DragEvent<HTMLElement>, rawIndex: number) => {
    const id = event.dataTransfer.getData('text/play-id');
    setDropTarget(null);
    if (!id) return;
    const sourceIndex = plays.findIndex((play) => play.id === id);
    const targetIndex = sourceIndex >= 0 && sourceIndex < rawIndex ? rawIndex - 1 : rawIndex;
    void appStore.dispatch({ type: 'reorderPlayForDay', id, day, bucket, targetIndex });
  };
  return (
    <section
      className={`bucket-section ${bucket}`}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setDropTarget({ playId: null, edge: 'after' });
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null);
      }}
      onDrop={(event) => {
        event.preventDefault();
        dropAt(event, plays.length);
      }}
    >
      <header><h3>{title}</h3><span>{plays.length}</span></header>
      <div className="play-stack">
        {plays.map((play) => (
          <PlayCard
            key={play.id}
            play={play}
            day={day}
            played={bucket === 'played'}
            dropEdge={dropTarget?.playId === play.id ? dropTarget.edge : undefined}
            onDragPosition={(playId, edge) => setDropTarget({ playId, edge })}
            onDropPlay={(event, playId, edge) => {
              const playIndex = plays.findIndex((item) => item.id === playId);
              dropAt(event, playIndex + (edge === 'after' ? 1 : 0));
            }}
            onDragEnd={() => setDropTarget(null)}
          />
        ))}
        <div className={`play-drop-end ${dropTarget?.playId === null ? 'active' : ''}`} aria-hidden />
      </div>
      {bucket !== 'played' && <InlineInput placeholder="Add a play" onSubmit={(text) => appStore.dispatch({ type: 'createPlay', pursuitId, text, bucket })} />}
    </section>
  );
}

function PursuitsDefine({ data, selectedPursuitId }: { data: DomainState; selectedPursuitId?: string }) {
  const pursuitAutoScroll = useDragAutoScroll<HTMLDivElement>();
  const playAutoScroll = useDragAutoScroll<HTMLDivElement>();
  const pursuits = useMemo(() => selectPursuits(data), [data]);
  const initialPursuit = pursuits.find((item) => item.id === selectedPursuitId);
  const [showArchived, setShowArchived] = useState(Boolean(initialPursuit?.archivedAt));
  const visible = useMemo(() => selectPursuitsByArchiveState(data, showArchived), [showArchived, data]);
  const [selectedId, setSelectedId] = useState(selectedPursuitId ?? visible[0]?.id ?? '');
  const [pursuitDropTarget, setPursuitDropTarget] = useState<{ pursuitId: string | null; edge: PlayDropEdge } | null>(null);
  const [archiveTransition, setArchiveTransition] = useState<{ id: string; restoring: boolean } | null>(null);
  const [pursuitPaneWidth, setPursuitPaneWidth] = useState(pursuitPaneDefault);
  const [resizing, setResizing] = useState(false);
  const resizeOrigin = useRef<{ x: number; width: number } | null>(null);
  const effectiveSelectedId = visible.some((item) => item.id === selectedId) ? selectedId : visible[0]?.id ?? '';
  const selected = pursuits.find((item) => item.id === effectiveSelectedId);
  const transitionArchive = (pursuit: Pursuit) => {
    if (archiveTransition) return;
    const restoring = Boolean(pursuit.archivedAt);
    setArchiveTransition({ id: pursuit.id, restoring });
    const transitionDuration = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 190;
    window.setTimeout(() => {
      void appStore.dispatch({ type: 'setPursuitArchived', id: pursuit.id, archived: !pursuit.archivedAt }).finally(() => setArchiveTransition(null));
    }, transitionDuration);
  };
  const dropPursuitAt = (event: DragEvent<HTMLElement>, rawIndex: number) => {
    const id = event.dataTransfer.getData('text/pursuit-id');
    setPursuitDropTarget(null);
    if (!id) return;
    const sourceIndex = visible.findIndex((pursuit) => pursuit.id === id);
    const targetIndex = sourceIndex >= 0 && sourceIndex < rawIndex ? rawIndex - 1 : rawIndex;
    void appStore.dispatch({ type: 'reorderPursuit', id, targetIndex });
  };
  const clampPursuitPane = (width: number) => Math.min(pursuitPaneMax, Math.max(pursuitPaneMin, width));
  const beginResize = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeOrigin.current = { x: event.clientX, width: pursuitPaneWidth };
    setResizing(true);
  };
  const continueResize = (event: PointerEvent<HTMLDivElement>) => {
    if (!resizeOrigin.current) return;
    setPursuitPaneWidth(clampPursuitPane(resizeOrigin.current.width + event.clientX - resizeOrigin.current.x));
  };
  const endResize = (event: PointerEvent<HTMLDivElement>) => {
    if (!resizeOrigin.current) return;
    resizeOrigin.current = null;
    setResizing(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const resizeWithKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    let next: number | undefined;
    if (event.key === 'ArrowLeft') next = pursuitPaneWidth - 12;
    if (event.key === 'ArrowRight') next = pursuitPaneWidth + 12;
    if (event.key === 'Home') next = pursuitPaneMin;
    if (event.key === 'End') next = pursuitPaneMax;
    if (next === undefined) return;
    event.preventDefault();
    setPursuitPaneWidth(clampPursuitPane(next));
  };

  if (!pursuits.length) {
    return (
      <div className="plan-layout plan-empty-workspace">
        <EmptyState
          icon={<ListTodo size={25} strokeWidth={1.7} />}
          title="No pursuits yet"
          detail="Start with something worth moving forward."
        >
          <InlineInput placeholder="New pursuit" onSubmit={async (name) => { const item = await appStore.dispatch({ type: 'createPursuit', name }); setSelectedId(item.id); }} />
        </EmptyState>
      </div>
    );
  }

  return (
    <div className={`plan-layout ${resizing ? 'resizing' : ''}`} style={{ '--pursuit-master-width': `${pursuitPaneWidth}px` } as React.CSSProperties}>
      <aside className="pursuit-master">
        <div className="master-head">
          <Segment label="Pursuit visibility" value={showArchived ? 'archived' : 'active'} onChange={(value) => setShowArchived(value === 'archived')} options={[{ value: 'active', label: 'Active' }, { value: 'archived', label: 'Archived' }]} />
        </div>
        <div
          className="master-list"
          {...pursuitAutoScroll}
          onDragOver={(event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            setPursuitDropTarget({ pursuitId: null, edge: 'after' });
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPursuitDropTarget(null);
          }}
          onDrop={(event) => {
            event.preventDefault();
            dropPursuitAt(event, visible.length);
          }}
        >
          {visible.map((pursuit, index) => {
            const count = selectOpenPlayCountForPursuit(data, pursuit.id, data.today);
            return (
              <div
                key={pursuit.id}
                className={`master-item ${pursuitDropTarget?.pursuitId === pursuit.id ? `drop-${pursuitDropTarget.edge}` : ''} ${archiveTransition?.id === pursuit.id ? 'archive-leaving' : ''}`}
                onDragOver={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  const bounds = event.currentTarget.getBoundingClientRect();
                  const edge = event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
                  setPursuitDropTarget({ pursuitId: pursuit.id, edge });
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  const bounds = event.currentTarget.getBoundingClientRect();
                  const edge = event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
                  dropPursuitAt(event, index + (edge === 'after' ? 1 : 0));
                }}
              >
                <span
                  className="pursuit-drag-handle"
                  draggable
                  title="Drag to reorder pursuit"
                  onDragStart={(event) => {
                    setRowDragPreview(event, '.master-item', 'text/pursuit-id', pursuit.id);
                  }}
                  onDragEnd={() => setPursuitDropTarget(null)}
                ><GripVertical size={14} aria-hidden /></span>
                <button className={`master-select ${effectiveSelectedId === pursuit.id ? 'selected' : ''}`} onClick={() => setSelectedId(pursuit.id)}>
                  <span>{pursuit.name}</span><small>{count}</small><ChevronRight size={14} />
                </button>
              </div>
            );
          })}
          <div className={`pursuit-drop-end ${pursuitDropTarget?.pursuitId === null ? 'active' : ''}`} aria-hidden />
          {!visible.length && <EmptyState compact icon={<ListTodo size={19} strokeWidth={1.7} />} title={`No ${showArchived ? 'archived' : 'active'} pursuits`} />}
        </div>
        {!showArchived && <InlineInput placeholder="New pursuit" onSubmit={async (name) => { const item = await appStore.dispatch({ type: 'createPursuit', name }); setSelectedId(item.id); }} />}
      </aside>
      <div
        className="pursuit-resizer"
        role="separator"
        aria-label="Resize pursuits list"
        aria-orientation="vertical"
        aria-valuemin={pursuitPaneMin}
        aria-valuemax={pursuitPaneMax}
        aria-valuenow={pursuitPaneWidth}
        tabIndex={0}
        onDoubleClick={() => setPursuitPaneWidth(pursuitPaneDefault)}
        onKeyDown={resizeWithKeyboard}
        onPointerDown={beginResize}
        onPointerMove={continueResize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
      />
      <main className={`pursuit-detail ${archiveTransition?.id === selected?.id ? 'archive-leaving' : ''}`}>
        {selected ? (
          <>
            <div className="detail-head">
              <div><span className="eyebrow">Pursuit</span><EditableText className="detail-title" value={selected.name} onCommit={(name) => appStore.dispatch({ type: 'renamePursuit', id: selected.id, name })} /></div>
              <div className="detail-actions">
                <button
                  className={`icon-button archive-button ${selected.archivedAt ? 'restore' : 'archive'} ${archiveTransition?.id === selected.id ? 'committing' : ''}`}
                  aria-label={selected.archivedAt ? 'Restore pursuit' : 'Archive pursuit'}
                  title={selected.archivedAt ? 'Restore pursuit' : 'Archive pursuit'}
                  disabled={Boolean(archiveTransition)}
                  onClick={() => transitionArchive(selected)}
                >
                  {selected.archivedAt ? <ArchiveRestore size={15} /> : <Archive size={15} />}
                </button>
                <button className="icon-button danger-on-hover" aria-label="Delete pursuit" onClick={() => {
                  if (window.confirm(`Delete “${selected.name}”? Its history will be hidden.`)) void appStore.dispatch({ type: 'deletePursuit', id: selected.id });
                }}><Trash2 size={15} /></button>
              </div>
            </div>
            <div className="bucket-sections scroll-pane" {...playAutoScroll}>
              <BucketSection data={data} pursuitId={selected.id} bucket="now" title="Now" />
              <BucketSection data={data} pursuitId={selected.id} bucket="later" title="Later" />
              <BucketSection data={data} pursuitId={selected.id} bucket="played" title="Played" />
            </div>
          </>
        ) : <EmptyState icon={<ListTodo size={25} strokeWidth={1.7} />} title="Nothing selected" detail="Choose a pursuit to shape its plays." />}
      </main>
    </div>
  );
}

export function Plan({ data, selectedPursuitId }: { data: DomainState; selectedPursuitId?: string }) {
  return (
    <div className="mode-page plan-page">
      <header className="page-header">
        <div><h1>Plan</h1><span className="eyebrow">Further steps are overwhelming, focus only on the next few</span></div>
      </header>
      <PursuitsDefine data={data} selectedPursuitId={selectedPursuitId} />
    </div>
  );
}
