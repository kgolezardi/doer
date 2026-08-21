import { useMemo, useState } from 'react';
import { ChartNoAxesCombined, ChevronLeft, ChevronRight } from 'lucide-react';
import { aggregatePeriod } from '../../domain/review';
import {
  selectMovesForPursuitDay,
  selectPursuits,
  selectPursuitsById,
  selectPursuitsWithContentInDays,
  selectStatusForPursuitDay,
} from '../../domain/selectors';
import { addDays, compareDays, daysBetween, endOfMonth, endOfWeek, formatDay, formatPeriod, startOfMonth, startOfWeek } from '../../shared/date';
import type { DomainState, LocalDate } from '../../shared/types';
import { EmptyState, Segment, StatusPill } from './ui';

type Period = 'weekly' | 'monthly';
type View = 'daily' | 'aggregated';

function clampPeriod(anchor: LocalDate, period: Period, data: DomainState) {
  let start = period === 'weekly' ? startOfWeek(anchor) : startOfMonth(anchor);
  let end = period === 'weekly' ? endOfWeek(anchor) : endOfMonth(anchor);
  if (compareDays(start, data.earliestRecordedDay) < 0) start = data.earliestRecordedDay;
  if (compareDays(end, data.today) > 0) end = data.today;
  return { start, end };
}

export function Review({ data }: { data: DomainState }) {
  const [period, setPeriod] = useState<Period>('weekly');
  const [view, setView] = useState<View>('aggregated');
  const [anchor, setAnchor] = useState(data.today);
  const range = clampPeriod(anchor, period, data);
  const pursuits = useMemo(() => selectPursuits(data), [data]);
  const pursuitsById = useMemo(() => selectPursuitsById(data), [data]);
  const days = useMemo(() => daysBetween(range.start, range.end), [range.start, range.end]);
  const daySet = useMemo(() => new Set(days), [days]);
  const rollups = useMemo(() => aggregatePeriod(data, range.start, range.end), [data, range.start, range.end]);
  const dailyPursuits = useMemo(() => selectPursuitsWithContentInDays(data, daySet), [daySet, data]);
  const dailyGridColumns = `220px repeat(${days.length}, minmax(190px, 1fr))`;
  const dailyGridMinWidth = 220 + days.length * 190;
  const shift = (amount: number) => {
    const nextAnchor = period === 'weekly' ? addDays(anchor, amount * 7) : (() => {
      const date = new Date(`${anchor}T12:00:00`); date.setMonth(date.getMonth() + amount); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    })();
    setAnchor(compareDays(nextAnchor, data.earliestRecordedDay) < 0 ? data.earliestRecordedDay : compareDays(nextAnchor, data.today) > 0 ? data.today : nextAnchor);
  };

  return (
    <div className="mode-page review-page">
      <header className="page-header review-header">
        <div><h1>Review</h1><span className="eyebrow">Thinking about the work is not doing the work</span></div>
        <div className="review-header-actions">
          <div className="period-nav">
            <button aria-label="Previous period" disabled={compareDays(range.start, data.earliestRecordedDay) <= 0} onClick={() => shift(-1)}><ChevronLeft size={15} /></button>
            <div><strong>{formatPeriod(range.start, range.end)}</strong><span>{daysBetween(range.start, range.end).length} days</span></div>
            <button aria-label="Next period" disabled={compareDays(range.end, data.today) >= 0} onClick={() => shift(1)}><ChevronRight size={15} /></button>
          </div>
          <div className="review-controls">
            <Segment label="Review period" value={period} onChange={(next) => { setPeriod(next); setAnchor(data.today); }} options={[{ value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }]} />
            <Segment label="Review view" value={view} onChange={setView} options={[{ value: 'daily', label: 'Daily' }, { value: 'aggregated', label: 'Aggregated' }]} />
          </div>
        </div>
      </header>
      <div className="review-content scroll-pane">
        {!pursuits.length ? (
          <EmptyState icon={<ChartNoAxesCombined size={25} strokeWidth={1.7} />} title="Nothing to review yet" detail="Your pursuit history will gather here as you track it." />
        ) : view === 'aggregated' ? (
          <div className="rollup-list">
            <div className="review-table-head"><span>Pursuit</span><span>Period status</span><span>Moves</span></div>
            {rollups.map((rollup) => {
              const pursuit = pursuitsById.get(rollup.pursuitId);
              if (!pursuit) return null;
              return (
                <article className="rollup-row" key={rollup.pursuitId}>
                  <div className="rollup-name"><strong>{pursuit.name}</strong>{pursuit.archivedAt && <small>Archived</small>}</div>
                  <StatusPill status={rollup.status} />
                  <div className="rollup-moves">{rollup.moves.length ? rollup.moves.map((move) => <span key={move.text}>{move.text}{move.count > 1 && <b>×{move.count}</b>}</span>) : <em>—</em>}</div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="daily-matrix" role="table" aria-label="Daily pursuit review" style={{ minWidth: dailyGridMinWidth }}>
            <div className="daily-matrix-head" role="row" style={{ gridTemplateColumns: dailyGridColumns }}>
              <span className="daily-matrix-corner" role="columnheader">Pursuit</span>
              {days.map((day) => <span className="daily-day-head" role="columnheader" key={day}><strong>{formatDay(day, { weekday: 'short' })}</strong><small>{formatDay(day, { month: 'short', day: 'numeric' })}</small></span>)}
            </div>
            {dailyPursuits.map((pursuit) => (
              <div className="daily-matrix-row" role="row" style={{ gridTemplateColumns: dailyGridColumns }} key={pursuit.id}>
                <div className="daily-pursuit-name" role="rowheader"><strong>{pursuit.name}</strong>{pursuit.archivedAt && <small>Archived</small>}</div>
                {days.map((day) => {
                  const moves = selectMovesForPursuitDay(data, pursuit.id, day);
                  return (
                    <div className="daily-matrix-cell" role="cell" key={day}>
                      <StatusPill compact status={selectStatusForPursuitDay(data, pursuit.id, day)} />
                      <div className="daily-cell-moves">{moves.length ? moves.map((move) => <span key={move.id}>→ {move.text}</span>) : <em>—</em>}</div>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
