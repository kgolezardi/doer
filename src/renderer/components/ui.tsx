import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { StatusValue } from '../../shared/types';

export function Segment<T extends string>({ value, onChange, options, label }: {
  value: T;
  onChange: (value: T) => void;
  options: Array<{ value: T; label: string }>;
  label: string;
}) {
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const gapWidth = Math.max(0, options.length - 1) * 2;
  return (
    <div className="segment" role="group" aria-label={label}>
      <span
        className="segment-selection"
        aria-hidden
        style={{
          width: `calc((100% - ${6 + gapWidth}px) / ${options.length})`,
          transform: `translateX(calc(${selectedIndex * 100}% + ${selectedIndex * 2}px))`,
        }}
      />
      {options.map((option) => (
        <button type="button" key={option.value} className={value === option.value ? 'selected' : ''} aria-pressed={value === option.value} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function InlineInput({ placeholder, onSubmit, buttonLabel = 'Add', showSubmit = true, autoFocus = false, onCancel, onSubmitted }: {
  placeholder: string;
  onSubmit: (value: string) => unknown | Promise<unknown>;
  buttonLabel?: string;
  showSubmit?: boolean;
  autoFocus?: boolean;
  onCancel?: () => void;
  onSubmitted?: () => void;
}) {
  const [value, setValue] = useState('');
  const commit = () => {
    if (!value.trim()) return;
    void onSubmit(value);
    setValue('');
    onSubmitted?.();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    commit();
  };
  return (
    <form className="inline-add" onSubmit={submit}>
      <Plus size={14} aria-hidden />
      <input
        autoFocus={autoFocus}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
            return;
          }
          if (event.key !== 'Escape' || !onCancel) return;
          event.preventDefault();
          setValue('');
          onCancel();
        }}
        placeholder={placeholder}
        aria-label={placeholder}
      />
      {showSubmit && value.trim() && <button type="submit">{buttonLabel}</button>}
    </form>
  );
}

export function EditableText({ value, onCommit, className = '' }: {
  value: string;
  onCommit: (value: string) => void | Promise<void>;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const editableRef = useRef<HTMLSpanElement>(null);
  const skipBlurCommit = useRef(false);
  useEffect(() => {
    if (document.activeElement !== editableRef.current && editableRef.current?.textContent !== value) {
      editableRef.current!.textContent = value;
    }
  }, [value]);
  const commit = (element: HTMLSpanElement) => {
    const clean = (element.textContent ?? '').trim().replace(/\s+/g, ' ');
    setEditing(false);
    if (clean && clean !== value) void onCommit(clean);
    element.textContent = clean || value;
  };
  const keyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      skipBlurCommit.current = true;
      commit(event.currentTarget);
      event.currentTarget.blur();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.currentTarget.textContent = value;
      setEditing(false);
      skipBlurCommit.current = true;
      event.currentTarget.blur();
    }
  };
  return (
    <span
      ref={editableRef}
      className={`editable ${editing ? 'editing' : ''} ${className}`}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label={`Edit ${value}`}
      aria-multiline="false"
      spellCheck
      onFocus={() => setEditing(true)}
      onBlur={(event) => {
        if (skipBlurCommit.current) skipBlurCommit.current = false;
        else commit(event.currentTarget);
      }}
      onKeyDown={keyDown}
    >{value}</span>
  );
}

export function DeleteButton({ label, onClick }: { label: string; onClick: () => void }) {
  return <button className="icon-button danger-on-hover" aria-label={label} title={label} onClick={onClick}><Trash2 size={14} /></button>;
}

export function StatusPill({ status, compact = false }: { status: StatusValue; compact?: boolean }) {
  return <span className={`status-pill ${status} ${compact ? 'compact' : ''}`}><i />{status[0].toUpperCase() + status.slice(1)}</span>;
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return <p className="empty-note">{children}</p>;
}

export function EmptyState({ icon, title, detail, compact = false, children }: {
  icon: ReactNode;
  title: string;
  detail?: string;
  compact?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={`empty-state ${compact ? 'compact' : ''}`} role="status">
      <span className="empty-state-icon" aria-hidden>{icon}</span>
      <strong>{title}</strong>
      {detail && <p>{detail}</p>}
      {children && <div className="empty-state-action">{children}</div>}
    </div>
  );
}
