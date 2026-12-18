import { localAccount, localSync } from '../src/shared/sync';
import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EditableText, Segment } from '../src/renderer/components/ui';
import { formatClock } from '../src/renderer/clock';
import { Plan } from '../src/renderer/components/Plan';
import { loadDemoData } from './fixtures/demo-data';
import { Track } from '../src/renderer/components/Track';
import { Review } from '../src/renderer/components/Review';
import { WhatsNow } from '../src/renderer/components/WhatsNow';
import { Onboarding } from '../src/renderer/components/Onboarding';
import { appStore, RendererAppStore } from '../src/renderer/app-store';
import type { AppEvent, DoerBridge } from '../src/shared/api';
import type { TimerState } from '../src/shared/types';
import { allocationSecondsFromParts, formatAllocation, splitAllocation } from '../src/renderer/duration';
import { dragAutoScrollVelocity } from '../src/renderer/drag-auto-scroll';

const idleTimer: TimerState = { day: '2026-08-12', active: null, accumulatedMsByBlock: {}, displayMode: 'remaining', revision: 0 };

describe('shared interactions', () => {
  it('accelerates drag scrolling toward either edge of a list', () => {
    expect(dragAutoScrollVelocity(100, 100, 500)).toBe(-14);
    expect(dragAutoScrollVelocity(132, 100, 500)).toBe(-7);
    expect(dragAutoScrollVelocity(300, 100, 500)).toBe(0);
    expect(dragAutoScrollVelocity(468, 100, 500)).toBe(7);
    expect(dragAutoScrollVelocity(500, 100, 500)).toBe(14);
  });

  it('ignores out-of-order domain-data broadcasts', async () => {
    const initial = { ...loadDemoData('2026-08-12'), revision: 2 };
    let publish: (event: AppEvent) => void = () => undefined;
    const bridge: DoerBridge = {
      bootstrap: async () => ({
        account: localAccount(), sync: localSync(), workspace: { id: 'local', epoch: 1 },
        domain: initial,
        preferences: { appearance: 'dark', colorTheme: 'ember', onboardingCompleted: true },
        timer: idleTimer,
      }),
      dispatch: window.doer.dispatch,
      subscribe: (listener: (event: AppEvent) => void) => { publish = listener; return () => undefined; },
      importBackup: async () => ({ status: 'cancelled' }),
      exportBackup: async () => ({ status: 'cancelled' }),
    };
    const store = new RendererAppStore(bridge);
    const listener = vi.fn();
    await store.initialize();
    store.subscribe(listener);

    publish({ type: 'domainChanged', workspace: { id: 'local', epoch: 1 }, domain: { ...initial, revision: 1, today: '2026-08-11' } });
    expect(store.getDomain()).toBe(initial);
    expect(listener).not.toHaveBeenCalled();

    const current = { ...initial, revision: 3, today: '2026-08-13' };
    publish({ type: 'domainChanged', workspace: { id: 'local', epoch: 1 }, domain: current });
    expect(store.getDomain()).toBe(current);
    expect(listener).toHaveBeenCalledOnce();
  });

  it('commits inline edits on enter and cancels on escape', () => {
    const commit = vi.fn();
    const { rerender } = render(<EditableText value="Original" onCommit={commit} />);
    const editable = screen.getByRole('textbox', { name: 'Edit Original' });
    fireEvent.focus(editable);
    editable.textContent = 'Changed';
    fireEvent.input(editable);
    fireEvent.keyDown(editable, { key: 'Enter' });
    expect(commit).toHaveBeenCalledWith('Changed');

    rerender(<EditableText value="Changed" onCommit={commit} />);
    const second = screen.getByRole('textbox', { name: 'Edit Changed' });
    fireEvent.focus(second);
    second.textContent = 'Discard me';
    fireEvent.input(second);
    fireEvent.keyDown(second, { key: 'Escape' });
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it('switches segmented controls accessibly', () => {
    const change = vi.fn();
    render(<Segment label="View" value="daily" onChange={change} options={[{ value: 'daily', label: 'Daily' }, { value: 'aggregated', label: 'Aggregated' }]} />);
    expect(screen.getByRole('group', { name: 'View' }).querySelector('.segment-selection')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Aggregated' }));
    expect(change).toHaveBeenCalledWith('aggregated');
  });

  it('guides onboarding with buttons, progress dots, and keyboard navigation', () => {
    const close = vi.fn();
    const openPlan = vi.fn();
    render(<Onboarding onClose={close} onOpenPlan={openPlan} />);
    const dialog = screen.getByRole('dialog', { name: 'Notice what actually moves' });
    expect(dialog).toBeVisible();
    expect(within(dialog).getByText('1 of 6')).toBeVisible();
    expect(within(dialog).getAllByRole('button', { name: /Go to step/ })).toHaveLength(6);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('heading', { name: 'Pursuit, Play, Move' })).toBeVisible();
    expect(screen.getByText('An area you want to keep advancing')).toBeVisible();
    expect(screen.getByText('A possible next action or outcome')).toBeVisible();
    expect(screen.getByText('A concrete action you completed')).toBeVisible();
    expect(screen.getByText(/Connect with five people/)).toBeVisible();

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByRole('heading', { name: 'Three tabs, one simple rhythm' })).toBeVisible();
    expect(screen.getByText('Choose the possibilities')).toBeVisible();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByRole('heading', { name: 'Choose the next useful plays' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Go to step 6: Find patterns, not a score' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start with Plan' }));
    expect(openPlan).toHaveBeenCalledOnce();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(close).toHaveBeenCalledOnce();
  });

  it('shows Daily Review as a pursuit-by-day matrix with quiet empty cells', () => {
    const { container } = render(<Review data={loadDemoData('2026-08-12')} />);
    fireEvent.click(screen.getByRole('button', { name: 'Daily' }));
    expect(screen.getByRole('table', { name: 'Daily pursuit review' })).toBeVisible();
    expect(container.querySelectorAll('.daily-matrix-row')).toHaveLength(11);
    expect(container.querySelector('.daily-matrix-row')).toHaveTextContent('Build my professional network');
    expect(container.querySelector('.daily-matrix-row')).toHaveTextContent('—');
    expect(screen.queryByText('No moves recorded')).not.toBeInTheDocument();
  });

  it('formats hour and minute clocks', () => {
    expect(formatClock(65_000)).toBe('01:05');
    expect(formatClock(3_665_000)).toBe('01:01:05');
    expect(formatAllocation(9.5 * 3600)).toBe('9h 30m');
    expect(splitAllocation(90 * 60)).toEqual({ hours: 1, minutes: 30 });
    expect(allocationSecondsFromParts(1, 30)).toBe(90 * 60);
  });

  it('renders the populated Plan workspace', () => {
    const data = loadDemoData('2026-08-12');
    render(<Plan data={data} />);
    expect(screen.getByRole('heading', { name: 'Plan' })).toBeVisible();
    expect(screen.getAllByText('Build my professional network')).toHaveLength(2);
    expect(screen.getByText('Review my connections list, connect with everyone remaining, and send five messages')).toBeVisible();
    expect(screen.getByRole('button', { name: /Delete Review my connections list/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Move to/ })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Complete Review my connections list, connect with everyone remaining, and send five messages' })).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(screen.getByRole('button', { name: /Build things and expand my practical AI use/ }));
    expect(screen.getByRole('checkbox', { name: 'Completed Sketch the first Doer flow' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getAllByRole('textbox', { name: 'Add a play' })).toHaveLength(2);
    const visibilitySelection = screen.getByRole('group', { name: 'Pursuit visibility' }).querySelector<HTMLElement>('.segment-selection')!;
    fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
    expect(visibilitySelection.style.transform).toContain('100%');
    expect(screen.queryByRole('button', { name: 'Blocks' })).not.toBeInTheDocument();
  });

  it('shows illustrated empty states for Plan, Track, Review, and timer presets', () => {
    const empty = loadDemoData('2026-08-12');
    empty.pursuits = [];
    empty.plays = [];
    empty.moves = [];
    empty.statuses = [];
    empty.blocks = [];

    const { rerender } = render(<Plan data={empty} />);
    expect(screen.getByText('No pursuits yet')).toBeVisible();
    expect(screen.getByText('Start with something worth moving forward.')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'New pursuit' })).toBeVisible();

    rerender(<Track data={empty} timer={idleTimer} />);
    expect(screen.getByText('Nothing to track yet')).toBeVisible();
    expect(screen.getByText('No timer presets')).toBeVisible();
    expect(screen.getByText('Use Edit to add your first preset.')).toBeVisible();

    rerender(<Review data={empty} />);
    expect(screen.getByText('Nothing to review yet')).toBeVisible();
    expect(screen.getByText('Your pursuit history will gather here as you track it.')).toBeVisible();
  });

  it('resizes the Plan pursuit pane with the accessible separator', () => {
    render(<Plan data={loadDemoData('2026-08-12')} />);
    const separator = screen.getByRole('separator', { name: 'Resize pursuits list' });
    expect(separator).toHaveAttribute('aria-valuenow', '310');
    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expect(separator).toHaveAttribute('aria-valuenow', '322');
    fireEvent.keyDown(separator, { key: 'Home' });
    expect(separator).toHaveAttribute('aria-valuenow', '240');
    fireEvent.doubleClick(separator);
    expect(separator).toHaveAttribute('aria-valuenow', '310');
  });

  it('animates a pursuit before committing its archive transition', async () => {
    vi.useFakeTimers();
    const execute = vi.spyOn(appStore, 'dispatch').mockResolvedValue(undefined);
    try {
      const { container } = render(<Plan data={loadDemoData('2026-08-12')} />);
      fireEvent.click(screen.getByRole('button', { name: 'Archive pursuit' }));
      expect(container.querySelector('.archive-button')).toHaveClass('committing');
      expect(container.querySelector('.pursuit-detail')).toHaveClass('archive-leaving');
      expect(execute).not.toHaveBeenCalled();
      await act(async () => {
        vi.advanceTimersByTime(190);
        await Promise.resolve();
      });
      expect(execute).toHaveBeenCalledWith({
        type: 'setPursuitArchived', id: loadDemoData('2026-08-12').pursuits[0].id, archived: true,
      });
    } finally {
      execute.mockRestore();
      vi.useRealTimers();
    }
  });

  it('reorders pursuits at the indicated drop position', () => {
    const data = loadDemoData('2026-08-12');
    const execute = vi.spyOn(appStore, 'dispatch').mockResolvedValue(undefined);
    render(<Plan data={data} />);
    const source = screen.getByRole('button', { name: /Stay ready for interviews/ }).closest('.master-item')!;
    const target = screen.getByRole('button', { name: /Build my professional network/ }).closest('.master-item')!;
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 300, bottom: 39, width: 300, height: 39, toJSON: () => ({}),
    });
    const values = new Map<string, string>();
    const setDragImage = vi.fn();
    const dataTransfer = {
      effectAllowed: 'none', dropEffect: 'none',
      setData: (type: string, value: string) => values.set(type, value),
      getData: (type: string) => values.get(type) ?? '',
      setDragImage,
    };
    fireEvent.dragStart(source.querySelector('.pursuit-drag-handle')!, { dataTransfer });
    expect(setDragImage).toHaveBeenCalledOnce();
    expect(setDragImage.mock.calls[0][0]).toHaveClass('master-item', 'row-drag-preview');
    const dragOver = createEvent.dragOver(target, { dataTransfer });
    const drop = createEvent.drop(target, { dataTransfer });
    Object.defineProperty(dragOver, 'clientY', { value: 5 });
    Object.defineProperty(drop, 'clientY', { value: 5 });
    fireEvent(target, dragOver);
    fireEvent(target, drop);
    expect(execute).toHaveBeenCalledWith({ type: 'reorderPursuit', id: data.pursuits[1].id, targetIndex: 0 });
    execute.mockRestore();
  });

  it('reorders a play at its precise drop position', () => {
    const data = loadDemoData('2026-08-12');
    const execute = vi.spyOn(appStore, 'dispatch').mockResolvedValue(undefined);
    render(<Plan data={data} />);
    fireEvent.click(screen.getByRole('button', { name: /Stay current on tech and business/ }));
    const sourcePlay = data.plays.find((item) => item.text === 'Read X for 20 minutes')!;
    const source = screen.getByRole('textbox', { name: `Edit ${sourcePlay.text}` }).closest('.play-card')!;
    const target = screen.getByRole('textbox', { name: 'Edit Read Stratechery for 40 minutes' }).closest('.play-card')!;
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 300, bottom: 30, width: 300, height: 30, toJSON: () => ({}),
    });
    const values = new Map<string, string>();
    const dataTransfer = {
      effectAllowed: 'none', dropEffect: 'none',
      setData: (type: string, value: string) => values.set(type, value),
      getData: (type: string) => values.get(type) ?? '',
    };

    fireEvent.dragStart(source.querySelector('.play-drag-handle')!, { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer, clientY: 25 });
    fireEvent.drop(target, { dataTransfer, clientY: 25 });
    expect(execute).toHaveBeenCalledWith({ type: 'reorderPlayForDay', id: sourcePlay.id, day: '2026-08-12', bucket: 'now', targetIndex: 1 });
    execute.mockRestore();
  });

  it('shows Now plays as animated completion checkboxes', async () => {
    vi.useFakeTimers();
    const execute = vi.spyOn(appStore, 'dispatch').mockResolvedValue(undefined);
    try {
      const data = loadDemoData('2026-08-12');
      render(<Track data={data} timer={idleTimer} />);
      const statusGroup = screen.getByRole('group', { name: 'Status for Build my professional network' });
      expect(statusGroup).toHaveAttribute('data-status', 'thought');
      expect(statusGroup.querySelector('.status-selection')).toBeInTheDocument();

      const pursuitToggle = screen.getByRole('button', { name: /Build my professional network/ });
      fireEvent.click(pursuitToggle);
      expect(pursuitToggle).toHaveAttribute('aria-expanded', 'true');
      const expandedPursuit = pursuitToggle.closest<HTMLElement>('.track-pursuit')!;
      expect(within(expandedPursuit).getByText('Plays')).toBeVisible();
      const play = data.plays.find((item) => item.pursuitId === data.pursuits[0].id && item.bucket === 'now')!;
      const checkbox = within(expandedPursuit).getByRole('checkbox', { name: `Complete ${play.text}` });
      expect(checkbox).toHaveAttribute('aria-checked', 'false');
      fireEvent.click(checkbox);
      expect(checkbox).toHaveAttribute('aria-checked', 'true');
      expect(checkbox).toHaveClass('celebrating');
      act(() => vi.advanceTimersByTime(650));
      expect(checkbox).toHaveClass('leaving');
      act(() => vi.advanceTimersByTime(350));
      expect(execute).toHaveBeenCalledWith({ type: 'completePlay', id: play.id, day: '2026-08-12' });
    } finally {
      execute.mockRestore();
      vi.useRealTimers();
    }
  });

  it('toggles daily recurrence in Plan and marks recurring plays wherever they are shown', () => {
    const data = loadDemoData('2026-08-12');
    const gymPlay = data.plays.find((play) => play.text === 'Complete a gym session')!;
    const execute = vi.spyOn(appStore, 'dispatch').mockResolvedValue(undefined);
    try {
      const { unmount } = render(<Plan data={data} />);
      fireEvent.click(screen.getByRole('button', { name: /Train at the gym/ }));
      const recurrenceButton = screen.getByRole('button', { name: `Turn off recurring for ${gymPlay.text}` });
      expect(recurrenceButton).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByLabelText('Recurring daily')).toBeVisible();
      fireEvent.click(recurrenceButton);
      expect(execute).toHaveBeenCalledWith({ type: 'setPlayRecurrence', id: gymPlay.id, recurrence: null });
      unmount();

      render(<WhatsNow data={data} onClose={vi.fn()} onOpenPursuit={vi.fn()} />);
      const gymRow = screen.getByRole('checkbox', { name: `Complete ${gymPlay.text}` }).closest<HTMLElement>('.whats-now-row')!;
      expect(within(gymRow).getByLabelText('Recurring daily')).toBeVisible();
    } finally {
      execute.mockRestore();
    }
  });

  it('edits and adds blocks from Track using separate hour and minute fields', async () => {
    const dispatch = vi.spyOn(appStore, 'dispatch').mockImplementation(async (command) => (
      command.type === 'createBlock' ? loadDemoData('2026-08-12').blocks[0] : undefined
    ));
    try {
      render(<Track data={loadDemoData('2026-08-12')} timer={idleTimer} />);
      expect(screen.getByText('9h 30m')).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Edit timer presets' }));
      expect(screen.getByRole('button', { name: 'Finish editing timer presets' })).toBeVisible();
      const name = screen.getByRole('textbox', { name: 'Fast Bundle name' });
      const hours = screen.getByRole('spinbutton', { name: 'Fast Bundle hours' });
      const minutes = screen.getByRole('spinbutton', { name: 'Fast Bundle minutes' });
      expect(hours).toHaveValue(9);
      expect(minutes).toHaveValue(30);
      fireEvent.change(name, { target: { value: 'Focused bundle' } });
      fireEvent.change(hours, { target: { value: '8' } });
      fireEvent.change(minutes, { target: { value: '15' } });
      fireEvent.blur(minutes);
      expect(dispatch).toHaveBeenCalledWith({
        type: 'updateBlock', id: loadDemoData('2026-08-12').blocks[0].id,
        changes: { name: 'Focused bundle', allocationSeconds: 8.25 * 3600 },
      });
      fireEvent.change(screen.getByRole('spinbutton', { name: 'Fast Bundle today elapsed hours' }), { target: { value: '2' } });
      fireEvent.change(screen.getByRole('spinbutton', { name: 'Fast Bundle today elapsed minutes' }), { target: { value: '30' } });
      fireEvent.blur(screen.getByRole('spinbutton', { name: 'Fast Bundle today elapsed minutes' }));
      await waitFor(() => expect(dispatch).toHaveBeenCalledWith({
        type: 'setTimerElapsed', blockId: loadDemoData('2026-08-12').blocks[0].id, elapsedMs: 2.5 * 3_600_000,
      }));

      fireEvent.change(screen.getByRole('textbox', { name: 'New block name' }), { target: { value: 'Writing' } });
      fireEvent.change(screen.getByRole('spinbutton', { name: 'New block hours' }), { target: { value: '1' } });
      fireEvent.change(screen.getByRole('spinbutton', { name: 'New block minutes' }), { target: { value: '45' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
      expect(dispatch).toHaveBeenCalledWith({ type: 'createBlock', name: 'Writing', allocationSeconds: 1.75 * 3600 });
    } finally {
      dispatch.mockRestore();
    }
  });

  it('supports unrestricted past-date backfill but rejects future dates', () => {
    render(<Track data={loadDemoData('2026-08-12')} timer={idleTimer} />);
    const date = screen.getByLabelText('Select date');
    fireEvent.change(date, { target: { value: '2024-01-03' } });
    expect(date).toHaveValue('2024-01-03');
    expect(screen.getByText('Timers stay with today. Return to today to start one.')).toBeVisible();
    fireEvent.change(date, { target: { value: '2027-01-03' } });
    expect(date).toHaveValue('2024-01-03');
  });

  it('reveals the Track move composer and celebrates successful moves and Moved status', async () => {
    const data = loadDemoData('2026-08-12');
    const interviewPursuit = data.pursuits.find((pursuit) => pursuit.name === 'Stay ready for interviews')!;
    const recordedMove = { ...data.moves[0], id: 'newly-recorded-move', pursuitId: interviewPursuit.id, day: data.today, text: 'Practiced system design' };
    data.moves.push(recordedMove);
    const execute = vi.spyOn(appStore, 'dispatch').mockImplementation(async (command) => (
      command.type === 'createMove' ? recordedMove : undefined
    ));
    try {
      const { container } = render(<Track data={data} timer={idleTimer} />);
      expect(screen.queryByRole('textbox', { name: 'Record a move…' })).not.toBeInTheDocument();
      const pursuitRow = screen.getByRole('heading', { name: 'Stay ready for interviews' }).closest<HTMLElement>('.track-pursuit')!;
      fireEvent.click(within(pursuitRow).getByRole('button', { name: 'Record a move' }));
      const composer = screen.getByRole('textbox', { name: 'Record a move…' });
      expect(composer).toHaveFocus();
      fireEvent.change(composer, { target: { value: 'Practiced system design' } });
      fireEvent.keyDown(composer, { key: 'Enter' });
      expect(execute).toHaveBeenCalledWith({
        type: 'createMove', pursuitId: expect.any(String), day: '2026-08-12', text: 'Practiced system design',
      });
      expect(screen.queryByRole('textbox', { name: 'Record a move…' })).not.toBeInTheDocument();
      await waitFor(() => expect(pursuitRow.querySelector('.move-row.just-added .move-entry-content > .move-celebration')).toBeInTheDocument());
      expect(pursuitRow.querySelector('.pursuit-heading .move-celebration')).not.toBeInTheDocument();

      fireEvent.click(within(pursuitRow).getByRole('button', { name: 'Moved' }));
      await waitFor(() => expect(execute).toHaveBeenCalledWith({
        type: 'setStatus', pursuitId: expect.any(String), day: '2026-08-12', status: 'moved',
      }));
      await waitFor(() => expect(pursuitRow.querySelector('.status-celebration')).toBeInTheDocument());
      expect(container.querySelectorAll('.celebration-burst i')).toHaveLength(28);

      fireEvent.click(within(pursuitRow).getByRole('button', { name: 'Record a move' }));
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Record a move…' }), { key: 'Escape' });
      expect(screen.queryByRole('textbox', { name: 'Record a move…' })).not.toBeInTheDocument();
    } finally {
      execute.mockRestore();
    }
  });

  it('uses Plan ordering for Track pursuits and play buckets', () => {
    const data = loadDemoData('2026-08-12');
    data.pursuits[0] = { ...data.pursuits[0], sortOrder: 1 };
    data.pursuits[1] = { ...data.pursuits[1], sortOrder: 0 };
    const networkPlays = data.plays.filter((item) => item.pursuitId === data.pursuits[0].id);
    data.plays = [networkPlays.find((item) => item.bucket === 'later')!, networkPlays.find((item) => item.bucket === 'now')!, ...data.plays.filter((item) => item.pursuitId !== data.pursuits[0].id)];
    const { container } = render(<Track data={data} timer={idleTimer} />);
    expect(container.querySelector('.track-pursuit h3')).toHaveTextContent(data.pursuits[1].name);
    fireEvent.click(screen.getByRole('button', { name: /Build my professional network/ }));
    const playRows = [...container.querySelectorAll('.track-pursuit.expanded .peek-play')];
    expect(playRows[0]).toHaveTextContent(networkPlays.find((item) => item.bucket === 'now')!.text);
    expect(playRows).toHaveLength(networkPlays.filter((item) => item.bucket === 'now').length);
    expect(container.querySelector('.track-pursuit.expanded .play-peek')).not.toHaveTextContent(networkPlays.find((item) => item.bucket === 'later')!.text);
  });

  it('shows and reorders the cross-pursuit What’s now list', () => {
    const data = loadDemoData('2026-08-12');
    const execute = vi.spyOn(appStore, 'dispatch').mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const openPursuit = vi.fn();
    const { container } = render(<WhatsNow data={data} onClose={vi.fn()} onOpenPursuit={openPursuit} />);
    expect(screen.getByRole('dialog', { name: 'What’s now' })).toBeVisible();
    expect(screen.getByText('Build my professional network')).toHaveClass('pursuit-badge');
    fireEvent.click(screen.getByRole('button', { name: 'Sort plays by pursuit' }));
    expect(confirm).toHaveBeenCalledWith('Sort What’s now by pursuit? This will replace your current manual order.');
    expect(execute).toHaveBeenCalledWith({ type: 'sortNowPlaysByPursuit' });
    execute.mockClear();
    confirm.mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Sort plays by pursuit' }));
    expect(execute).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Build my professional network' }));
    expect(openPursuit).toHaveBeenCalledWith(data.pursuits[0].id);
    const rows = [...container.querySelectorAll('.whats-now-row')];
    expect(within(rows[0] as HTMLElement).getByRole('checkbox', { name: /Complete/ })).toHaveAttribute('aria-checked', 'false');
    const source = rows[1];
    const target = rows[0];
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 700, bottom: 42, width: 700, height: 42, toJSON: () => ({}),
    });
    const values = new Map<string, string>();
    const dataTransfer = {
      effectAllowed: 'none', dropEffect: 'none',
      setData: (type: string, value: string) => values.set(type, value),
      getData: (type: string) => values.get(type) ?? '',
    };
    fireEvent.dragStart(source.querySelector('.whats-now-drag-handle')!, { dataTransfer });
    const drop = createEvent.drop(target, { dataTransfer });
    Object.defineProperty(drop, 'clientY', { value: 5 });
    fireEvent(target, drop);
    const sourceId = data.plays.filter((item) => item.bucket === 'now').sort((a, b) => a.nowSortOrder! - b.nowSortOrder!)[1].id;
    expect(execute).toHaveBeenCalledWith({ type: 'reorderNowPlay', id: sourceId, targetIndex: 0 });
    confirm.mockRestore();
    execute.mockRestore();
  });

  it('shows plays completed today in a collapsed-by-default section', () => {
    const data = loadDemoData('2026-08-12');
    const completedPlay = data.plays[0];
    data.plays[0] = { ...completedPlay, bucket: 'played', completedOn: data.today, nowSortOrder: null };
    render(<WhatsNow data={data} onClose={vi.fn()} onOpenPursuit={vi.fn()} />);

    const section = screen.getByRole('region', { name: 'Completed today' });
    const toggle = within(section).getByRole('button', { name: /Completed today/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(section).queryByRole('checkbox', { name: `Completed ${completedPlay.text}` })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(section).getByRole('checkbox', { name: `Completed ${completedPlay.text}` })).toHaveAttribute('aria-checked', 'true');
  });
});
