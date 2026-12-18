import { Check } from 'lucide-react';
import { type MouseEvent, useEffect, useRef, useState } from 'react';
import type { Play } from '../../shared/types';

export type CompletionAnimationState = 'idle' | 'celebrating' | 'leaving';

export function PlayCheck({ play, played = false, onComplete }: {
  play: Play;
  played?: boolean;
  onComplete: () => Promise<unknown>;
}) {
  const [completion, setCompletion] = useState<CompletionAnimationState>('idle');
  const timers = useRef<number[]>([]);

  useEffect(() => () => timers.current.forEach((timer) => window.clearTimeout(timer)), []);

  const complete = (event: MouseEvent<HTMLButtonElement>) => {
    if (played || completion !== 'idle') return;
    const row = event.currentTarget.closest<HTMLElement>('.play-completion-row');
    row?.style.setProperty('--play-row-height', `${row.getBoundingClientRect().height}px`);
    setCompletion('celebrating');
    timers.current.push(window.setTimeout(() => setCompletion('leaving'), 650));
    timers.current.push(window.setTimeout(() => {
      void onComplete().catch(() => setCompletion('idle'));
    }, 1000));
  };

  const checked = played || completion !== 'idle';
  return (
    <button
      className={`play-check ${played ? 'completed' : completion}`}
      role="checkbox"
      aria-checked={checked}
      aria-label={`${played ? 'Completed' : 'Complete'} ${play.text}`}
      title={played ? 'Played' : 'Mark as played'}
      disabled={checked}
      onClick={complete}
    >
      <Check size={11} strokeWidth={3} />
      {completion !== 'idle' && <span className="play-confetti" aria-hidden>{Array.from({ length: 10 }, (_, index) => <i key={index} />)}</span>}
    </button>
  );
}
