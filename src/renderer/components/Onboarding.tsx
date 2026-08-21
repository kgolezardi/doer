import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChartNoAxesCombined,
  Circle,
  Compass,
  Eye,
  Footprints,
  Hourglass,
  Lightbulb,
  ListChecks,
  ListTodo,
  Repeat2,
  Sparkles,
  X,
} from 'lucide-react';

const steps = [
  {
    eyebrow: 'A quieter kind of productivity',
    title: 'Notice what actually moves',
    body: 'Doer makes the gap between intention and action visible—without streaks, scores, or guilt.',
    note: 'The goal is not a perfect day. It is an honest pattern.',
  },
  {
    eyebrow: 'The three building blocks',
    title: 'Pursuit, Play, Move',
    body: 'A Pursuit is an ongoing direction. A Play is something you might do next. A Move is the concrete thing you actually did.',
    note: 'Plays describe intent before the outcome is known. Moves preserve what really happened.',
  },
  {
    eyebrow: 'The shape of the app',
    title: 'Three tabs, one simple rhythm',
    body: 'Plan decides what might be useful. Track captures what happens today. Review helps you learn from the pattern over time.',
    note: 'You do not need to live in every tab. Plan when direction changes, Track during the day, and Review when it is time to reflect.',
  },
  {
    eyebrow: 'Plan',
    title: 'Choose the next useful plays',
    body: 'Give every Pursuit a small set of possible actions, then arrange them as Now, Later, or Played.',
    note: 'Recurring Plays return the next day. What’s now gathers every Now play in one place.',
  },
  {
    eyebrow: 'Track',
    title: 'Record the day as it unfolds',
    body: 'Mark what each Pursuit received today, log concrete Moves, complete Plays, and use the timer when focus would help.',
    note: 'Status and Moves stay independent. You can move without planning—or think deeply without a visible result.',
  },
  {
    eyebrow: 'Review',
    title: 'Find patterns, not a score',
    body: 'Look across days, weeks, and months to see where thought becomes movement—and where intentions keep waiting.',
    note: 'Plan lightly. Track honestly. Review occasionally. Then adjust.',
  },
] as const;

export function Onboarding({ onClose, onOpenPlan }: { onClose: () => void; onOpenPlan: () => void }) {
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState<'forward' | 'back'>('forward');
  const current = steps[step];
  const lastStep = step === steps.length - 1;

  const goTo = (next: number) => {
    const bounded = Math.max(0, Math.min(steps.length - 1, next));
    if (bounded === step) return;
    setDirection(bounded > step ? 'forward' : 'back');
    setStep(bounded);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowRight') {
        setDirection('forward');
        setStep((currentStep) => Math.min(steps.length - 1, currentStep + 1));
      }
      if (event.key === 'ArrowLeft') {
        setDirection('back');
        setStep((currentStep) => Math.max(0, currentStep - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="onboarding-layer" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="onboarding-panel" role="dialog" aria-modal="true" aria-labelledby="onboarding-title">
        <header className="onboarding-header">
          <div className="onboarding-mark"><Sparkles size={15} /><span>Meet Doer</span></div>
          <span className="onboarding-step-count">{step + 1} of {steps.length}</span>
          <button className="icon-button" aria-label="Close onboarding" onClick={onClose} autoFocus><X size={16} /></button>
        </header>

        <div key={step} className={`onboarding-stage ${direction}`}>
          <div className="onboarding-visual" aria-hidden>
            <StepVisual step={step} />
          </div>
          <div className="onboarding-copy">
            <span className="onboarding-eyebrow">{current.eyebrow}</span>
            <h2 id="onboarding-title">{current.title}</h2>
            <p>{current.body}</p>
            <div className="onboarding-note"><Sparkles size={14} /><span>{current.note}</span></div>
          </div>
        </div>

        <footer className="onboarding-footer">
          <button className="onboarding-back" disabled={step === 0} onClick={() => goTo(step - 1)}><ArrowLeft size={15} />Back</button>
          <nav className="onboarding-progress" aria-label="Onboarding progress">
            {steps.map((item, index) => (
              <button
                key={item.title}
                className={index === step ? 'active' : ''}
                aria-label={`Go to step ${index + 1}: ${item.title}`}
                aria-current={index === step ? 'step' : undefined}
                onClick={() => goTo(index)}
              />
            ))}
          </nav>
          {lastStep
            ? <button className="onboarding-next finish" onClick={onOpenPlan}>Start with Plan<ArrowRight size={15} /></button>
            : <button className="onboarding-next" onClick={() => goTo(step + 1)}>Next<ArrowRight size={15} /></button>}
        </footer>
      </section>
    </div>
  );
}

function StepVisual({ step }: { step: number }) {
  if (step === 0) return (
    <div className="onboarding-observe">
      <div className="observe-orbit"><Eye size={28} /><span>Observe</span></div>
      <div className="observe-path">
        <div><Lightbulb size={17} /><span>Intention</span></div>
        <ArrowRight size={15} />
        <div className="active"><Footprints size={17} /><span>Action</span></div>
      </div>
      <div className="observe-caption">No judgement. Just a clearer view.</div>
    </div>
  );

  if (step === 1) return (
    <div className="concept-stack">
      <div className="concept-row pursuit"><Compass size={18} /><div><strong>Pursuit</strong><p>An area you want to keep advancing</p><span>“Build my professional network”</span></div><small>ongoing</small></div>
      <div className="concept-connector" />
      <div className="concept-row play"><Circle size={18} /><div><strong>Play</strong><p>A possible next action or outcome</p><span>“Connect with five people”</span></div><small>before</small></div>
      <div className="concept-connector" />
      <div className="concept-row move"><Footprints size={18} /><div><strong>Move</strong><p>A concrete action you completed</p><span>“Messaged Peter about coffee”</span></div><small>after</small></div>
    </div>
  );

  if (step === 2) return (
    <div className="onboarding-tabs-preview">
      <div className="tabs-preview-bar">
        <span><ListTodo size={16} />Plan</span>
        <ArrowRight size={14} />
        <span><Hourglass size={16} />Track</span>
        <ArrowRight size={14} />
        <span><ChartNoAxesCombined size={16} />Review</span>
      </div>
      <div className="tabs-preview-rhythm">
        <div><strong>Plan</strong><span>Choose the possibilities</span></div>
        <div><strong>Track</strong><span>Capture today honestly</span></div>
        <div><strong>Review</strong><span>Notice the pattern</span></div>
      </div>
      <div className="tabs-preview-caption"><Sparkles size={14} />A loop for learning—not a productivity conveyor belt.</div>
    </div>
  );

  if (step === 3) return (
    <div className="onboarding-plan-preview">
      <div className="preview-title"><ListTodo size={16} /><span>Stay ready for interviews</span></div>
      <div className="preview-bucket"><strong>Now</strong><span><Circle size={14} />Practice one system-design question</span></div>
      <div className="preview-bucket subdued"><strong>Later</strong><span><Circle size={14} />Refresh behavioral stories <Repeat2 size={12} /></span></div>
      <div className="preview-whats-now"><ListChecks size={14} />What’s now keeps the short list close</div>
    </div>
  );

  if (step === 4) return (
    <div className="onboarding-track-preview">
      <div className="track-preview-status"><span>Nothing</span><span>Thought</span><span className="selected">Moved</span></div>
      <div className="track-preview-move"><Footprints size={15} /><span>Completed one mock interview</span><Sparkles size={13} /></div>
      <div className="track-preview-timer"><Hourglass size={16} /><div><strong>29:42</strong><span>Interview Prep</span></div><small>optional</small></div>
    </div>
  );

  return (
    <div className="onboarding-review-preview">
      <div className="review-preview-title"><ChartNoAxesCombined size={17} /><span>A week, honestly seen</span></div>
      <div className="review-preview-grid">
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, index) => <span key={`${day}-${index}`}><i className={index === 1 || index === 3 || index === 4 ? 'moved' : index === 2 ? 'thought' : ''} />{day}</span>)}
      </div>
      <div className="review-preview-insight"><Sparkles size={14} /><span>Movement appeared when the next Play was concrete.</span></div>
    </div>
  );
}
